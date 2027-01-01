import { expect, it } from "vitest";
import { contains, reachInBox, withMargin } from "./closeLines";
import type { Journey, ReachFile, Station } from "./types";

const byId = new Map(["a", "b", "c", "d", "e"].map((id, i) =>
  [id, { id, name: id, lat: 50, lon: i, country: "DE", has_reach: true } as Station]));
const journey = (trains: number, ...stops: string[]): Journey => ({ trains, duration_min: 60, legs: [
  { train: "RE", dep: "", arr: "", from: stops[0], via: stops.slice(1, -1), to: stops.at(-1)! }] });
const reach: ReachFile = { origin: "a", destinations: [
  { id: "e", direct_per_day: 1, journeys: [journey(1, "a", "b", "c", "d", "e")] },
  { id: "b", direct_per_day: 1, journeys: [journey(1, "a", "b")] },
  { id: "c", direct_per_day: 1, journeys: [journey(2, "b", "c")] },
] };
const box = (west: number, east: number) => ({ west, east, south: 49, north: 51 });
const drawn = (r: ReachFile) => r.destinations.map((d) => [d.id, ...d.journeys.flatMap((j) => j.legs.map((l) =>
  l.type === "transfer" ? "" : [l.from, ...l.via!, l.to].join("")))]);

it("keeps the stretch on screen with the next stop on both sides", () => {
  expect(drawn(reachInBox(reach, box(1.5, 2.5), byId, 2))).toEqual([["e", "bcd"], ["c", "bc"]]);
  expect(drawn(reachInBox(reach, box(1.5, 2.5), byId, 1))).toEqual([["e", "bcd"]]);
  expect(drawn(reachInBox(reach, box(7, 8), byId, 2))).toEqual([]);
});

it("covers more than the screen, so small moves need nothing new", () => {
  const wide = withMargin(box(1, 2));
  expect(contains(wide, box(1.4, 2.4))).toBe(true);
  expect(contains(wide, box(1.6, 2.6))).toBe(false);
});
