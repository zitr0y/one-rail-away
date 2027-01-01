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
