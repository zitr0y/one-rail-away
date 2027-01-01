// Zoomed in, the lines run through every station the trains call at. That is a lot of
// them, so only the part around what is on screen is drawn.
import { isTrainLeg, type MaxTrains } from "./geojson";
import type { JourneyLeg, Leg, ReachFile, Station } from "./types";

export interface Box { west: number; south: number; east: number; north: number }

/** TUNING POINT: how far the drawn part reaches beyond each edge of the screen, in screens.
 *  More means fewer pauses while moving the map, but longer ones. */
const MARGIN = 0.5;

export function withMargin({ west, south, east, north }: Box): Box {
  const [dx, dy] = [(east - west) * MARGIN, (north - south) * MARGIN];
  return { west: west - dx, south: south - dy, east: east + dx, north: north + dy };
}

export const contains = (outer: Box, inner: Box) =>
  outer.west <= inner.west && outer.south <= inner.south && outer.east >= inner.east && outer.north >= inner.north;

const inside = (box: Box, s: Station) =>
  s.lon >= box.west && s.lon <= box.east && s.lat >= box.south && s.lat <= box.north;

/** The reach with only the stretches of its journeys in `box`, each up to the first stop
 *  beyond it. Journeys that need more trains than the filter allows are left out. */
export function reachInBox(
  reach: ReachFile, box: Box, stationsById: Map<string, Station>, maxTrains: MaxTrains,
): ReachFile {
  // Thousands of journeys share their legs.
  const cut = new Map<JourneyLeg, Leg[]>();
  const stretches = (leg: Leg): Leg[] => {
    const stops = [leg.from, ...(leg.via ?? []), leg.to].filter((id) => stationsById.has(id));
    const near = stops.map((id) => inside(box, stationsById.get(id)!));
    const parts: string[][] = [];
    for (let i = 1; i < stops.length; i++) {
      if (!near[i - 1] && !near[i]) continue;
      const last = parts[parts.length - 1];
      if (last && near[i - 1]) last.push(stops[i]);
      else parts.push([stops[i - 1], stops[i]]);
    }
    return parts.map((ids) => ({ ...leg, from: ids[0], via: ids.slice(1, -1), to: ids[ids.length - 1] }));
  };
  const cutLeg = (leg: Leg): Leg[] => {
    const known = cut.get(leg);
    if (known) return known;
    const parts = stretches(leg);
    cut.set(leg, parts);
    return parts;
  };
  return {
    ...reach,
    destinations: reach.destinations.flatMap((d) => {
      const journeys = d.journeys.filter((j) => j.trains <= maxTrains)
        .map((j) => ({ ...j, legs: j.legs.filter(isTrainLeg).flatMap(cutLeg) }));
      return journeys.some((j) => j.legs.length > 0) ? [{ ...d, journeys }] : [];
    }),
  };
}
