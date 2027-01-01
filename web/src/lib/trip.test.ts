import { expect, it } from "vitest";
import {
  journeyPaths, legDates, linkedJourney, nextStart, readLegs, readStartDate, skipStop, tripStops, writeLegs,
  type TripLeg,
} from "./trip";
import type { Destination, Journey, Station } from "./types";

const station = (id: string, lon: number, extra: Partial<Station> = {}): Station =>
  ({ id, name: id, lat: 50, lon, country: "DE", has_reach: true, ...extra });
const journey = (trains: number, from = "A", to = "B"): Journey =>
  ({ trains, duration_min: 60, legs: [{ train: "IC", dep: "", arr: "", from, to }] });

it("writes a trip into the link and reads it back", () => {
  const legs = [
    { from: "Berlin Hbf", to: "Paris Est", trains: 1, nights: 2, byBus: false },
    { from: "Paris (All stations)", to: "Lille (Gare) (FlixBus)", trains: 1, nights: 0, byBus: true },
  ];
  const search = writeLegs("?x=1&leg=old", legs, "2027-01-11");
  expect(readLegs(search)).toEqual(legs);
  expect(readStartDate(search, "2027-01-01")).toBe("2027-01-11");
  expect(writeLegs(search, [], "2027-01-11")).toBe("x=1");
});

it("ignores broken journeys and dates in a link", () => {
  expect(readLegs("?leg=Berlin&leg=A_B_9_1&leg=A_B_1_-3&leg=A_B_1_x")).toEqual([]);
  for (const date of ["2026-12-31", "tomorrow", "2027-99-99"]) {
    expect(readStartDate(`?start=${date}`, "2027-01-01")).toBeNull();
  }
});

it("counts the nights into the dates, over the end of a month", () => {
  expect(legDates("2027-01-30", [2, 0])).toEqual(["2027-01-30", "2027-02-01", "2027-02-01"]);
});

it("finds the journey a link means", () => {
  const dest: Destination = { id: "B", direct_per_day: 1, journeys: [journey(1), journey(2)],
    bus: { id: "B", direct_per_day: 1, mode: "bus", journeys: [journey(1)] } };
  expect(linkedJourney(dest, 2, false)!.j.trains).toBe(2);
  expect(linkedJourney(dest, 3, false)!.j.trains).toBe(1);
  expect(linkedJourney(dest, 1, true)!.d.mode).toBe("bus");
});

it("goes on from the train station near a bus stop", () => {
  const stop = station("bus:x", 8.02, { only_bus: true });
  const near = station("hbf", 8);
  expect(nextStart(stop, [near, station("far", 9)])).toBe(near);
  expect(nextStart(near, [])).toBe(near);
  expect(nextStart(station("closed", 20, { has_reach: false }), [near])).toBeNull();
});

it("numbers the stops, a city visited twice only once", () => {
  const [a, b, a2] = [station("a", 8), station("b", 9), station("a2", 8.01)];
  const stops = tripStops(
    [{ start: a, destination: b }, { start: b, destination: a2 }], (id) => (id.startsWith("a") ? "A" : undefined));
  expect(stops.map((s) => [s.station.id, s.label])).toEqual([["a", "1·3"], ["b", "2"]]);
});

it("draws a journey from its first to its last stop", () => {
  const byId = new Map([station("A", 8), station("B", 9)].map((s) => [s.id, s]));
  const [path] = journeyPaths(journey(1), byId);
  expect([path[0], path.at(-1)]).toEqual([[8, 50], [9, 50]]);
});

it("joins two journeys when the stop between them goes, also at another station of the city", () => {
  const [a, b, c, c2] = [station("a", 8), station("b", 9), station("c", 10), station("c2", 10.01)];
  const byId = new Map([a, b, c, c2].map((s) => [s.id, s]));
  const reach = { origin: "a", computed_at: "", sample_date: "", destinations: [
    { id: "b", direct_per_day: 1, journeys: [journey(1, "a", "b")] },
    { id: "c2", direct_per_day: 1, journeys: [journey(2, "a", "c2")] },
  ] };
  const leg = (start: Station, destination: Station, nights: number): TripLeg => ({
    from: start.name, start, destination, nights, byBus: false, reach, cityOrigin: null,
    trip: { d: reach.destinations[0], j: journey(1, start.id, destination.id) },
  });
  const cityOf = (id: string) => (id.startsWith("c") ? "C" : undefined);
  const joined = skipStop(leg(a, b, 1), leg(b, c, 3), reach, 1, byId, cityOf)!;
  expect([joined.start.id, joined.destination.id, joined.nights, joined.trip.j.trains]).toEqual(["a", "c2", 3, 2]);
  expect(skipStop(leg(a, b, 1), leg(b, station("z", 20), 1), reach, 3, byId, cityOf)).toBeNull();
});
