// The compact answer of /api/journeys/{station}, written by server/router.c. Stations are
// positions in /api/stations, so both must have the same version.
import { isTrainLeg } from "./geojson";
import type { Destination, Journey, JourneyLeg, Leg, ReachFile, TransferMode } from "./types";

type Row<Head extends unknown[], Rest> = [...Head, ...Rest[]];

export interface CompactReach {
  version: string;
  origin: number;
  walks: [to: number, minutes: number, mode: TransferMode][];
  /** Name, departure, arrival, then every stop. */
  legs: Row<[string, string, string], number>[];
  /** Station, direct trains per day, 1 if not every day, then the journeys: minutes and
   *  legs. A leg below 0 is a walk: -1 - its position in `walks`. */
  to: Row<[number, number, number], Row<[number], number>>[];
}

export function unpackReach(answer: CompactReach, ids: string[]): ReachFile {
  const legs = answer.legs.map(([train, dep, arr, ...stops]): Leg => ({
    train, dep, arr, from: ids[stops[0]], to: ids[stops[stops.length - 1]],
    via: stops.slice(1, -1).map((i) => ids[i]),
  }));
  const unpackJourney = ([minutes, ...numbers]: number[]): Journey => {
    const parts: JourneyLeg[] = numbers.map((n, i) => {
      if (n >= 0) return legs[n];
      const [to, walk, mode] = answer.walks[-1 - n];
      return { type: "transfer", mode, minutes: walk, from_id: legs[numbers[i - 1]].to, to_id: ids[to] };
    });
    return { trains: parts.filter(isTrainLeg).length, duration_min: minutes, legs: parts };
  };
  return {
    origin: ids[answer.origin],
    destinations: answer.to.map(([station, perDay, limited, ...journeys]): Destination => ({
      id: ids[station], direct_per_day: perDay, limited: limited === 1, journeys: journeys.map(unpackJourney),
    })),
  };
}
