import { expect, it } from "vitest";
import { bundleLines } from "./bundle";
import { distanceKm } from "./smoothPaths";
import type { ReachFile, Station } from "./types";

const station = (id: string, lon: number, lat: number): Station =>
  ({ id, name: id, lat, lon, country: "FR", has_reach: true });
const byId = new Map([
  station("O", 2, 48), station("O2", 2.05, 48), station("far", 6, 44), station("near", 5.7, 44.6),
  station("west", -3, 48), station("mid", 4, 46.1),
].map((s) => [s.id, s]));
/** One direct train per list of stops. */
const reach = (...trains: string[][]): ReachFile => ({
  origin: "O", computed_at: "", sample_date: "",
  destinations: trains.map((stops) => ({
    id: stops.at(-1)!, direct_per_day: 1, journeys: [{ trains: 1, duration_min: 60, legs: [
      { train: "", dep: "", arr: "", from: stops[0], via: stops.slice(1, -1), to: stops.at(-1)! },
    ] }],
  })),
});
const shape = (lines: ReturnType<typeof bundleLines>, key: string) => lines.get(key)!;
const length = (coords: [number, number][]) => coords.slice(1).reduce((km, [lon, lat], i) =>
  km + distanceKm(station("", coords[i][0], coords[i][1]), station("", lon, lat)), 0);

it("lets lines in one direction share their first piece, and others not", () => {
  const lines = bundleLines(reach(["O", "far"], ["O", "near"], ["O", "west"]), byId);
  const [far, near, west] = ["O|far", "O|near", "O|west"].map((key) => shape(lines, key));
  expect(far.pieces![0]).toBe(near.pieces![0]);
  expect(far.pieces!.at(-1)).not.toBe(near.pieces!.at(-1));
  expect(west.pieces).toHaveLength(1);
});

it("ends every line exactly at its stations and hardly makes it longer", () => {
  const lines = bundleLines(reach(["O", "far"], ["O", "near"], ["O", "west"]), byId);
  for (const id of ["far", "near", "west"]) {
    const { fwd, rev } = shape(lines, `O|${id}`);
    const { lon, lat } = byId.get(id)!;
    expect(fwd[0]).toEqual([2, 48]);
    expect(fwd.at(-1)).toEqual([lon, lat]);
    expect(rev[0]).toEqual([lon, lat]);
    expect(length(fwd)).toBeLessThan(1.1 * distanceKm(byId.get("O")!, byId.get(id)!));
  }
});

it("draws a fast train along the stations slower trains serve, unless that is a detour", () => {
  const lines = bundleLines(reach(["O", "mid", "far"], ["O", "far"]), byId);
  expect(shape(lines, "O|far").fwd).toContainEqual([4, 46.1]);
  const detour = bundleLines(reach(["O", "west", "far"], ["O", "far"]), byId);
  expect(shape(detour, "O|far").fwd).not.toContainEqual([-3, 48]);
});

it("starts at the picked station although a train leaves from another one in the city", () => {
  const lines = bundleLines(reach(["O", "west"], ["O2", "far"], ["O2", "gone"]), byId);
  expect(shape(lines, "O2|far").fwd[0]).toEqual([2, 48]);
  expect(lines.size).toBe(2); // the unknown station is left out
});
