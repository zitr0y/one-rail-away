// Shareable links: ?from=Berlin+Hbf&to=Paris+Est&trains=2&hours=8
// Stations are written by NAME: feed ids change with every data refresh.
import { TIME_MAX } from "../components/TimeSlider";
import { initialMaxTrains, type MaxTrains } from "./geojson";
import { cityLabel, norm, type FieldOption } from "./planner";
import type { CityGroups, Station } from "./types";

export interface Trip {
  from: string | null; // linkName of a station, or "Berlin (All stations)"
  to: string | null;
  maxTrains: MaxTrains;
  maxMinutes: number; // TIME_MAX = no limit
  small: boolean; // from or to is a small station, which only that switch loads
  bus: boolean; // from is a bus stop, or the trip shown is by bus
}

export function readTrip(search: string, hostname: string): Trip {
  const params = new URLSearchParams(search);
  const minutes = Number(params.get("hours")) * 60;
  return {
    from: params.get("from"),
    to: params.get("to"),
    maxTrains: initialMaxTrains(search, hostname),
    maxMinutes: Number.isInteger(minutes / 60) && minutes >= 60 && minutes < TIME_MAX
      ? minutes : TIME_MAX,
    small: params.get("small") === "1",
    bus: params.get("bus") === "1",
  };
}

/** The query string for a trip ("" for the plain start page). Unrelated
 *  parameters already in `search` are kept. */
export function writeTrip(search: string, hostname: string, trip: Trip): string {
  const params = new URLSearchParams(search);
  const showTrains = trip.from || trip.maxTrains !== initialMaxTrains("", hostname);
  const values = {
    from: trip.from,
    to: trip.to,
    trains: showTrains ? String(trip.maxTrains) : null,
    hours: trip.maxMinutes < TIME_MAX ? String(trip.maxMinutes / 60) : null,
    small: trip.small ? "1" : null,
    bus: trip.bus ? "1" : null,
  };
  for (const [key, value] of Object.entries(values)) {
    params.delete(key); // re-added at the end, so the order is always the same
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return query && `?${query}`;
}

/** The station's name in links. A bus stop is marked: a train station may have the same name. */
export function linkName(station: Station): string {
  return station.id.startsWith("bus:") ? `${station.name} (FlixBus)` : station.name;
}

/** The station with this name in a link. A few names occur twice: the busier one wins. */
export function findStation(name: string, stations: Station[], busLink: boolean): Station | undefined {
  let matches = stations.filter((s) => norm(linkName(s)) === norm(name));
  // The first bus links had the stop's bare name.
  if (matches.length === 0 && busLink) matches = stations.filter((s) => norm(s.name) === norm(name));
  return matches
    .sort((a, b) => Number(b.has_reach) - Number(a.has_reach) || (b.n_dest ?? 0) - (a.n_dest ?? 0))[0];
}

/** The From choice (city or station) with this name. */
export function findOrigin(
  name: string, stations: Station[], cityGroups: CityGroups, busLink: boolean,
): FieldOption | undefined {
  const city = Object.keys(cityGroups).find((c) => norm(cityLabel(c)) === norm(name));
  if (city) {
    return { kind: "city", city, memberIds: cityGroups[city], label: cityLabel(city), group: "", disabled: false };
  }
  const station = findStation(name, stations, busLink);
  return station && { kind: "station", station, group: "", disabled: false };
}
