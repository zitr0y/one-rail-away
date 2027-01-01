// Line shapes for the map: trains that leave a station in about the same
// direction share one line and branch off towards their own places, like a tree
// (an angle-restricted flow map). Design: docs/superpowers/plans/2027-01-01-line-bundling.md.
// Pure functions, no map or React dependency.
import { isTrainLeg, segmentKey, type HopGeometryLookup, type LinePiece } from "./geojson";
import { bezier, distanceKm, KM_PER_DEG, stationTangents, type Hop, type Vec } from "./smoothPaths";
import type { ReachFile, Station } from "./types";

/** TUNING POINTS, chosen with Aaron on pictures of Paris, Berlin and Milano.
 *  The largest angle a line may bend away from its direction: */
const MAX_BEND = Math.tan((15 * Math.PI) / 180);
/** Lines part before a station one of them ends at, not in it. */
const PART_BEFORE = 0.82;
/** No shared line shorter than this part of the shorter of the two. */
const MIN_SHARED = 0.22;
/** How much longer than the direct line the way along other stations may be. */
const MAX_DETOUR = 1.12;
/** The stations of one city this close to the start share its dot. */
const SAME_PLACE_KM = 12;

/** A stop-to-stop ride, `a < b`. `forward` > 0: mostly travelled from a to b. */
interface Ride extends Hop { forward: number }

/** Every ride of the reach under its real stop ids, with its ends moved to the
 *  origin where a trip starts at another station of the same city. */
function ridesOf(reach: ReachFile, byId: Map<string, Station>) {
  const origin = byId.get(reach.origin);
  const starts = new Set<string>();
  for (const d of reach.destinations) {
    for (const j of d.journeys) {
      const first = j.legs.find(isTrainLeg);
      const station = first && byId.get(first.from);
      if (origin && station && distanceKm(station, origin) < SAME_PLACE_KM) starts.add(station.id);
    }
  }
  const rides = new Map<string, Ride>();
  const placed = new Map<string, [string, string]>();
  for (const d of reach.destinations) {
    for (const j of d.journeys) {
      for (const leg of j.legs) {
        if (!isTrainLeg(leg)) continue;
        const stops = [leg.from, ...(leg.via ?? []), leg.to].filter((id) => byId.has(id));
        for (let i = 1; i < stops.length; i++) {
          const [s, t] = [stops[i - 1], stops[i]];
          const [from, to] = [s, t].map((id) => (starts.has(id) ? reach.origin : id));
          placed.set(segmentKey(s, t), s < t ? [from, to] : [to, from]);
          if (from !== to) addRide(rides, from, to, 1);
        }
      }
    }
  }
  return { rides, placed };
}

function addRide(rides: Map<string, Ride>, from: string, to: string, weight: number) {
  const key = segmentKey(from, to);
  const ride = rides.get(key) ?? { a: from < to ? from : to, b: from < to ? to : from, weight: 0, forward: 0 };
  ride.weight += weight;
  ride.forward += from < to ? weight : -weight;
  rides.set(key, ride);
}

/** Fast trains skip stations that slower ones serve, which draws a second line
 *  right beside the first. For every such ride: the stations of the slower
 *  route between its ends, if that route is hardly longer. Listed from a to b. */
