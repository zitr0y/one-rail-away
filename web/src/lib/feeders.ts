// Small German stations: one regional train to or from the main network.
// Their journeys are composed here from typical ride times (feeders.json) and
// the reach files of the main stations, so all their durations are estimates.
import type { MaxTrains } from "./geojson";
import type { Destination, FeederFile, Journey, Leg, ReachFile, Ride, Station } from "./types";

/** Allowed for the change between the regional and the long-distance train. */
export const CHANGE_MINUTES = 15;
const MOST_TRAINS: MaxTrains = 3;

export function smallStationList(file: FeederFile): Station[] {
  const unpack = (rides: number[][]): Ride[] => rides.map(([hub, minutes, perDay, line]) =>
    ({ hub: file.hubs[hub], minutes, perDay, line: file.lines[line] }));
  return file.stations.map((s) => ({
    id: s.id, name: s.name, lat: s.lat, lon: s.lon, country: "DE", has_reach: s.out.length > 0,
    small: { out: unpack(s.out), in: unpack(s.in), bookable: s.bookable },
  }));
}

/** "roughly hourly" and the like, for a line's trains per weekday (about 18 hours). */
export function rhythmLabel(perDay: number): string {
  if (perDay >= 27) return "roughly every half hour";
  if (perDay >= 14) return "roughly hourly";
  if (perDay >= 7) return "roughly every two hours";
  return `about ${perDay} trains per weekday`;
}

function regionalLeg(ride: Ride, from: string, to: string): Leg {
  return {
    train: ride.line, dep: "", arr: "", from, to,
    estimate: { minutes: ride.minutes, perDay: ride.perDay },
  };
}

/** A journey, and the main destination its long-distance part comes from. */
export interface Way { journey: Journey; via?: Destination }

/** The ways worth showing: one with more changes only counts if it is faster. */
export function bestWays(ways: Way[]): Way[] {
  const kept: Way[] = [];
  for (const way of [...ways].sort((a, b) =>
    a.journey.trains - b.journey.trains || a.journey.duration_min - b.journey.duration_min)) {
    const fastest = kept[kept.length - 1]?.journey.duration_min ?? Infinity;
    if (way.journey.duration_min < fastest) kept.push(way);
  }
  return kept;
}

/** One destination from several ways to get there. Null when there is none. */
function destination(id: string, ways: Way[]): Destination | null {
  const kept = bestWays(ways);
  if (kept.length === 0) return null;
  // How often the long-distance part runs. Its direct trains are not direct trains to here.
  const frequency = kept[kept.length - 1].via?.frequency;
  return {
    id, direct_per_day: 0, journeys: kept.map((w) => w.journey),
    ...(frequency && { frequency: { ...frequency, direct_days: 0, direct_trips: 0 } }),
  };
}

/** Everywhere a small station gets to, from the reach files of its hubs. */
export function smallStationReach(station: Station, hubReaches: ReachFile[]): ReachFile {
  const ways = new Map<string, Way[]>();
  const add = (id: string, journey: Journey, via?: Destination) =>
    ways.set(id, [...(ways.get(id) ?? []), { journey, via }]);
  for (const ride of station.small!.out) {
    const leg = regionalLeg(ride, station.id, ride.hub);
    add(ride.hub, { trains: 1, duration_min: ride.minutes, legs: [leg] });
    for (const d of hubReaches.find((r) => r.origin === ride.hub)?.destinations ?? []) {
      for (const j of d.journeys) {
        if (j.trains >= MOST_TRAINS) continue;
        add(d.id, {
          trains: j.trains + 1,
          duration_min: ride.minutes + CHANGE_MINUTES + j.duration_min,
          legs: [leg, ...j.legs],
        }, d);
      }
    }
  }
  return {
    ...hubReaches[0], origin: station.id,
    destinations: [...ways].flatMap(([id, w]) => destination(id, w) ?? []),
  };
}

/** The reach plus the small stations one regional train beyond it. `origins` are
 *  the stations the trip may start from (several for a whole city). From a small
 *  station nothing is added: trips between two of them are not covered. */
export function withSmallStations(
  reach: ReachFile, small: Station[], origins: string[],
): ReachFile {
  if (small.length === 0 || small.some((s) => s.id === reach.origin)) return reach;
  const byId = new Map(reach.destinations.map((d) => [d.id, d]));
  const added = small.flatMap((station) => {
    const ways = station.small!.in.flatMap((ride): Way[] => {
      const leg = regionalLeg(ride, ride.hub, station.id);
      if (origins.includes(ride.hub)) {
        return [{ journey: { trains: 1, duration_min: ride.minutes, legs: [leg] } }];
      }
      const via = byId.get(ride.hub);
      return (via?.journeys ?? []).filter((j) => j.trains < MOST_TRAINS).map((j) => ({
        journey: {
          trains: j.trains + 1,
          duration_min: j.duration_min + CHANGE_MINUTES + ride.minutes,
          legs: [...j.legs, leg],
        },
        via,
      }));
    });
    return destination(station.id, ways) ?? [];
  });
  return { ...reach, destinations: [...reach.destinations, ...added] };
}
