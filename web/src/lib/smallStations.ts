// Which stations the map leaves out until it is zoomed in, and how journeys are
// drawn without them (backlog AI). Pure functions plus the remembered setting.
import { useCallback, useState } from "react";
import { segmentKey } from "./geojson";
import { distanceKm, expandHops } from "./smoothPaths";
import type { Journey, Leg, ReachFile, Station } from "./types";

/** TUNING POINTS. A station with hardly any routes needs MAX_SPACING_KM to the
 *  next bigger one to be shown; the distance shrinks to MIN_SPACING_KM for a
 *  hub. The rule is relative to the surroundings on purpose: a global
 *  threshold emptied Spain while Poland stayed overfull. */
const MAX_SPACING_KM = 60;
const MIN_SPACING_KM = 10;
const HUB_ROUTES = 40;

const KM_PER_DEG = 111.32;

/** Hidden station id → the shown station in the same city that stands in for
 *  it on lines, or null when there is none. Capitals are never hidden. */
export type HiddenStations = Map<string, string | null>;

function nearestWithin(limitKm: number, s: Station, others: Station[]) {
  let nearest: Station | null = null;
  let nearestKm = limitKm;
  for (const k of others) {
    if (Math.abs(k.lat - s.lat) * KM_PER_DEG >= nearestKm) continue;
    const km = distanceKm(k, s);
    if (km < nearestKm) {
      nearest = k;
      nearestKm = km;
    }
  }
  return { nearest, nearestKm };
}

/** TUNING POINT: from here on the map leaves nothing out and draws every line. */
export const CLOSE_ZOOM = 7;

/** TUNING POINTS for the regional stations: they appear once the map is zoomed
 *  in to at least CLOSE_ZOOM and shows about 25 px to the next bigger station
 *  (1250 km fill that gap at zoom 0, halving with every level). */
const LAST_ZOOM = 11;
const GAP_KM_AT_ZOOM_0 = 1250;

/** The regional stations with the zoom level each one appears at, the ones with
 *  the most trains first. */
export function withMinZoom(small: Station[], main: Station[]): Station[] {
  const trains = (s: Station) => (s.small?.out ?? []).reduce((sum, ride) => sum + ride.perDay, 0);
  const placed = [...main];
  return [...small].sort((a, b) => trains(b) - trains(a) || a.id.localeCompare(b.id)).map((s) => {
    const { nearestKm } = nearestWithin(GAP_KM_AT_ZOOM_0 / 2 ** CLOSE_ZOOM, s, placed);
    placed.push(s);
    const zoom = Math.ceil(Math.log2(GAP_KM_AT_ZOOM_0 / nearestKm));
    return { ...s, min_zoom: Math.min(zoom, LAST_ZOOM) };
  });
}

const routes = (s: Station) => s.n_routes ?? 0;

function byImportance(stations: Station[]): Station[] {
  return [...stations].sort((a, b) =>
    Number(b.is_capital ?? false) - Number(a.is_capital ?? false)
    || Number(a.only_bus ?? false) - Number(b.only_bus ?? false) // a bus stop never hides a train station
    || routes(b) - routes(a)
    || (b.n_dest ?? 0) - (a.n_dest ?? 0)
    || a.id.localeCompare(b.id));
}

/** TUNING POINT: from afar a station is shown once it has about 25 px to the
 *  next bigger one (1250 km fill that gap at zoom 0). */
const FARTHEST_ZOOM = 3;

/** The stations with the zoom level each one appears at, so the map starts with
 *  the big ones everywhere and fills up while zooming in. The hubs always
 *  show, hidden stations wait for CLOSE_ZOOM. Regional stations keep the level withMinZoom gave them. */
export function withOverviewZoom(
  stations: Station[], hidden: HiddenStations, hubs = new Set<string>(),
): Station[] {
  const zooms = new Map<string, number>();
  const placed = stations.filter((s) => hubs.has(s.id));
  const others = byImportance(stations.filter((s) => !s.small && !hubs.has(s.id)));
  // Hidden ones last, so they never push back a station that shows before them.
  for (const s of [...others.filter((x) => !hidden.has(x.id)), ...others.filter((x) => hidden.has(x.id))]) {
    const { nearest, nearestKm } =
      nearestWithin(GAP_KM_AT_ZOOM_0 / 2 ** FARTHEST_ZOOM, s, placed);
    placed.push(s);
    const zoom = nearest ? Math.min(Math.log2(GAP_KM_AT_ZOOM_0 / nearestKm), LAST_ZOOM) : 0;
    if (nearest) zooms.set(s.id, hidden.has(s.id) ? Math.max(zoom, CLOSE_ZOOM) : zoom);
  }
  return stations.map((s) => {
    if (hubs.has(s.id)) return { ...s, hub: true };
    return zooms.has(s.id) ? { ...s, min_zoom: zooms.get(s.id) } : s;
  });
}