export function corridors(
  rides: Map<string, Hop>, byId: Map<string, Station>,
): Map<string, string[]> {
  const sorted = [...rides.values()]
    .map(({ a, b }) => ({ a, b, to: byId.get(b)!, km: distanceKm(byId.get(a)!, byId.get(b)!) }))
    .sort((x, y) => x.km - y.km || (segmentKey(x.a, x.b) < segmentKey(y.a, y.b) ? -1 : 1));
  const result = new Map<string, string[]>();
  // Shortest first: `links` only ever holds shorter rides, already settled.
  const links = new Map<string, { id: string; km: number }[]>();
  for (const { a, b, to, km } of sorted) {
    // Cheapest-first search from a to b, dropping every too long detour.
    const open = new Map([[a, { km: 0, path: [a] }]]);
    const done = new Set<string>();
    let length = km;
    while (open.size > 0 && !done.has(b)) {
      const [id, best] = [...open].reduce((x, y) => (y[1].km < x[1].km ? y : x));
      open.delete(id);
      done.add(id);
      if (id === b) {
        result.set(segmentKey(a, b), best.path);
        length = best.km;
      }
      for (const next of links.get(id) ?? []) {
        const total = best.km + next.km;
        if (done.has(next.id) || total >= (open.get(next.id)?.km ?? Infinity)
          || total + distanceKm(byId.get(next.id)!, to) > km * MAX_DETOUR) continue;
        const known = result.get(segmentKey(id, next.id)) ?? [id, next.id];
        const stretch = known[0] === id ? known : [...known].reverse();
        open.set(next.id, { km: total, path: [...best.path, ...stretch.slice(1)] });
      }
    }
    links.set(a, [...(links.get(a) ?? []), { id: b, km: length }]);
    links.set(b, [...(links.get(b) ?? []), { id: a, km: length }]);
  }
  return result;
}

/** A station, or the point where two lines part. Positions are km from the root. */
interface Node { at: Vec; r: number; angle: number; weight: number; children: Node[]; id?: string }

/** Joins the lines to `nodes` pair by pair, the farthest meeting point first. */
function growTree(nodes: Node[]): Node[] {
  const open = [...nodes];
  for (;;) {
    let best: { p: Node; q: Node; r: number; angle: number } | null = null;
    for (const p of open) {
      for (const q of open) {
        const gap = (q.angle - p.angle + 2 * Math.PI) % (2 * Math.PI); // q is left of p
        if (p === q || gap > Math.PI / 2) continue;
        const shorter = Math.min(p.r, q.r);
        // Both bend as far as allowed, along logarithmic spirals, until they meet.
        const meeting = Math.exp((Math.log(p.r) + Math.log(q.r) - gap / MAX_BEND) / 2);
        const r = Math.min(meeting, PART_BEFORE * shorter);
        if (r < MIN_SHARED * shorter || (best && r <= best.r)) continue;
        // If there is room, the busier line bends less.
        const least = Math.max(0, gap - MAX_BEND * Math.log(q.r / r));
        const most = Math.min(gap, MAX_BEND * Math.log(p.r / r));
        const wish = (gap * q.weight) / (p.weight + q.weight);
        best = { p, q, r, angle: p.angle + Math.max(least, Math.min(wish, most)) };
      }
    }
    if (!best) return open;
    const { p, q, r, angle } = best;
    open.splice(open.indexOf(p), 1);
    open.splice(open.indexOf(q), 1);
    open.push({
      r, angle, at: [r * Math.cos(angle), r * Math.sin(angle)],
      weight: p.weight + q.weight, children: p.weight >= q.weight ? [p, q] : [q, p],
    });
  }
}

const towards = (a: Vec, b: Vec): Vec => {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
};

