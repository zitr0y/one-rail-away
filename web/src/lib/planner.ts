// Pure helpers for the unified journey planner. No React, unit-testable.
// Spec: docs/superpowers/specs/2026-07-12-unified-planner-panel-design.md.
import type { CityGroups, ReachFile, Station } from "./types";
import { CITY_EXONYMS, type CityLookup } from "./cities";
import { journeysWithin } from "./geojson";

// Letters NFKD leaves whole, so "bialystok" finds "Białystok".
const FOLD: Record<string, string> = { ł: "l", ø: "o", đ: "d", æ: "ae", œ: "oe", ß: "ss" };

/** Fold diacritics + lowercase so "zur" matches "Zürich", "munch" → "München".
 *  Same as normalize() in server/app.py (ö→o, not ö→oe). */
export function norm(s: string): string {
  // \u0300-\u036f = combining diacritical marks left after NFKD decomposition.
  return s.toLowerCase().replace(/[łøđæœß]/g, (letter) => FOLD[letter])
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export type DestGroup =
  | "local transit" | "Nonstop" | "One stop (1 change)" | "Two stops (2 changes)" | "Not reachable"
  | "Between small stations: not covered";
const GROUP_BY_TRAINS: DestGroup[] = ["Nonstop", "One stop (1 change)", "Two stops (2 changes)"];
const GROUP_ORDER: DestGroup[] = [
  "local transit", ...GROUP_BY_TRAINS, "Not reachable", "Between small stations: not covered",
];

export interface StationFieldOption {
  kind: "station";
  station: Station;
  group: DestGroup | ""; // "" = ungrouped (the From field)
  disabled: boolean; // grayed + non-selectable (beyond current filter / unreachable)
  byBus?: boolean; // only a bus goes there (To), or leaves from there (From)
}

export interface CityFieldOption {
  kind: "city";
  city: string;
  memberIds: string[];
  label: string;
  group: "";
  disabled: false;
}

export type FieldOption = StationFieldOption | CityFieldOption;

/** Wrap plain search results (the From field) as ungrouped, selectable options. */
export function toFieldOptions(stations: Station[]): FieldOption[] {
  return stations.map((station) => ({
    kind: "station", station, group: "" as const, disabled: false, byBus: station.only_bus,
  }));
}

/** "nonstop", "1 change" or "2 changes". */
export function changesLabel(trains: number): string {
  if (trains === 1) return "nonstop";
  return trains === 2 ? "1 change" : `${trains - 1} changes`;
}

/** How a whole-city origin is shown, and written in shared links. */
export function cityLabel(city: string): string {
  return `${city} (All stations)`;
}

/** Small stations or bus stops for the From field, names starting with the query first. */
export function smallOptions(small: Station[], query: string, limit = 6): FieldOption[] {
  const q = norm(query.trim());
  if (q.length < 2) return [];
  return toFieldOptions(small
    .filter((s) => s.has_reach && norm(s.name).includes(q))
    .sort((a, b) => Number(norm(b.name).startsWith(q)) - Number(norm(a.name).startsWith(q))
      || a.name.length - b.name.length || a.name.localeCompare(b.name))
    .slice(0, limit));
}

/** Matching curated city origins for the From field. */
export function cityOptions(cities: CityGroups, query: string): FieldOption[] {
  const q = norm(query.trim());
  if (q.length < 2) return [];
  return Object.entries(cities)
    .filter(([city]) => (
      norm(city).includes(q) || CITY_EXONYMS[city]?.some((alias) => norm(alias).includes(q))
    ))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([city, memberIds]) => ({
      kind: "city" as const,
      city,
      memberIds,
      label: cityLabel(city),
      group: "" as const,
      disabled: false,
    }));
}

/**
 * To-field options for the current origin, grouped by the minimum number of
 * trains needed to reach each match within the time cap. Searches ALL stations
 * (so genuinely unreachable ones can be shown as "Not reachable"). Every
 * reachable option is selectable regardless of the current stop filter — picking
 * one bumps the filter to accommodate (handled in App); only options without a
 * journey (not a destination, local transit, or over the time cap) are disabled.
 */
export function destOptions(
  reach: ReachFile | null,
  stationsById: Map<string, Station>,
  query: string,
  filterMinutes: number,
  cities?: CityLookup,
  limit = 12,
): StationFieldOption[] {
  if (!reach) return [];
  const q = norm(query.trim());
  if (q.length < 2) return [];

  const destById = new Map(reach.destinations.map((d) => [d.id, d]));
  const fromSmall = stationsById.get(reach.origin)?.small !== undefined;
  const out: StationFieldOption[] = [];

  for (const s of stationsById.values()) {
    if (s.id === reach.origin) continue; // don't offer the origin as a destination
    if (!norm(s.name).includes(q)) continue;

    const d = destById.get(s.id);
    let group: DestGroup;
    let disabled: boolean;
    let byBus = false;
    if (!d) {
      const originCity = cities?.cityForStation(reach.origin);
      if (fromSmall && s.small) {
        group = "Between small stations: not covered";
        disabled = true;
      } else if (originCity && originCity === cities?.cityForStation(s.id)) {
        group = "local transit"; // same city: no train journey to show
        disabled = true;
      } else {
        group = "Not reachable";
        disabled = true;
      }
    } else {
      const within = journeysWithin(d, filterMinutes);
      if (within.length === 0) {
        group = "Not reachable"; // reachable, but not within the time cap
        disabled = true;
      } else {
        const minTrains = Math.min(...within.map((j) => j.trains));
        group = GROUP_BY_TRAINS[minTrains - 1] ?? "Two stops (2 changes)";
        byBus = !d.journeys.includes(within[0]);
        disabled = false; // selectable; picking it bumps the stop filter in App
      }
    }
    out.push({ kind: "station", station: s, group, disabled, byBus });
  }

  // Small stations and bus stops only take the places the others leave free;
  // a bus stop within reach still goes before a train station out of reach.
  const rank = (o: StationFieldOption) => {
    if (o.station.small || (o.station.only_bus && o.disabled)) return 3;
    if (o.group === "Not reachable") return 2;
    return o.station.only_bus ? 1 : 0;
  };
  return out.sort((a, b) => rank(a) - rank(b) || byGroup(a, b)).slice(0, limit).sort(byGroup);
}

function byGroup(a: StationFieldOption, b: StationFieldOption): number {
  const ga = GROUP_ORDER.indexOf(a.group as DestGroup);
  const gb = GROUP_ORDER.indexOf(b.group as DestGroup);
  if (ga !== gb) return ga - gb;
  return a.station.name.localeCompare(b.station.name);
}

/** Swap needs both endpoints, and a destination that can itself be an origin. */
export function swapEnabled(hasOrigin: boolean, destHasReach: boolean): boolean {
  return hasOrigin && destHasReach;
}

/** The To field is usable only once an origin (and its reach set) exists. */
export function toEnabled(hasOrigin: boolean): boolean {
  return hasOrigin;
}

export function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h ? `${h} h` : ""}${h && m ? " " : ""}${m || !h ? `${m} min` : ""}`;
}
