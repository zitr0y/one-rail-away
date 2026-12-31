// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type MapView from "./components/Map";
import type { ReachFile, Station } from "./lib/types";

let map: ComponentProps<typeof MapView>; // latest props handed to the (mocked) map
vi.mock("./components/Map", () => ({
  default: (props: typeof map) => { map = props; return null; },
}));
const api = vi.hoisted(() => ({
  getStations: vi.fn(), getCities: vi.fn(), getReach: vi.fn(), getConfig: vi.fn(), searchStations: vi.fn(), getFeeders: vi.fn(),
}));
vi.mock("./lib/api", async (original) => ({ ...(await original<object>()), api }));

import App from "./App";

const station = (id: string, name: string, has_reach = true): Station =>
  ({ id, name, lat: 50, lon: 8, country: "XX", has_reach });
const stations = [
  station("ber", "Berlin"), station("par", "Paris"), station("lon", "London", false),
];
const reachFrom = (origin: string): ReachFile => ({
  origin, computed_at: "", sample_date: "",
  destinations: stations.filter((s) => s.id !== origin).map((s) => ({
    id: s.id, direct_per_day: 1, journeys: [{ trains: 1, duration_min: 300, legs: [
      { train: "T", dep: "", arr: "", from: origin, to: s.id, via: [] },
    ] }],
  })),
});

const flush = () => act(async () => {});
const click = async (id: string, type: "origin" | "dest" = "origin") => {
  act(() => map.onStationClick({ type, id }));
  await flush();
};

beforeEach(async () => {
  window.history.replaceState(null, "", "/");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("matchMedia", () => ({
    matches: false, addEventListener: () => {}, removeEventListener: () => {},
  }));
  api.getStations.mockReset().mockResolvedValue({ stations });
  api.getCities.mockResolvedValue({});
  api.getConfig.mockResolvedValue({ affiliate_links: false });
  api.getReach.mockReset().mockImplementation(async (id: string) => reachFrom(id));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the map usable and offers a retry when a reach fetch fails", async () => {
  api.getReach.mockRejectedValueOnce(new Error("500"));
  render(<App />);
  await flush();
  await click("ber");
  expect(map.reach).toBeNull();
  expect(map.armed).toBe("from");
  expect(screen.getByRole("status").textContent).toContain("Couldn’t load the routes from Berlin");

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await flush();
  expect(map.reach?.origin).toBe("ber");
  expect(map.armed).toBe("to");
  expect(screen.getByRole("status").textContent).toBe("");
});

it("explains an uncovered station instead of fetching its reach", async () => {
  render(<App />);
  await flush();
  await click("lon");
  expect(api.getReach).not.toHaveBeenCalled();
  expect(map.armed).toBe("from");
  expect(screen.getByRole("status").textContent).toContain("No timetable for trains from London yet");
});

it("drops an in-flight reach when the selection is cleared", async () => {
  let resolve!: (r: ReachFile) => void;
  api.getReach.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  render(<App />);
  await flush();
  await click("ber");
  expect(screen.getByRole("status").textContent).toBe("Loading routes…");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByRole("status").textContent).toBe("");
  resolve(reachFrom("ber"));
  await flush();
  expect(map.reach).toBeNull();
});

it("cannot swap to an uncovered destination, and clearing From then clears everything", async () => {
  render(<App />);
  await flush();
  await click("ber");
  await click("lon", "dest");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Swap From and To" }).disabled).toBe(true);
  fireEvent.click(screen.getAllByRole("button", { name: /^Clear/ })[0]);
  await flush();
  expect(map.reach).toBeNull();
  expect(api.getReach).toHaveBeenCalledTimes(1);
});

it("keeps the journey when a swap fails, and swaps when it works", async () => {
  render(<App />);
  await flush();
  await click("ber");
  await click("par", "dest");
  api.getReach.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(screen.getByRole("button", { name: "Swap From and To" }));
  await flush();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["ber", "par"]);
  fireEvent.click(screen.getByRole("button", { name: "Swap From and To" }));
  await flush();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["par", "ber"]);
});

