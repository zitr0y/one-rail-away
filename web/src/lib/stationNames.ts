import type { CityLookup } from "./cities";
import type { Station } from "./types";

/** Station words that say nothing on a zoomed-out map: "Milano Centrale" → "Milano". */
const STATION_WORDS = new RegExp(
  "[ -](Hbf|Hauptbahnhof|Bahnhof|Bf|HB|SBB|Centraal|Centrale|Central|Centrum|Centralna|Główny|Glowny|"
  + "Główna|Glowna|Główne|Glowne|hl\\. ?(n|st)\\.|hlavní nádraží|Termini|TGV|Part[ -]Dieu|Matabiau|"
  + "Saint-Charles|Cornavin|Sants|Saint-Jean|Saint-Roch|Bénédictins|Porta Nuova|Piazza Principe|"
  + "Glavni kolodvor|St\\. Pancras Int\\.|S\\. ?Maria Novella|H|St\\.)$", "i");

/** The place a station stands for: "Frankfurt(Main)Hbf" → "Frankfurt". */
export function placeName(name: string): string {
  const plain = name.replace(/\(.*?\)|\/Donau/g, " ").replace(/\s+/g, " ").trim();
  return plain.replace(STATION_WORDS, "").trim() || name;
}

/** `routes`: train routes at all stations of the place together, hidden ones too. */
export interface NamedStation { station: Station; place: string; routes: number }

/** The names from afar: every place once, at its most important station. The
 *  others get an empty place and show their full name only close up. */
export function namedStations(stations: Station[], cities: CityLookup, all = stations): NamedStation[] {
  const used = new Set<string>();
  const placeOf = (s: Station) => cities.cityForStation(s.id) ?? placeName(s.name);
  const routes = new Map<string, number>();
  for (const s of all) routes.set(placeOf(s), (routes.get(placeOf(s)) ?? 0) + (s.n_routes ?? 0));
  const importance = (s: Station) => (s.is_capital ? 1000 : 0) + (s.n_routes ?? 0);
  return [...stations].sort((a, b) => importance(b) - importance(a)).map((station) => {
    const place = placeOf(station);
    const first = !used.has(place);
    used.add(place);
    return { station, place: first ? place : "", routes: first ? routes.get(place)! : station.n_routes ?? 0 };
  });
}
