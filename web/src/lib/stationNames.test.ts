import { expect, it } from "vitest";
import { buildCityLookup } from "./cities";
import { namedStations, placeName } from "./stationNames";
import type { Station } from "./types";

it.each([
  ["Frankfurt(Main)Hbf", "Frankfurt"], ["Zürich HB", "Zürich"], ["København H", "København"],
  ["Praha hl.n.", "Praha"], ["Bratislava hl.st.", "Bratislava"], ["St. Gallen", "St. Gallen"], ["Vejle St.", "Vejle"],
  ["Köln/Bonn Flughafen", "Köln/Bonn Flughafen"], ["Linz/Donau Hbf", "Linz"], ["Zagreb Glavni kolodvor", "Zagreb"],
  ["London St. Pancras Int.", "London"], ["Frankfurt(Main)West", "Frankfurt West"],
])("%s stands for %s", (name, place) => expect(placeName(name)).toBe(place));

it("names every place once, at its biggest station", () => {
  const station = (id: string, name: string, n_routes: number) => ({ id, name, n_routes }) as Station;
  const cities = buildCityLookup({ Berlin: ["a", "b"] });
  const named = namedStations([station("a", "Südkreuz", 9), station("b", "Berlin Hbf", 80)], cities);
  expect(named.map((n) => [n.station.id, n.place])).toEqual([["b", "Berlin"], ["a", ""]]);
  expect(named[0].routes).toBe(89); // both stations count for the city
});
