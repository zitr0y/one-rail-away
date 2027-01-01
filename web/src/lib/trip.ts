// A trip of several journeys ("My trip"). Plan: docs/superpowers/plans/2027-01-01-trip-planner.md.
import { shiftDate } from "./booking";
import { bundleLines } from "./bundle";
import { bestTrip, isTrainLeg, journeyLegPaths, type MaxTrains, type ShownEntry } from "./geojson";
import { distanceKm } from "./smoothPaths";
import type { Destination, Journey, ReachFile, Station } from "./types";

export interface CityOrigin { city: string; memberIds: string[] }

/** One journey already added to the trip, with what is needed to take it up again. */
export interface TripLeg {
  from: string; // the start as written in links: a station or a whole city
  start: Station; // the station the journey really leaves from
  destination: Station;
  trip: ShownEntry;
  byBus: boolean;
  nights: number; // at the destination, before the next journey
  reach: ReachFile;
  cityOrigin: CityOrigin | null;
}

/** A journey as it stands in a link: ?leg=Berlin Hbf_Paris Est_1_2_bus */
export interface LegLink { from: string; to: string; trains: number; nights: number; byBus: boolean }

const MAX_NIGHTS = 60;

export function readLegs(search: string): LegLink[] {
  return new URLSearchParams(search).getAll("leg").flatMap((text) => {
    const [from, to, trains, nights, bus] = text.split("_");
    const leg = { from, to, trains: Number(trains), nights: Number(nights), byBus: bus === "bus" };
    const valid = from && to && [1, 2, 3].includes(leg.trains)
      && Number.isInteger(leg.nights) && leg.nights >= 0 && leg.nights <= MAX_NIGHTS;
    return valid ? [leg] : [];
  });
}

/** The first travel date in a link, unless it is missing, wrong or past. */
export function readStartDate(search: string, today: string): string | null {
  const date = new URLSearchParams(search).get("start") ?? "";
  const real = /^\d{4}-\d\d-\d\d$/.test(date) && !Number.isNaN(Date.parse(date));
  return real && date >= today ? date : null;
}

export function writeLegs(search: string, legs: LegLink[], start: string): string {
  const params = new URLSearchParams(search);
  params.delete("leg");
  params.delete("start");
  for (const { from, to, trains, nights, byBus } of legs) {
    params.append("leg", [from, to, trains, nights, ...(byBus ? ["bus"] : [])].join("_"));
  }
  if (legs.length) params.set("start", start);
  return params.toString();
}

/** The date of every journey, and last the one of the journey to come. */
export function legDates(start: string, nights: number[]): string[] {
  const dates = [start];
  for (const n of nights) dates.push(shiftDate(dates[dates.length - 1], n));
  return dates;
}

export const withNights = (legs: TripLeg[], index: number, nights: number): TripLeg[] =>
  legs.map((leg, i) => (i === index ? { ...leg, nights: Math.min(Math.max(nights, 0), MAX_NIGHTS) } : leg));

/** The station a journey leaves from; a city has several. */
export function journeyStart(journey: Journey, byId: Map<string, Station>): Station | undefined {
  const first = journey.legs[0];
  return byId.get(first?.type === "transfer" ? first.from_id : first?.from);
}

/** The journey a link means: same number of trains, else the best one. */
export function linkedJourney(dest: Destination, trains: number, byBus: boolean): ShownEntry | null {
  const d = byBus ? dest.bus ?? dest : dest.journeys.length > 0 ? dest : dest.bus ?? dest;
  const j = d.journeys.find((x) => x.trains === trains);
  return j ? { d, j } : bestTrip(d, 3 as MaxTrains, Infinity);
}

/** One journey in place of two, without the stop between them. `reach` is what the
 *  first one's start reaches. Null when nothing goes there. */
export function skipStop(
  first: TripLeg, second: TripLeg, reach: ReachFile, maxTrains: MaxTrains,
  byId: Map<string, Station>, cityOf: (id: string) => string | undefined,
): TripLeg | null {
  const city = cityOf(second.destination.id);
  const dest = reach.destinations.find((d) => d.id === second.destination.id)
    ?? reach.destinations.find((d) => city !== undefined && cityOf(d.id) === city);
  const destination = dest && byId.get(dest.id);
  const trip = dest && linkedJourney(dest, maxTrains, false);
  if (!destination || !trip) return null;
  return {
    ...first, destination, trip, byBus: trip.d.mode === "bus", nights: second.nights,
    start: journeyStart(trip.j, byId) ?? first.start,
  };
}

const SAME_CITY_KM = 10;

/** Where the next journey can start: the destination itself, or for a place
 *  without trains of its own (a bus stop) the nearest train station in the city. */
export function nextStart(destination: Station, stations: Station[]): Station | null {
  if (destination.has_reach && !destination.only_bus) return destination;
  const near = stations
    .filter((s) => s.has_reach && !s.only_bus && !s.small)
    .map((s) => ({ s, km: distanceKm(s, destination) }))
    .filter(({ km }) => km <= SAME_CITY_KM)
    .sort((a, b) => a.km - b.km);
  return near[0]?.s ?? (destination.has_reach ? destination : null);
}

/** The line of one journey, leg by leg, curved through its real stops. */
export function journeyPaths(journey: Journey, byId: Map<string, Station>): [number, number][][] {
  const first = journey.legs.find(isTrainLeg);
  if (!first) return [];
  const alone: ReachFile = {
    origin: first.from, computed_at: "", sample_date: "",
    destinations: [{ id: "", direct_per_day: 1, journeys: [journey] }],
  };
  return journeyLegPaths(journey, byId, bundleLines(alone, byId));
}

/** The numbered stops of a trip. A city visited twice gets both numbers. */
export function tripStops(
  legs: { start: Station; destination: Station }[], cityOf: (id: string) => string | undefined,
): { station: Station; label: string }[] {
  if (legs.length === 0) return [];
  const stops = new Map<string, { station: Station; label: string }>();
  [legs[0].start, ...legs.map((leg) => leg.destination)].forEach((station, i) => {
    const place = cityOf(station.id) ?? station.id;
    const known = stops.get(place);
    stops.set(place, { station: known?.station ?? station, label: known ? `${known.label}·${i + 1}` : `${i + 1}` });
  });
  return [...stops.values()];
}
