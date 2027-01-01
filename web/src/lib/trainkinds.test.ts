import { expect, it } from "vitest";
import { keepKinds } from "./trainkinds";
import type { Destination, ReachFile } from "./types";

const to = (id: string, ...trains: string[]): Destination => ({
  id, direct_per_day: 1, journeys: [{ trains: trains.length, duration_min: 60,
    legs: trains.map((train) => ({ train, dep: "", arr: "", from: "A", to: id })) }],
});
const bus: Destination = { id: "bus", direct_per_day: 0, journeys: [], bus: to("bus", "FlixBus 1") };
const reach: ReachFile = { origin: "A", computed_at: "", sample_date: "",
  destinations: [to("ice", "ICE 29"), to("rj", "RJX 866"), to("re", "RE 5"), to("both", "IC 1", "R 323"), bus] };
const ids = (r: ReachFile) => r.destinations.map((d) => d.id);

it("keeps only journeys whose trains are all switched on, and the buses", () => {
  expect(keepKinds(reach, true, true)).toBe(reach);
  expect(ids(keepKinds(reach, true, false))).toEqual(["ice", "rj", "bus"]);
  expect(ids(keepKinds(reach, false, true))).toEqual(["re", "bus"]);
  expect(ids(keepKinds(reach, false, false))).toEqual(["bus"]);
});
