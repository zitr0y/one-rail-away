// Which stations the map leaves out until it is zoomed in, and how journeys are
// drawn without them (backlog AI). Pure functions plus the remembered setting.
import { useCallback, useState } from "react";
import { distanceKm } from "./smoothPaths";
import type { Journey, Leg, ReachFile, Station } from "./types";

/** TUNING POINTS. A station with hardly any routes needs MAX_SPACING_KM to the
 *  next bigger one to be shown; the distance shrinks to MIN_SPACING_KM for a
 *  hub. The rule is relative to the surroundings on purpose: a global
 *  threshold emptied Spain while Poland stayed overfull. */
const MAX_SPACING_KM = 60;
const MIN_SPACING_KM = 10;
const HUB_ROUTES = 40;

const KM_PER_DEG = 111.32;

/** Hidden station id → the shown station in the same city that stands in for
 *  it on lines, or null when there is none. Capitals are never hidden. */
export type HiddenStations = Map<string, string | null>;

function nearestWithin(limitKm: number, s: Station, others: Station[]) {
  let nearest: Station | null = null;
  let nearestKm = limitKm;
  for (const k of others) {
    if (Math.abs(k.lat - s.lat) * KM_PER_DEG >= nearestKm) continue;
    const km = distanceKm(k, s);
    if (km < nearestKm) {
      nearest = k;
      nearestKm = km;
    }
  }
  return { nearest, nearestKm };
}

/** TUNING POINT: from here on the map leaves nothing out and draws every line. */
export const CLOSE_ZOOM = 7;

/** TUNING POINTS for the small stations: they appear once the map is zoomed
 *  in to at least CLOSE_ZOOM and shows about 25 px to the next bigger station
 *  (1250 km fill that gap at zoom 0, halving with every level). */
const LAST_ZOOM = 11;
const GAP_KM_AT_ZOOM_0 = 1250;

/** The small stations with the zoom level each one appears at, the ones with the
 *  most trains first. */
export function withMinZoom(small: Station[], main: Station[]): Station[] {
  const reach = GAP_KM_AT_ZOOM_0 / 2 ** CLOSE_ZOOM;
  // Thousands of stations: only compare with the ones in the neighbouring cells.
  const cells = new Map<string, Station[]>();
  const cellKm = reach / KM_PER_DEG;
  const row = (s: Station) => Math.floor(s.lat / cellKm);
  const column = (s: Station) => Math.floor(s.lon / (2 * cellKm)); // degrees shrink towards the north
  const place = (s: Station) => {
    const key = `${row(s)},${column(s)}`;
    const cell = cells.get(key);
    if (cell) cell.push(s);
    else cells.set(key, [s]);
  };
  const around = (s: Station) => [-1, 0, 1].flatMap((dy) => [-1, 0, 1].flatMap((dx) =>
    cells.get(`${row(s) + dy},${column(s) + dx}`) ?? []));
  main.forEach(place);
  return [...small].sort((a, b) =>
    (b.n_trains ?? 0) - (a.n_trains ?? 0) || (a.id < b.id ? -1 : 1)).map((s) => {
    const { nearestKm } = nearestWithin(reach, s, around(s));
    place(s);
    const zoom = Math.ceil(Math.log2(GAP_KM_AT_ZOOM_0 / nearestKm));
    return { ...s, min_zoom: Math.min(zoom, LAST_ZOOM) };
  });
}

const routes = (s: Station) => s.n_routes ?? 0;

function byImportance(stations: Station[]): Station[] {
  return [...stations].sort((a, b) =>
    Number(b.is_capital ?? false) - Number(a.is_capital ?? false)
    || Number(a.only_bus ?? false) - Number(b.only_bus ?? false) // a bus stop never hides a train station
    || routes(b) - routes(a)
    || (b.n_dest ?? 0) - (a.n_dest ?? 0)
    || a.id.localeCompare(b.id));
}

/** TUNING POINT: from afar a station is shown once it has about 25 px to the
 *  next bigger one (1250 km fill that gap at zoom 0). */
const FARTHEST_ZOOM = 3;

/** The stations with the zoom level each one appears at, so the map starts with
 *  the big ones everywhere and fills up while zooming in. The hubs always
 *  show, hidden stations wait for CLOSE_ZOOM. Regional stations keep the level withMinZoom gave them. */
