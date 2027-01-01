import { expect, it } from "vitest";
import { biggestNetwork, knownLinks, networkGeoJSON, nextHub, trackCurves } from "./network";
import type { HubLink, Station } from "./types";

it("draws a line between known stations and skips unknown ones", () => {
  const byId = new Map(["A", "B"].map((id, i) => [id, { id, name: id, lat: 50, lon: 8 + i } as Station]));
  const { features } = networkGeoJSON(trackCurves(knownLinks([["A", "B"], ["B", "gone"]], byId), byId));
  expect(features).toHaveLength(1);
  expect(features[0].geometry.coordinates[0]).toEqual([8, 50]);
  expect(features[0].geometry.coordinates.at(-1)).toEqual([9, 50]);
});

it("sends the pet train onward, and back at a dead end or the edge of the view", () => {
  const links: HubLink[] = [["A", "B"], ["B", "C"]];
  const all = () => true;
  expect(nextHub(links, "B", "A", all)).toBe("C");
  expect(nextHub(links, "C", "B", all)).toBe("B");
  expect(nextHub(links, "B", "A", (id) => id !== "C")).toBe("A");
  expect(nextHub(links, "B", "A", () => false)).toBe("C");
});

it("keeps the pet train off small separate networks", () => {
  const links: HubLink[] = [["Porto", "Lisboa"], ["C", "D"], ["A", "B"], ["B", "C"]];
  expect(biggestNetwork(links)).toEqual(links.slice(1));
  expect(biggestNetwork([])).toEqual([]);
});
