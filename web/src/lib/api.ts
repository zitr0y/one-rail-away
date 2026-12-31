import type { MainLine, BusFile, CityGroups, CoverageCollection, FeederFile, ReachFile, Station } from "./types";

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

function getReachCached(id: string, base = "/api/reach"): Promise<ReachFile> {
  const path = `${base}/${encodeURIComponent(id)}`;
  const cached = reachCache.get(path);
  if (cached) return cached;
  const promise = get<ReachFile>(path);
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
  getStations: () => get<{ stations: Station[] }>("/api/stations"),
  getReach: (id: string) => getReachCached(id),
  getBusStations,
  getBusReach: (id: string) => getReachCached(id, "/api/bus/reach"),
  searchStations: (q: string) =>
    get<{ stations: Station[] }>(`/api/stations/search?q=${encodeURIComponent(q)}`),
  getCoverage: () => get<CoverageCollection>("/api/coverage"),
  getCities: () => get<CityGroups>("/api/cities"),
  getNetwork: () => get<{ links: MainLine[] }>("/api/network"),
  getFeeders: () => get<FeederFile>("/api/feeders"),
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
