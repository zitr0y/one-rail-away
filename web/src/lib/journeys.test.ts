import { expect, it } from "vitest";
import { unpackReach } from "./journeys";

it("unpacks journeys with a walk between two stations", () => {
  const ids = ["berlin", "paris-est", "paris-nord", "lille"];
  const reach = unpackReach({
    version: "v1", origin: 0, walks: [[2, 9, "walk"]],
    legs: [["ICE 1", "07:05", "14:50", 0, 1], ["TGV 2", "15:30", "16:30", 2, 3]],
    to: [[1, 2, 0, [465, 0]], [3, 0, 1, [565, 0, -1, 1]]],
  }, ids);
  expect(reach.origin).toBe("berlin");
  const [paris, lille] = reach.destinations;
  expect(paris).toMatchObject({ id: "paris-est", direct_per_day: 2, limited: false });
  expect(lille.limited).toBe(true);
  expect(lille.journeys[0]).toMatchObject({ trains: 2, duration_min: 565 });
  expect(lille.journeys[0].legs[1]).toEqual(
    { type: "transfer", mode: "walk", minutes: 9, from_id: "paris-est", to_id: "paris-nord" });
});
