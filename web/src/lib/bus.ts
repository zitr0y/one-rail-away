// FlixBus: a second network beside the trains, never mixed with them in one
// journey. A place served by both keeps its train journeys; the bus trip hangs
// on the same destination as `bus`.
import { bestTrip, type MaxTrains, type ShownEntry } from "./geojson";
import { distanceKm } from "./smoothPaths";
import type { BusFile, Destination, Journey, ReachFile, Station, TransferLeg } from "./types";

/** A journey, and the bus destination it comes from. */
interface Way { journey: Journey; via: Destination }

/** The ways worth showing: one with more changes only counts if it is faster. */
function bestWays(ways: Way[]): Way[] {
  const kept: Way[] = [];
  for (const way of [...ways].sort((a, b) =>
    a.journey.trains - b.journey.trains || a.journey.duration_min - b.journey.duration_min)) {
    const fastest = kept.length ? kept[kept.length - 1].journey.duration_min : Infinity;
    if (way.journey.duration_min < fastest) kept.push(way);
  }
  return kept;
}

export const FLIXBUS_URL = "https://www.flixbus.com/";

/** The train stations plus the bus stops. A train station without trains of its
 *  own can still be a start when a bus leaves from there. */
export function withBusStops(trainStations: Station[], bus: BusFile): Station[] {
  const served = new Set([...bus.shared_ids, ...bus.walks.map((w) => w.train_id)]);
  return [
    ...trainStations.map((s) =>
      !s.has_reach && served.has(s.id) ? { ...s, has_reach: true, only_bus: true } : s),
    ...bus.stations.map((s) => ({ ...s, only_bus: true })),
  ];
}

/** A bus stop to start from, and the walk to it when it is not at `from` itself. */
export interface BusStart { id: string; from: string; walk: number }

export function busStarts(ids: string[], bus: BusFile): BusStart[] {
  const own = new Set([...bus.shared_ids, ...bus.stations.filter((s) => s.has_reach).map((s) => s.id)]);
  return ids.flatMap((from) => [
    ...(own.has(from) ? [{ id: from, from, walk: 0 }] : []),
    ...bus.walks.filter((w) => w.train_id === from && own.has(w.bus_id))
      .map((w) => ({ id: w.bus_id, from, walk: w.minutes })),
  ]);
}

const walkLeg = (from_id: string, to_id: string, minutes: number): TransferLeg =>
  ({ type: "transfer", mode: "walk", minutes, from_id, to_id });

/** The reach plus everywhere the buses go: `busReaches[i]` belongs to `starts[i]`.
 *  A train station a short walk from a bus stop counts as reached by that bus. */
export function withBus(
  reach: ReachFile, starts: BusStart[], busReaches: ReachFile[], bus: BusFile,
): ReachFile {
  const origins = new Set([reach.origin, ...starts.flatMap((s) => [s.id, s.from])]);
  const walksFrom = new Map(bus.walks.map((w) => [w.bus_id, w]));
  const ways = new Map<string, Way[]>();
  const add = (id: string, way: Way) => {
    if (!origins.has(id)) ways.set(id, [...(ways.get(id) ?? []), way]);
  };
  starts.forEach((start, i) => {
    for (const d of busReaches[i].destinations) {
      for (const j of d.journeys) {
        const journey = start.walk === 0 ? j : {
          ...j, duration_min: start.walk + j.duration_min,
          legs: [walkLeg(start.from, start.id, start.walk), ...j.legs],
        };
        add(d.id, { journey, via: d });
        const walk = walksFrom.get(d.id);
        if (walk) add(walk.train_id, {
          journey: {
            ...journey, duration_min: journey.duration_min + walk.minutes,
            legs: [...journey.legs, walkLeg(d.id, walk.train_id, walk.minutes)],
          },
          via: d,
        });
      }
    }
  });
  const byId = new Map(reach.destinations.map((d) => [d.id, d]));
  for (const [id, all] of ways) {
    const best = bestWays(all);
    const busTrip: Destination = {
      ...best[best.length - 1].via, id, mode: "bus", journeys: best.map((w) => w.journey),
    };
    byId.set(id, { ...(byId.get(id) ?? { id, direct_per_day: 0, journeys: [] }), bus: busTrip });
  }
  return { ...reach, destinations: [...byId.values()], bus: "loaded" };
}

/** Bus stops this close to a train station count as the same city. */
const SAME_CITY_KM = 10;

/** The bus trip to compare with a train to `to`: the one to `to` itself, else
 *  the fastest to a stop in the same city. */
export function busAlternative(
  reach: ReachFile, to: Station, stationsById: Map<string, Station>,
  maxTrains: MaxTrains, maxMinutes: number,
): ShownEntry | null {
  const trips = reach.destinations.flatMap(({ id, bus }) => {
    const stop = bus && stationsById.get(id);
    if (!stop || distanceKm(stop, to) > SAME_CITY_KM) return [];
    return bestTrip(bus, maxTrains, maxMinutes) ?? [];
  });
  return trips.find(({ d }) => d.id === to.id)
    ?? trips.sort((a, b) => a.j.duration_min - b.j.duration_min)[0] ?? null;
}

/** The reach as it is with the FlixBus switch off. */
export function withoutBus(reach: ReachFile): ReachFile {
  if (!reach.bus) return reach;
  return {
    ...reach, bus: undefined,
    destinations: reach.destinations
      .filter((d) => d.journeys.length > 0).map((d) => ({ ...d, bus: undefined })),
  };
}
