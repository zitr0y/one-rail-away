// The start map's tracks between hubs, and where the pet train goes on them.
import type { FeatureCollection, LineString } from "geojson";
import type { HopGeometryLookup } from "./geojson";
import { smoothedLookupFor } from "./smoothPaths";
import type { HubLink, ReachFile, Station } from "./types";

export function knownLinks(links: HubLink[], stationsById: Map<string, Station>): HubLink[] {
  return links.filter(([a, b]) => stationsById.has(a) && stationsById.has(b));
}

/** The tracks' shapes, curved like the journey lines. */
export function trackCurves(known: HubLink[], stationsById: Map<string, Station>): HopGeometryLookup {
  // The curves come from a reach file, so every line poses as a direct trip.
  const asReach: ReachFile = {
    origin: "", computed_at: "", sample_date: "",
    destinations: known.map(([from, to]) => ({
      id: to, direct_per_day: 1,
      journeys: [{ trains: 1, duration_min: 0, legs: [{ train: "", dep: "", arr: "", from, to }] }],
    })),
  };
  return smoothedLookupFor(asReach, stationsById);
}

export function networkGeoJSON(curves: HopGeometryLookup): FeatureCollection<LineString> {
  return {
    type: "FeatureCollection",
    features: [...curves.values()].map((curve) => ({
      type: "Feature", properties: {},
      geometry: { type: "LineString", coordinates: curve.fwd },
    })),
  };
}

/** The tracks of the biggest connected network: on a separate small one, like
 *  Portugal's, the pet train would be trapped. */
export function biggestNetwork(links: HubLink[]): HubLink[] {
  let biggest: HubLink[] = [];
  let rest = links;
  while (rest.length > biggest.length) {
    const reached = new Set(rest[0]);
    let before = 0;
    while (reached.size > before) {
      before = reached.size;
      for (const link of rest) if (link.some((id) => reached.has(id))) link.forEach((id) => reached.add(id));
    }
    const network = rest.filter(([id]) => reached.has(id));
    if (network.length > biggest.length) biggest = network;
    rest = rest.filter(([id]) => !reached.has(id));
  }
  return biggest;
}

/** The hub the pet train visits next: a random neighbour, if possible one in
 *  view and not the one it just left. */
export function nextHub(
  links: HubLink[], at: string, cameFrom: string | null, inView: (id: string) => boolean,
): string {
  const neighbours = links.flatMap(([a, b]) => (a === at ? [b] : b === at ? [a] : []));
  const visible = neighbours.filter(inView);
  const near = visible.length ? visible : neighbours;
  const onward = near.filter((id) => id !== cameFrom);
  const choices = onward.length ? onward : near;
  return choices[Math.floor(Math.random() * choices.length)];
}
