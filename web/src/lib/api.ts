import { unpackReach, type CompactReach } from "./journeys";
import type {
  HubLink, BusFile, CityGroups, CoverageCollection, JourneyDetails, ReachFile, Station, TrainKinds,
} from "./types";

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

// Reach files are ~weekly data, so a session-lifetime cache (no TTL) is enough
// to avoid re-downloading + re-parsing the same JSON on a re-click of the same
// origin, an A<->B swap-and-back, or re-picking a city (AX). Failed fetches
// are evicted immediately so a retry actually retries instead of replaying
// the same rejection forever.
const reachCache = new Map<string, Promise<ReachFile>>();

interface StationList { version: string; stations: Station[] }
let stationList: Promise<StationList> | null = null;
let smallList: Promise<StationList | null> | null = null;

function getStations(): Promise<StationList> {
  stationList = get<StationList>("/api/stations");
  stationList.catch(() => { stationList = null; });
  return stationList;
}

/** The stations with only local trains. Null when the server has none. */
function getSmallStations(): Promise<StationList | null> {
  smallList ??= fetch("/api/stations/small").then((res) => {
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`/api/stations/small: ${res.status}`);
    return res.json() as Promise<StationList>;
  });
  smallList.catch(() => { smallList = null; });
  return smallList;
}

const RELOADED_FOR = "ose-reloaded-for";

async function getTrains(id: string, kinds: TrainKinds): Promise<ReachFile> {
  const [answer, list, small] = await Promise.all([
    get<CompactReach>(`/api/journeys/${encodeURIComponent(id)}?kinds=${kinds}`),
    stationList ?? getStations(), getSmallStations()]);
  if (answer.version !== list.version || (small && small.version !== list.version)) {
    // A new timetable went live while this page was open: its stations are numbered anew.
    if (sessionStorage.getItem(RELOADED_FOR) !== answer.version) {
      sessionStorage.setItem(RELOADED_FOR, answer.version);
      window.location.reload();
    }
    throw new Error("the timetable was just updated");
  }
  return unpackReach(answer, [...list.stations, ...(small?.stations ?? [])].map((s) => s.id));
}

function getReachCached(path: string, load: () => Promise<ReachFile>): Promise<ReachFile> {
  const cached = reachCache.get(path);
  if (cached) return cached;
  const promise = load();
  promise.catch(() => reachCache.delete(path));
  reachCache.set(path, promise);
  return promise;
}

/** Null when the server has no bus data (404). */
async function getBusStations(): Promise<BusFile | null> {
  const res = await fetch("/api/bus/stations");
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`/api/bus/stations: ${res.status}`);
  return res.json() as Promise<BusFile>;
}

/** Test-only escape hatch — the cache has no public clear otherwise. */
export function __clearReachCacheForTests(): void {
  reachCache.clear();
  stationList = smallList = null;
}

export interface SiteConfig { affiliate_links: boolean; booking_partner?: string }

// Fetched once per session; any failure means "no affiliate label", never an error.
let configPromise: Promise<SiteConfig> | null = null;

function getConfigCached(): Promise<SiteConfig> {
  configPromise ??= get<SiteConfig>("/api/config").catch(() => ({ affiliate_links: false }));
  return configPromise;
}

/** Test-only escape hatch for the config cache. */
export function __clearConfigCacheForTests(): void {
  configPromise = null;
}

export const api = {
  getStations,
  getSmallStations,
  getReach: (id: string, kinds: TrainKinds) =>
    getReachCached(`trains/${kinds}/${id}`, () => getTrains(id, kinds)),
  getDetails: (from: string, to: string, kinds: TrainKinds) => get<JourneyDetails>(
    `/api/journeys/${encodeURIComponent(from)}/${encodeURIComponent(to)}?kinds=${kinds}`),
  getBusStations,
  getBusReach: (id: string) => getReachCached(
    `bus/${id}`, () => get<ReachFile>(`/api/bus/reach/${encodeURIComponent(id)}`)),
  searchStations: (q: string) =>
    get<{ stations: Station[] }>(`/api/stations/search?q=${encodeURIComponent(q)}`),
  getCoverage: () => get<CoverageCollection>("/api/coverage"),
  getCities: () => get<CityGroups>("/api/cities"),
  getNetwork: () => get<{ links: HubLink[] }>("/api/network"),
  getMeta: () => get<{ computed_at: string }>("/api/meta"),
  getConfig: getConfigCached,
};

/**
 * Race guard for async selection handlers (AX). Wraps a promise so that only
 * the most-recently-created wrapped promise (per returned `guard` instance)
 * resolves to its value; every earlier one resolves to `undefined` once
 * superseded, regardless of resolve or reject order. `guard.cancel()` supersedes
 * the pending one without starting another. Create one `guard` per logical
 * selection (e.g. once per App component) and route every call site that can
 * race — including multi-fetch fan-outs — through it.
 */
export function latestOnly<T>() {
  let generation = 0;
  const guard = (promise: Promise<T>): Promise<T | undefined> => {
    const mine = ++generation;
    return promise.then(
      (value) => (mine === generation ? value : undefined),
      (error) => {
        if (mine === generation) throw error;
        return undefined;
      },
    );
  };
  guard.cancel = () => { generation++; };
  return guard;
}