it("offers a retry when the stations fail to load", async () => {
  api.getStations.mockRejectedValueOnce(new Error("503"));
  render(<App />);
  await flush();
  expect(screen.getByRole("status").textContent).toContain("Couldn’t load the stations");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await flush();
  expect(map.stations).toHaveLength(3);
  expect(screen.getByRole("status").textContent).toBe("");
});

const goBack = async () => {
  const arrived = new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
  window.history.back();
  await arrived;
  await flush();
};

it("restores a shared link", async () => {
  window.history.replaceState(null, "", "/?from=berlin&to=Paris&trains=3&hours=6");
  render(<App />);
  await flush();
  expect([map.reach?.origin, map.selectedDest, map.maxTrains, map.maxMinutes]).toEqual(["ber", "par", 3, 360]);
  expect(window.location.search).toBe("?from=Berlin&to=Paris&trains=3&hours=6");
});

it("restores a whole-city link", async () => {
  api.getCities.mockResolvedValue({ Berlin: ["ber", "par"] });
  window.history.replaceState(null, "", "/?from=Berlin+(All+stations)&trains=1");
  render(<App />);
  await flush();
  expect(api.getReach).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Berlin" })).toBeTruthy();
});

it("falls back to the start page for an unknown station", async () => {
  window.history.replaceState(null, "", "/?from=Atlantis&trains=1");
  render(<App />);
  await flush();
  expect(map.reach).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("No station called “Atlantis” here");
  expect(window.location.search).toBe("");
});

it("keeps the origin when only the destination is unknown", async () => {
  window.history.replaceState(null, "", "/?from=Berlin&to=Atlantis&trains=1");
  render(<App />);
  await flush();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["ber", null]);
  expect(screen.getByRole("status").textContent).toContain("Atlantis");
  expect(window.location.search).toBe("?from=Berlin&trains=1");
});

it("writes picks to the address bar and walks them with Back", async () => {
  render(<App />);
  await flush();
  await click("ber");
  await click("par", "dest");
  expect(window.location.search).toBe("?from=Berlin&to=Paris&trains=1");
  await goBack();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["ber", null]);
  await goBack();
  expect(map.reach).toBeNull();
  expect(window.location.search).toBe("");
});

it("opens a shared link to a small station with the switch still off", async () => {
  api.getFeeders.mockResolvedValue({ hubs: ["par"], lines: ["RE 5"], stations: [
    { id: "s", name: "Dorf", lat: 50, lon: 9, bookable: false, out: [[0, 20, 18, 0]], in: [[0, 20, 18, 0]] },
  ] });
  const link = "?from=Berlin&to=Dorf&trains=2&small=1";
  window.history.replaceState(null, "", `/${link}`);
  render(<App />);
  await flush();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["ber", "s"]);
  expect(window.location.search).toBe(link);
  expect(document.body.textContent).toContain("about 20 min by regional train RE 5, roughly hourly");
  expect(document.querySelector("a.book")!.getAttribute("href")).toContain("from=ber&to=par");

  fireEvent.click(screen.getByRole("switch", { name: "Small stations" }));
  await flush();
  expect([map.reach?.origin, map.selectedDest, map.stations.length]).toEqual(["ber", null, 3]);
  expect(window.location.search).toBe("?from=Berlin&trains=2");
});

it("keeps working without the regional stations", async () => {
  api.getFeeders.mockReset().mockRejectedValue(new Error("404"));
  render(<App />);
  await flush();
  expect(api.getFeeders).not.toHaveBeenCalled(); // only with the switch on
  fireEvent.click(screen.getByRole("switch", { name: "Small stations" }));
  await flush();
  expect(screen.getByRole("status").textContent).toContain("aren’t available");
  await click("ber");
  expect(map.reach?.origin).toBe("ber");
});
