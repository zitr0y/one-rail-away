import { describe, expect, it } from "vitest";
import { rhythmLabel, smallStationList, smallStationReach, withSmallStations } from "./feeders";
import type { Destination, ReachFile } from "./types";

const [dorf, weiler] = smallStationList({
  hubs: ["h", "g"], lines: ["RE 5", "RB 1"],
  stations: [
    { id: "s", name: "Dorf", lat: 51, lon: 9, bookable: true,
      out: [[0, 25, 18, 0], [1, 40, 9, 1]], in: [[0, 24, 18, 0]] },
    { id: "w", name: "Weiler", lat: 52, lon: 9, bookable: false, out: [], in: [[1, 10, 5, 1]] },
  ],
});
const to = (id: string, ...journeys: [trains: number, minutes: number][]): Destination => ({
  id, direct_per_day: 3, journeys: journeys.map(([trains, duration_min]) => ({
    trains, duration_min, legs: [{ train: "ICE", dep: "", arr: "", from: "x", to: id }],
  })),
});
const reach = (origin: string, ...destinations: Destination[]): ReachFile =>
  ({ origin, computed_at: "", sample_date: "", destinations });
const times = (r: ReachFile, id: string) =>
  r.destinations.find((d) => d.id === id)?.journeys.map((j) => [j.trains, j.duration_min]);

describe("from a small station", () => {
  const r = smallStationReach(dorf, [
    reach("h", to("far", [1, 100], [3, 80]), to("g", [1, 60])), reach("g", to("far", [1, 70])),
  ]);
  it("counts the regional train and the change, over the best hub", () => {
    expect(r.origin).toBe("s");
    expect(times(r, "far")).toEqual([[2, 40 + 15 + 70]]); // via g; via h takes 140
  });
  it("reaches the hubs themselves nonstop", () => {
    expect(times(r, "h")).toEqual([[1, 25]]);
    expect(times(r, "g")).toEqual([[1, 40]]); // riding on via h is slower
    expect(r.destinations.find((d) => d.id === "h")!.journeys[0].legs[0])
      .toMatchObject({ train: "RE 5", estimate: { minutes: 25, perDay: 18 } });
  });
});

describe("to a small station", () => {
  it("adds one regional train, within three trains in total", () => {
    const r = withSmallStations(reach("o", to("h", [2, 200], [3, 100])), [dorf, weiler], ["o"]);
    expect(times(r, "s")).toEqual([[3, 200 + 15 + 24]]);
    expect(times(r, "w")).toBeUndefined();
  });
  it("is nonstop from a hub, also when the hub is one station of a chosen city", () => {
    expect(times(withSmallStations(reach("o"), [dorf], ["o", "h"]), "s")).toEqual([[1, 24]]);
  });
  it("adds nothing for a trip that starts at a small station", () => {
    const r = reach("s", to("h", [1, 25]));
    expect(withSmallStations(r, [dorf, weiler], ["s"])).toBe(r);
  });
});

it("describes a rhythm without inventing times", () => {
  expect([40, 18, 9, 4].map(rhythmLabel)).toEqual([
    "roughly every half hour", "roughly hourly", "roughly every two hours",
    "about 4 trains per weekday",
  ]);
});
