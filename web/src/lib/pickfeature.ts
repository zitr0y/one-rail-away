export interface FeatureHit {
  layer: string;
  id: string;
}

export type FeaturePick =
  | { type: "dest"; id: string }
  | { type: "origin"; id: string };

/**
 * Decide which selection a map click represents when multiple layers can be
 * hit at the same point (a reach-dots destination often sits directly on top
 * of a grey all-stations dot). reach-dots always takes precedence.
 */
export function pickFeature(hits: FeatureHit[]): FeaturePick | null {
  const dest = hits.find((h) => h.layer === "reach-dots");
  if (dest) return { type: "dest", id: dest.id };
  const capital = hits.find((h) => h.layer === "capital-stars");
  if (capital) return { type: "origin", id: capital.id };
  const origin = hits.find((h) => h.layer === "all-stations");
  if (origin) return { type: "origin", id: origin.id };
  return null;
}

/** The hits of the nearest station, for a tap that missed all of them. While a
 *  destination is being picked, reachable ones go first. */
export function nearestStation<T extends FeatureHit & { distance: number }>(hits: T[], target: "from" | "to"): T[] {
  const reachable = target === "to" ? hits.filter((h) => h.layer === "reach-dots") : [];
  const candidates = reachable.length ? reachable : hits;
  if (candidates.length === 0) return [];
  const nearest = candidates.reduce((a, b) => (b.distance < a.distance ? b : a));
  return hits.filter((h) => h.id === nearest.id);
}
