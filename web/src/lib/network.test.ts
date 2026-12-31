import { expect, it } from "vitest";
import { networkGeoJSON } from "./network";
import type { Station } from "./types";

it("draws a line between known stations and skips unknown ones", () => {
  const byId = new Map(["A", "B"].map((id, i) => [id, { id, name: id, lat: 50, lon: 8 + i } as Station]));
  const { features } = networkGeoJSON([["A", "B", true], ["B", "gone", false]], byId);
  expect(features).toHaveLength(1);
  expect(features[0].properties).toEqual({ fast: true });
  expect(features[0].geometry.coordinates[0]).toEqual([8, 50]);
  expect(features[0].geometry.coordinates.at(-1)).toEqual([9, 50]);
});
