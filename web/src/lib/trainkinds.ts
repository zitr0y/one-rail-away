// The "Long-distance" and "Regional" switches. Our timetables are mostly
// long-distance; regional trains are mainly the small German stations (feeders.ts).
import { isTrainLeg } from "./geojson";
import type { Journey, ReachFile } from "./types";

const REGIONAL = /^(R|RE|IR)\s?\d*$/;

/** The reach with only the train journeys whose trains are all switched on. Buses stay. */
export function keepKinds(reach: ReachFile, longDistance: boolean, regional: boolean): ReachFile {
  if (longDistance && regional) return reach;
  const allowed = (j: Journey) => j.legs.filter(isTrainLeg).every((leg) =>
    leg.estimate || REGIONAL.test(leg.train) ? regional : longDistance);
  return {
    ...reach,
    destinations: reach.destinations
      .map((d) => ({ ...d, journeys: d.journeys.filter(allowed) }))
      .filter((d) => d.journeys.length > 0 || d.bus),
  };
}