export function withOverviewZoom(
  stations: Station[], hidden: HiddenStations, hubs = new Set<string>(),
): Station[] {
  const zooms = new Map<string, number>();
  const placed = stations.filter((s) => hubs.has(s.id));
  const others = byImportance(stations.filter((s) => !s.local && !hubs.has(s.id)));
  // Hidden ones last, so they never push back a station that shows before them.
  for (const s of [...others.filter((x) => !hidden.has(x.id)), ...others.filter((x) => hidden.has(x.id))]) {
    const { nearest, nearestKm } =
      nearestWithin(GAP_KM_AT_ZOOM_0 / 2 ** FARTHEST_ZOOM, s, placed);
    placed.push(s);
    const zoom = nearest ? Math.min(Math.log2(GAP_KM_AT_ZOOM_0 / nearestKm), LAST_ZOOM) : 0;
    if (nearest) zooms.set(s.id, hidden.has(s.id) ? Math.max(zoom, CLOSE_ZOOM) : zoom);
  }
  const main = mainStations(stations);
  return stations.map((s) => {
    if (hubs.has(s.id)) return { ...s, hub: true, main: main.has(s.id) };
    return zooms.has(s.id) ? { ...s, min_zoom: zooms.get(s.id), main: main.has(s.id) } : s;
  });
}

const MAIN_STATION_ROUTES = 12;
const SAME_CITY_KM = 10;

/** The main stations: many routes, and only the biggest one of a city. Capitals have a
 *  star already, which also counts for the other stations around them. */
export function mainStations(stations: Station[]): Set<string> {
  const placed: Station[] = [];
  const main = new Set<string>();
  for (const s of byImportance(stations.filter((x) =>
    x.is_capital || (!x.only_bus && routes(x) >= MAIN_STATION_ROUTES)))) {
    if (nearestWithin(SAME_CITY_KM, s, placed).nearest) continue;
    placed.push(s);
    if (!s.is_capital) main.add(s.id);
  }
  return main;
}

export function hiddenStations(stations: Station[]): HiddenStations {
  const kept: Station[] = [];
  const hidden: HiddenStations = new Map();
  for (const s of byImportance(stations.filter((x) => !x.local))) {
    const spacing = Math.max(
      MIN_SPACING_KM, MAX_SPACING_KM * (1 - Math.sqrt(routes(s) / HUB_ROUTES)));
    const { nearest, nearestKm } = nearestWithin(spacing, s, kept);
    if (s.is_capital || !nearest) kept.push(s);
    else hidden.set(s.id, nearestKm <= MIN_SPACING_KM ? nearest.id : null);
  }
  return hidden;
}

/** The reach as the overview draws it: only shown destinations, every journey
 *  as one run through the shown stations. A change at a hidden station leaves no
 *  gap. Trip details, search and the selected line keep the real legs. */
export function overviewReach(
  reach: ReachFile, hidden: HiddenStations, stationsById: Map<string, Station>,
): ReachFile {
  if (hidden.size === 0) return reach;
  const standIn = (id: string) =>
    id === reach.origin || !hidden.has(id) ? id : hidden.get(id) ?? null;
  const shownStops = (j: Journey): string[] => j.legs
    .flatMap((leg) => leg.type === "transfer"
      ? [leg.from_id, leg.to_id] : [leg.from, ...(leg.via ?? []), leg.to])
    .map(standIn)
    .filter((id): id is string => id !== null && stationsById.has(id))
    .filter((id, i, stops) => id !== stops[i - 1]);
  return {
    ...reach,
    destinations: reach.destinations.filter((d) => !hidden.has(d.id)).map((d) => ({
      ...d,
      journeys: d.journeys.map((j) => {
        const stops = shownStops(j);
        const run: Leg = {
          train: "", dep: "", arr: "",
          from: stops[0], via: stops.slice(1, -1), to: stops[stops.length - 1],
        };
        return { ...j, legs: stops.length < 2 ? [] : [run] };
      }),
    })),
  };
}

/** A switch that is on by default and remembered. Storage can be blocked or
 *  full; the choice then just isn't remembered. */
export function useRememberedSwitch(storageKey: string, forced = false): [boolean, (show: boolean) => void] {
  const [show, setShow] = useState(() => {
    if (forced) return true; // a shared link needs it
    try {
      return localStorage.getItem(storageKey) !== "0";
    } catch {
      return true;
    }
  });
  const change = useCallback((next: boolean) => {
    setShow(next);
    try {
      localStorage.setItem(storageKey, next ? "1" : "0");
    } catch {
      // Not remembered, still applied.
    }
  }, [storageKey]);
  return [show, change];
}