export function hiddenStations(stations: Station[]): HiddenStations {
  const kept: Station[] = [];
  const hidden: HiddenStations = new Map();
  for (const s of byImportance(stations.filter((x) => !x.small))) {
    const spacing = Math.max(
      MIN_SPACING_KM, MAX_SPACING_KM * (1 - Math.sqrt(routes(s) / HUB_ROUTES)));
    const { nearest, nearestKm } = nearestWithin(spacing, s, kept);
    if (s.is_capital || !nearest) kept.push(s);
    else hidden.set(s.id, nearestKm <= MIN_SPACING_KM ? nearest.id : null);
  }
  return hidden;
}

/** How much longer than the direct line a corridor may be (TUNING POINT). */
const MAX_DETOUR = 1.05;

/** Fast trains skip stations that slower ones serve, which draws a second line
 *  right beside the first. For every such hop: the stations of the slower
 *  route between its ends, if that route is hardly longer. Keyed by
 *  segmentKey(a, b), listed from a to b (a < b). */
export function corridors(
  reach: ReachFile, stationsById: Map<string, Station>,
): Map<string, string[]> {
  const hops = [...expandHops(reach).values()]
    .flatMap(({ a, b }) => {
      const from = stationsById.get(a);
      const to = stationsById.get(b);
      return from && to ? [{ a, b, to, km: distanceKm(from, to) }] : [];
    })
    .sort((x, y) => x.km - y.km);
  const result = new Map<string, string[]>();
  // Shortest first: `links` only ever holds shorter hops, already settled.
  const links = new Map<string, { id: string; km: number }[]>();
  for (const { a, b, to, km } of hops) {
    // Cheapest-first search from a to b, dropping every too long detour.
    const open = new Map([[a, { km: 0, path: [a] }]]);
    const done = new Set<string>();
    while (open.size > 0 && !done.has(b)) {
      const [id, best] = [...open].reduce((x, y) => (y[1].km < x[1].km ? y : x));
      open.delete(id);
      done.add(id);
      if (id === b) result.set(segmentKey(a, b), best.path);
      for (const next of links.get(id) ?? []) {
        const total = best.km + next.km;
        if (done.has(next.id) || total >= (open.get(next.id)?.km ?? Infinity)
          || total + distanceKm(stationsById.get(next.id)!, to) > km * MAX_DETOUR) continue;
        const known = result.get(segmentKey(id, next.id)) ?? [id, next.id];
        const stretch = known[0] === id ? known : [...known].reverse();
        open.set(next.id, { km: total, path: [...best.path, ...stretch.slice(1)] });
      }
    }
    links.set(a, [...(links.get(a) ?? []), { id: b, km }]);
    links.set(b, [...(links.get(b) ?? []), { id: a, km }]);
  }
  return result;
}

/** The reach as the overview draws it: only shown destinations, every journey
 *  as one run through the shown stations along the shared corridors. A change
 *  at a hidden station leaves no gap. Trip details, search and the selected
 *  line keep the real legs. */
export function overviewReach(
  reach: ReachFile, hidden: HiddenStations, stationsById: Map<string, Station>,
): ReachFile {
  if (hidden.size === 0) return reach;
  const standIn = (id: string) =>
    id === reach.origin || !hidden.has(id) ? id : hidden.get(id) ?? null;
  const shownStops = (j: Journey): string[] => j.legs
    .flatMap((leg) => leg.type === "transfer"
      ? [leg.from_id, leg.to_id] : [leg.from, ...(leg.via ?? []), leg.to])
    .map(standIn)
    .filter((id): id is string => id !== null && stationsById.has(id))
    .filter((id, i, stops) => id !== stops[i - 1]);
  const withRoutes = (route: (stops: string[]) => string[]): ReachFile => ({
    ...reach,
    destinations: reach.destinations.filter((d) => !hidden.has(d.id)).map((d) => ({
      ...d,
      journeys: d.journeys.map((j) => {
        const stops = route(shownStops(j));
        const run: Leg = {
          train: "", dep: "", arr: "",
          from: stops[0], via: stops.slice(1, -1), to: stops[stops.length - 1],
        };
        return { ...j, legs: stops.length < 2 ? [] : [run] };
      }),
    })),
  });
  const direct = withRoutes((stops) => stops);
  const routes = corridors(direct, stationsById);
  return withRoutes((stops) => stops.flatMap((id, i) => {
    if (i === 0) return [id];
    const route = routes.get(segmentKey(stops[i - 1], id));
    if (!route) return [id];
    return (route[0] === stops[i - 1] ? route : [...route].reverse()).slice(1);
  }));
}

/** A switch that is on by default and remembered. Storage can be blocked or
 *  full; the choice then just isn't remembered. */
export function useRememberedSwitch(storageKey: string, forced = false): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState(() => {
    if (forced) return true; // a shared link needs it
    try {
      return localStorage.getItem(storageKey) !== "0";
    } catch {
      return true;
    }
  });
  const change = useCallback((next: boolean) => {
    setShow(next);
    try {
      localStorage.setItem(storageKey, next ? "1" : "0");
    } catch {
      // Not remembered, still applied.
    }
  }, [storageKey]);
  return [show, change];
}
