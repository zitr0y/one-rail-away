// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hiddenStations, overviewReach, useRememberedSwitch, withMinZoom, withOverviewZoom } from "./smallStations";
import type { ReachFile, Station } from "./types";

/** Stations on one parallel; 0.1 degrees of longitude is about 7 km. */
const station = (id: string, lon: number, n_routes: number, is_capital = false): Station =>
  ({ id, name: id, lat: 50, lon, country: "DE", has_reach: true, n_routes, is_capital });

describe("hiddenStations", () => {
  it("hides a small station next to a bigger one, not one standing alone", () => {
    const hidden = hiddenStations([station("hub", 8, 50), station("near", 8.3, 1), station("alone", 12, 1)]);
    expect([...hidden]).toEqual([["near", null]]);
  });

  it("lets hubs stand closer together than small stations", () => {
    const hidden = hiddenStations([station("hub", 8, 50), station("hub2", 8.3, 40), station("small", 7.7, 1)]);
    expect([...hidden.keys()]).toEqual(["small"]);
  });

  it("names the shown station that stands in within a city, and keeps capitals", () => {
    const stations = [station("main", 8, 50), station("east", 8.05, 20), station("cap", 8.02, 1, true)];
    expect([...hiddenStations(stations)]).toEqual([["main", "cap"], ["east", "cap"]]);
  });
});

describe("overviewReach", () => {
  const stations = ["A", "s", "B", "C", "D"].map((id, i) => station(id, 8 + i, 1));
  const byId = new Map(stations.map((s) => [s.id, s]));
  const leg = (...stops: string[]) => ({
    train: "", dep: "", arr: "", from: stops[0], via: stops.slice(1, -1), to: stops.at(-1)!,
  });
  const reach = (...journeys: ReturnType<typeof leg>[][]): ReachFile => ({
    origin: "A", computed_at: "", sample_date: "",
    destinations: journeys.map((legs) => ({
      id: legs.at(-1)!.to, direct_per_day: 1, journeys: [{ trains: legs.length, duration_min: 60, legs }],
    })),
  });
  const stopsOf = (r: ReachFile) => r.destinations.map((d) =>
    d.journeys[0].legs.flatMap((l) => l.type === "transfer" ? [] : [l.from, ...(l.via ?? []), l.to]));

  it("runs past hidden stations, without a gap at a hidden change", () => {
    const full = reach([leg("A", "s")], [leg("A", "s"), leg("s", "B")]);
    expect(stopsOf(overviewReach(full, new Map([["s", null]]), byId))).toEqual([["A", "B"]]);
  });

  it("draws a fast train along the stations slower trains serve", () => {
    const full = reach([leg("A", "B", "C", "D")], [leg("A", "D"), leg("D", "B")]);
    expect(stopsOf(overviewReach(full, new Map([["s", null]]), byId)))
      .toEqual([["A", "B", "C", "D"], ["A", "B", "C", "D", "C", "B"]]);
  });

  it("keeps the direct line when the slower route is a real detour", () => {
    const off = { ...station("B", 9, 1), lat: 51 };
    const full = reach([leg("A", "B", "C")], [leg("A", "C")]);
    expect(stopsOf(overviewReach(full, new Map([["s", null]]), new Map([...byId, ["B", off]]))))
      .toEqual([["A", "B", "C"], ["A", "C"]]);
  });
});

describe("useRememberedSwitch", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is on by default and remembers the choice", () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
    const first = renderHook(() => useRememberedSwitch("key"));
    expect(first.result.current[0]).toBe(true);
    act(() => first.result.current[1](false));
    expect(renderHook(() => useRememberedSwitch("key")).result.current[0]).toBe(false);
  });

  it("still switches when storage is blocked", () => {
    const blocked = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
    const { result } = renderHook(() => useRememberedSwitch("key"));
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
  });
});

it("shows a regional station later the closer it is to a bigger one", () => {
  const small = [station("close", 8.03, 0), station("alone", 12, 0)]; // 2 km and 280 km away
  const zooms = withMinZoom(small, [station("hub", 8, 50)]).map((s) => [s.id, s.min_zoom]);
  expect(zooms).toEqual([["alone", 7], ["close", 10]]);
});

it("shows hubs and lone stations from afar, others once there is room", () => {
  const stations = [station("near", 8.6, 5), station("hub", 8, 50), station("alone", 14, 1)];
  const zoom = new Map(withOverviewZoom(stations, new Map()).map((s) => [s.id, s.min_zoom ?? 0]));
  expect(zoom.get("hub")).toBe(0);
  expect(zoom.get("alone")).toBeLessThan(4.5);
  expect(zoom.get("near")).toBeGreaterThan(4.5);
  const late = withOverviewZoom(stations, new Map([["near", null]]));
  expect(late[0].min_zoom).toBe(7); // hidden from afar
  const [near] = withOverviewZoom(stations, new Map(), new Set(["near"]));
  expect(near).toMatchObject({ hub: true });
  expect(near.min_zoom).toBeUndefined();
});
