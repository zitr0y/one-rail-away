import { expect, it } from "vitest";
import { busAlternative, busStarts, withBus, withoutBus } from "./bus";
import { bestTrip } from "./geojson";
import { destOptions } from "./planner";
import { hiddenStations } from "./smallStations";
import type { BusFile, Destination, ReachFile, Station } from "./types";

const stop = (id: string, extra: Partial<Station> = {}): Station =>
  ({ id, name: id, lat: 50, lon: 8, country: "DE", has_reach: true, ...extra });
const bus: BusFile = {
  stations: [stop("bus:zob"), stop("bus:far")], shared_ids: ["C"],
  walks: [
    { bus_id: "bus:zob", train_id: "A", minutes: 4 },
    { bus_id: "bus:far", train_id: "F", minutes: 6 },
  ],
};
const dest = (id: string, trains: number, duration_min: number, from: string): Destination => ({
  id, direct_per_day: 1,
  journeys: [{ trains, duration_min, legs: [{ train: "T", dep: "", arr: "", from, to: id }] }],
});
const reach = (origin: string, ...destinations: Destination[]): ReachFile =>
  ({ origin, computed_at: "", sample_date: "", destinations });

const trains = reach("A", dest("C", 2, 200, "A"));
const starts = busStarts(["A"], bus);
const both = withBus(
  trains, starts, [reach("bus:zob", dest("C", 1, 300, "bus:zob"), dest("bus:far", 1, 60, "bus:zob"))], bus);
const get = (id: string) => both.destinations.find((d) => d.id === id)!;

it("walks to the bus stop, and on to a train station near the last one", () => {
  expect(starts).toEqual([{ id: "bus:zob", from: "A", walk: 4 }]);
  const { j } = bestTrip(get("F"), 1)!;
  expect(j.duration_min).toBe(4 + 60 + 6);
  expect(j.legs.map((l) => l.type === "transfer" ? `${l.from_id}>${l.to_id}` : l.train))
    .toEqual(["A>bus:zob", "T", "bus:far>F"]);
});

it("shows the train first and the bus when asked, or when no train fits", () => {
  expect(bestTrip(get("C"), 2)!.d.mode).toBeUndefined();
  expect(bestTrip(get("C"), 2, Infinity, true)!.j.duration_min).toBe(304);
  expect(bestTrip(get("C"), 1)!.d.mode).toBe("bus");
});

it("leaves nothing behind when switched off", () => {
  expect(withoutBus(both)).toEqual(trains);
});

it("marks places only a bus reaches in the To field", () => {
  const byId = new Map([stop("C"), stop("bus:far")].map((s) => [s.id, s]));
  const tag = (q: string) => destOptions(both, byId, q, Infinity).map((o) => [o.group, o.byBus]);
  expect(tag("bus:far")).toEqual([["Nonstop", true]]);
});

it("never hides a train station behind a busier bus stop", () => {
  const stations = [stop("bus:zob", { only_bus: true, n_routes: 90 }), stop("A", { n_routes: 1 })];
  expect([...hiddenStations(stations)]).toEqual([["bus:zob", "A"]]);
});

it("compares a train with the bus to another stop in the same city", () => {
  const to = stop("C2", { lat: 50.05 }); // 5.5 km from C, where only the bus goes nonstop
  const byId = new Map([to, stop("C"), stop("bus:far", { lat: 52 })].map((s) => [s.id, s]));
  expect(busAlternative(both, to, byId, 1, Infinity)?.d.id).toBe("C");
  expect(busAlternative(both, to, byId, 1, 300)).toBeNull();
});
