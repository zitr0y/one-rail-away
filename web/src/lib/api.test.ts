// Backlog AX: session-lifetime reach cache + race guard for reach selections.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __clearReachCacheForTests, api, latestOnly } from "./api";

const small = [{ id: "dorf" }]; // numbered on from the last main station
const stations = ["berlin", "paris", "koeln"].map((id) => ({ id }));
const answer = (origin: number, version = "v1") =>
  ({ version, origin, walks: [], legs: [["ICE 1", "07:05", "14:50", 0, 2, 1]], to: [[1, 1, 0, [465, 0]]] });

/** Serves the station list, and `journeys(path)` for everything else. */
function mockServer(journeys: (path: string) => unknown) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/api/stations/small") return { ok: true, json: async () => ({ version: "v1", stations: small }) };
    if (path !== "/api/stations") asked.push(path);
    const data = path === "/api/stations" ? { version: "v1", stations } : journeys(path);
    return data === null
      ? { ok: false, status: 500, text: async () => "boom" } : { ok: true, json: async () => data };
  }));
  return asked;
}

describe("api.getReach", () => {
  beforeEach(() => __clearReachCacheForTests());
  afterEach(() => vi.unstubAllGlobals());

  it("unpacks the answer and asks only once per start", async () => {
    const asked = mockServer(() => answer(0));
    const first = api.getReach("berlin", "all");
    expect(api.getReach("berlin", "all")).toBe(first);
    expect((await first).destinations[0].journeys[0].legs).toEqual(
      [{ train: "ICE 1", dep: "07:05", arr: "14:50", from: "berlin", to: "paris", via: ["koeln"] }]);
    await api.getReach("berlin", "all");
    await api.getReach("paris", "all");
    expect(asked).toEqual(["/api/journeys/berlin?kinds=all", "/api/journeys/paris?kinds=all"]);
  });

  it("knows the small stations, and searches once per choice of trains", async () => {
    const asked = mockServer(() => ({ ...answer(0), to: [[3, 1, 0, [465, 0]]] }));
    expect((await api.getReach("berlin", "regional")).destinations[0].id).toBe("dorf");
    await api.getReach("berlin", "all");
    expect(asked).toEqual(["/api/journeys/berlin?kinds=regional", "/api/journeys/berlin?kinds=all"]);
  });

  it("asks again after a failure", async () => {
    let broken = true;
    const asked = mockServer(() => (broken ? null : answer(0)));
    await expect(api.getReach("berlin", "all")).rejects.toThrow();
    broken = false;
    expect((await api.getReach("berlin", "all")).origin).toBe("berlin");
    expect(asked).toHaveLength(2);
  });

  it("reloads the page once when a new timetable went live", async () => {
    const reload = vi.fn();
    const stored = new Map<string, string>();
    vi.stubGlobal("window", { location: { reload } });
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v),
    });
    mockServer(() => answer(0, "v2"));
    await expect(api.getReach("berlin", "all")).rejects.toThrow();
    await expect(api.getReach("berlin", "all")).rejects.toThrow();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("latestOnly", () => {
  it("resolves a single call with its value", async () => {
    const guard = latestOnly<string>();
    await expect(guard(Promise.resolve("a"))).resolves.toBe("a");
  });

  it("applies only the latest-requested call's result, regardless of resolve order", async () => {
    const guard = latestOnly<string>();

    let resolveA!: (v: string) => void;
    let resolveB!: (v: string) => void;
    const a = new Promise<string>((resolve) => { resolveA = resolve; });
    const b = new Promise<string>((resolve) => { resolveB = resolve; });

    // Two "quick selections" in a row: A requested first, then B supersedes it.
    const guardedA = guard(a);
    const guardedB = guard(b);

    // B (the newer request) resolves first...
    resolveB("b-result");
    // ...then A (the older, superseded request) resolves after it.
    resolveA("a-result");

    expect(await guardedB).toBe("b-result");
    expect(await guardedA).toBeUndefined(); // superseded — must not win
  });

  it("ignores the pending call after cancel()", async () => {
    const guard = latestOnly<string>();
    const pending = guard(Promise.resolve("a-result"));
    guard.cancel();
    expect(await pending).toBeUndefined();
  });

  it("swallows the rejection of a superseded call, but not of the latest", async () => {
    const guard = latestOnly<string>();
    const older = guard(Promise.reject(new Error("old")));
    const latest = guard(Promise.reject(new Error("new")));
    await expect(older).resolves.toBeUndefined();
    await expect(latest).rejects.toThrow("new");
  });

  it("also guards a later call when the earlier one resolves first", async () => {
    const guard = latestOnly<string>();

    const guardedA = guard(Promise.resolve("a-result"));
    await guardedA; // let A resolve and "apply" before B is even requested
    const guardedB = guard(Promise.resolve("b-result"));

    expect(await guardedA).toBe("a-result");
    expect(await guardedB).toBe("b-result");
  });
});
