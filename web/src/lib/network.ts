import type { FeatureCollection, LineString } from "geojson";
import { segmentKey } from "./geojson";
import { smoothedLookupFor } from "./smoothPaths";
import type { MainLine, ReachFile, Station } from "./types";

/** The start map's main lines, curved like the journey lines. */
export function networkGeoJSON(
  links: MainLine[], stationsById: Map<string, Station>,
): FeatureCollection<LineString> {
  const known = links.filter(([a, b]) => stationsById.has(a) && stationsById.has(b));
  // The curves come from a reach file, so every line poses as a direct trip.
  const asReach: ReachFile = {
    origin: "", computed_at: "", sample_date: "",
    destinations: known.map(([from, to]) => ({
      id: to, direct_per_day: 1,
      journeys: [{ trains: 1, duration_min: 0, legs: [{ train: "", dep: "", arr: "", from, to }] }],
    })),
  };
  const curves = smoothedLookupFor(asReach, stationsById);
  return {
    type: "FeatureCollection",
    features: known.flatMap(([a, b, fast]) => {
      const curve = curves.get(segmentKey(a, b));
      return curve ? [{
        type: "Feature" as const, properties: { fast },
        geometry: { type: "LineString" as const, coordinates: curve.fwd },
      }] : [];
    }),
  };
}