/** The pieces from `root` to each of its targets; shared pieces are the same object. */
function branches(
  root: Station, targets: { id: string; weight: number }[], tangents: Map<string, Vec>,
  isOrigin: boolean, byId: Map<string, Station>,
): Map<string, LinePiece[]> {
  const kmPerLon = Math.cos((root.lat * Math.PI) / 180) * KM_PER_DEG;
  const nodes = targets.map(({ id, weight }): Node => {
    const s = byId.get(id)!;
    const at: Vec = [(s.lon - root.lon) * kmPerLon, (s.lat - root.lat) * KM_PER_DEG];
    return { id, weight, at, r: Math.hypot(...at), angle: Math.atan2(at[1], at[0]), children: [] };
  }).filter((n) => n.r > 0);
  // The station's own direction, so lines run through it without a kink.
  const through = (id: string, along: Vec): Vec => {
    const t = tangents.get(id);
    const dot = t ? t[0] * along[0] + t[1] * along[1] : 0;
    return t && Math.abs(dot) > 0.4 ? [t[0] * Math.sign(dot), t[1] * Math.sign(dot)] : along;
  };
  const result = new Map<string, LinePiece[]>();
  const draw = (from: Vec, start: Vec | null, node: Node, before: LinePiece[]) => {
    const along = towards(from, node.at);
    let end = along;
    if (node.id) end = through(node.id, along);
    else {
      const [main, side] = node.children.map((child) => towards(node.at, child.at));
      end = towards([0, 0], [along[0] + main[0] + side[0] / 2, along[1] + main[1] + side[1] / 2]);
    }
    const coords = bezier(from, start ?? (isOrigin ? along : through(root.id, along)), node.at, end)
      .map(([x, y]): [number, number] => [root.lon + x / kmPerLon, root.lat + y / KM_PER_DEG]);
    if (before.length === 0) coords[0] = [root.lon, root.lat];
    if (node.id) coords[coords.length - 1] = [byId.get(node.id)!.lon, byId.get(node.id)!.lat];
    const pieces = [...before, { id: `${root.id}>${nextPiece++}`, coords }];
    if (node.id) result.set(node.id, pieces);
    for (const child of node.children) draw(node.at, end, child, pieces);
  };
  let nextPiece = 0;
  for (const node of growTree(nodes)) draw([0, 0], null, node, []);
  return result;
}

const joined = (pieces: [number, number][][]) =>
  pieces.flatMap((coords, i) => (i === 0 ? coords : coords.slice(1)));

/** The shape of every ride, built from the FULL reach file: filters hide lines
 *  but never reshape them. Rides with unknown stations are left out. */
export function bundleLines(reach: ReachFile, byId: Map<string, Station>): HopGeometryLookup {
  const { rides, placed } = ridesOf(reach, byId);
  const routes = corridors(rides, byId);
  const steps = new Map<string, Ride>();
  for (const [key, ride] of rides) {
    const route = routes.get(key) ?? [ride.a, ride.b];
    for (let i = 1; i < route.length; i++) {
      addRide(steps, route[i - 1], route[i], 0);
      const step = steps.get(segmentKey(route[i - 1], route[i]))!;
      step.weight += ride.weight;
      step.forward += route[i - 1] < route[i] ? ride.forward : -ride.forward;
    }
  }
  const tangents = stationTangents(steps, byId);
  const targets = new Map<string, { id: string; weight: number }[]>();
  for (const { a, b, weight, forward } of steps.values()) {
    const [root, id] = forward >= 0 ? [a, b] : [b, a];
    targets.set(root, [...(targets.get(root) ?? []), { id, weight }]);
  }
  const trees = new Map([...targets].map(([root, ids]) =>
    [root, branches(byId.get(root)!, ids, tangents, root === reach.origin, byId)]));

  const lookup: HopGeometryLookup = new Map();
  for (const [key, [from, to]] of placed) {
    if (from === to) continue;
    const route = routes.get(segmentKey(from, to)) ?? [from, to];
    const stops = route[0] === from ? route : [...route].reverse();
    const pieces: LinePiece[] = [];
    const coords: [number, number][][] = [];
    for (let i = 1; i < stops.length; i++) {
      const [s, t] = [stops[i - 1], stops[i]];
      const ahead = trees.get(s)?.get(t);
      const step = ahead ?? trees.get(t)?.get(s) ?? [];
      pieces.push(...step);
      const line = joined(step.map((piece) => piece.coords));
      if (line.length) coords.push(ahead ? line : line.reverse());
    }
    const fwd = joined(coords);
    if (fwd.length >= 2) lookup.set(key, { fwd, rev: [...fwd].reverse(), pieces });
  }
  return lookup;
}

/** Remembered per reach file and station list, so filters never recompute it. */
const memo = new WeakMap<ReachFile, { byId: Map<string, Station>; lookup: HopGeometryLookup }>();

export function bundledLookupFor(reach: ReachFile, byId: Map<string, Station>): HopGeometryLookup {
  const hit = memo.get(reach);
  if (hit && hit.byId === byId) return hit.lookup;
  const lookup = bundleLines(reach, byId);
  memo.set(reach, { byId, lookup });
  return lookup;
}
