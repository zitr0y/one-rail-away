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
  getBusStations: vi.fn(), getBusReach: vi.fn(), getDetails: vi.fn(),
}));
vi.mock("./lib/api", async (original) => ({ ...(await original<object>()), api }));

import App from "./App";

const station = (id: string, name: string, has_reach = true): Station =>
  ({ id, name, lat: 50, lon: 8, country: "XX", has_reach });
const stations = [
  station("ber", "Berlin"), station("par", "Paris"), station("lon", "London", false),
];
const reachFrom = (origin: string): ReachFile => ({
  origin, 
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
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => key === "ose-flixbus" ? "0" : null, setItem: () => {},
  });
  api.getStations.mockReset().mockResolvedValue({ stations });
  api.getFeeders.mockReset().mockResolvedValue({ hubs: [], lines: [], stations: [] });
  api.getCities.mockResolvedValue({});
  api.getConfig.mockResolvedValue({ affiliate_links: false });
  api.getDetails.mockReturnValue(new Promise(() => {}));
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

it("opens a shared link to a small station", async () => {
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
});

it("keeps working without the regional stations", async () => {
  api.getFeeders.mockRejectedValue(new Error("404"));
  render(<App />);
  await flush();
  await click("ber");
  expect(map.reach?.origin).toBe("ber");
});

const busReach = (...ids: string[]): ReachFile => ({
  origin: "bus:zob", 
  destinations: ids.map((id) => ({
    id, direct_per_day: 1, journeys: [{ trains: 1, duration_min: 400, legs: [
      { train: "FlixBus 1", dep: "", arr: "", from: "bus:zob", to: id, via: [], mode: "bus" },
    ] }],
  })),
});
const useBuses = () => {
  api.getBusStations.mockReset().mockResolvedValue({
    stations: [station("bus:zob", "Berlin ZOB"), station("bus:x", "Dorf (Markt)")],
    shared_ids: ["par"], walks: [{ bus_id: "bus:zob", train_id: "ber", minutes: 5 }],
  });
  api.getBusReach.mockReset().mockResolvedValue(busReach("par", "bus:x"));
};
const rememberFlixBus = () => vi.stubGlobal("localStorage", {
  getItem: (key: string) => key === "ose-flixbus" ? "1" : null, setItem: () => {},
});

it("shows the buses on a first visit", async () => {
  useBuses();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  render(<App />);
  await flush();
  expect(map.stations).toHaveLength(5);
});

const flixBus = () => screen.getByRole("switch", { name: "FlixBus" });

it("loads buses only with the switch on, and keeps the train trip first", async () => {
  useBuses();
  render(<App />);
  await flush();
  await click("ber");
  await click("par", "dest");
  expect(api.getBusStations).not.toHaveBeenCalled();
  const before = map.reach;

  fireEvent.click(flixBus());
  await flush();
  expect(map.stations).toHaveLength(5);
  expect(map.reach?.destinations.map((d) => d.id)).toEqual(["par", "lon", "bus:x"]);
  expect(document.querySelector("a.book")!.textContent).toContain("Trainline");
  fireEvent.click(screen.getByRole("button", { name: "Bus 6 h 45 min" }));
  expect(map.byBus).toBe(true);
  expect(document.querySelector(".legs")!.textContent).toContain("5 min walk to Berlin ZOB");
  expect(document.querySelector("a.book")!.getAttribute("href")).toBe("https://www.flixbus.com/");
  expect(window.location.search).toBe("?from=Berlin&to=Paris&trains=1&bus=1");

  fireEvent.click(flixBus());
  await flush();
  expect(map.reach).toEqual(before);
  expect(map.stations).toHaveLength(3);
  expect(window.location.search).toBe("?from=Berlin&to=Paris&trains=1");
});

it("opens a shared bus trip with the switch still off", async () => {
  useBuses();
  const link = "?from=Berlin&to=Dorf+%28Markt%29+%28FlixBus%29&trains=1&bus=1";
  window.history.replaceState(null, "", `/${link}`);
  render(<App />);
  await flush();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["ber", "bus:x"]);
  expect(window.location.search).toBe(link);
});

it("waits for the train stations when the bus stops arrive first", async () => {
  useBuses();
  let deliver = (_: { stations: Station[] }) => {};
  api.getStations.mockReturnValue(new Promise((resolve) => { deliver = resolve; }));
  window.history.replaceState(null, "", "/?from=Berlin&to=Paris&trains=1&bus=1");
  render(<App />);
  await flush();
  expect(window.location.search).toContain("from=Berlin"); // not given up yet
  await act(async () => deliver({ stations }));
  await flush();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["ber", "par"]);
});

it("starts from a bus stop, and walks back to a train trip", async () => {
  useBuses();
  window.history.replaceState(null, "", "/?from=Paris&trains=1");
  render(<App />);
  await flush();
  fireEvent.click(flixBus());
  await flush();
  act(() => map.onStationClick({ type: "origin", id: "bus:zob" }));
  await flush();
  expect(map.reach?.origin).toBe("par"); // the map click fills To; that stop is not reachable
  fireEvent.click(screen.getByRole("button", { name: "Clear From" }));
  await flush();
  await click("bus:zob");
  expect(map.reach?.destinations.map((d) => d.id)).toContain("bus:x");
  expect(api.getReach).not.toHaveBeenCalledWith("bus:zob");
  expect(window.location.search).toBe("?from=Berlin+ZOB+%28FlixBus%29&trains=1&bus=1");
  fireEvent.click(flixBus());
  await flush();
  expect(map.reach).toBeNull();
});

it("hides the FlixBus switch when the server has no bus data", async () => {
  api.getBusStations.mockReset().mockResolvedValue(null);
  render(<App />);
  await flush();
  fireEvent.click(flixBus());
  await flush();
  expect(screen.queryByRole("switch", { name: "FlixBus" })).toBeNull();
  await click("ber");
  expect(map.reach?.origin).toBe("ber");
});

it("still shows the trains when the bus routes fail to load", async () => {
  useBuses();
  api.getBusReach.mockRejectedValue(new Error("500"));
  render(<App />);
  await flush();
  fireEvent.click(flixBus());
  await flush();
  await click("ber");
  expect(map.reach?.destinations.map((d) => d.id)).toEqual(["par", "lon"]);
  expect(screen.getByRole("status").textContent).toContain("Couldn’t load the FlixBus routes");
});

const setSlider = (hours: number) =>
  fireEvent.change(screen.getByRole("slider"), { target: { value: String(hours * 60) } });

it("tells a bus stop from the train station with the same name in links", async () => {
  useBuses();
  api.getBusStations.mockResolvedValue({
    stations: [{ ...station("bus:zob", "Berlin"), n_dest: 400 }, station("bus:x", "Paris")], shared_ids: [], walks: [],
  });
  rememberFlixBus();
  window.history.replaceState(null, "", "/?from=Berlin&to=Paris&trains=1");
  render(<App />);
  await flush();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["ber", "par"]);
  expect(window.location.search).toBe("?from=Berlin&to=Paris&trains=1");
  cleanup();

  const link = "?from=Berlin+%28FlixBus%29&to=Paris+%28FlixBus%29&trains=1&bus=1";
  window.history.replaceState(null, "", `/${link}`);
  render(<App />);
  await flush();
  expect([map.reach?.origin, map.selectedDest]).toEqual(["bus:zob", "bus:x"]);
  expect(window.location.search).toBe(link);
});

it("raises the stop filter for a train picked in the search, but not for a bus clicked on the map", async () => {
  useBuses();
  const reach = reachFrom("ber");
  reach.destinations[0].journeys[0].trains = 2;
  api.getReach.mockResolvedValue(reach);
  render(<App />);
  await flush();
  fireEvent.click(flixBus());
  await flush();
  await click("ber");
  await click("par", "dest");
  expect([map.selectedDest, map.maxTrains]).toEqual(["par", 1]);

  fireEvent.click(screen.getByRole("button", { name: "Clear To" }));
  const to = screen.getByRole("combobox", { name: "To" });
  fireEvent.focus(to);
  fireEvent.change(to, { target: { value: "Paris" } });
  fireEvent.click(await screen.findByRole("option", { name: /Paris/ }));
  await flush();
  expect([map.selectedDest, map.maxTrains]).toEqual(["par", 2]);
});

it("keeps a bus trip's link a bus link when the filters hide the trip", async () => {
  useBuses();
  window.history.replaceState(null, "", "/?from=Berlin&to=Dorf+%28Markt%29+%28FlixBus%29&trains=1&bus=1");
  render(<App />);
  await flush();
  setSlider(4);
  await flush();
  expect(window.location.search).toBe("?from=Berlin&to=Dorf+%28Markt%29+%28FlixBus%29&trains=1&hours=4&bus=1");
});

it("keeps a start picked while the bus stops were still loading", async () => {
  useBuses();
  const file = await api.getBusStations();
  let deliver = (_: unknown) => {};
  api.getBusStations.mockReturnValue(new Promise((resolve) => { deliver = resolve; }));
  rememberFlixBus();
  render(<App />);
  await flush();
  await click("ber");
  let arrive = (_: ReachFile) => {};
  api.getReach.mockImplementation((id: string) => id === "par"
    ? new Promise((resolve) => { arrive = resolve; }) : Promise.resolve(reachFrom(id)));
  fireEvent.click(screen.getByRole("button", { name: "Berlin" })); // the next map click fills From
  await click("par");
  await act(async () => deliver(file));
  await act(async () => arrive(reachFrom("par")));
  await flush();
  expect(map.reach?.origin).toBe("par");
});

const startTrip = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Plan a trip with several stops" }));
  await flush();
};
const bookLinks = () => screen.getAllByRole("link", { name: /^Book / }).map((a) =>
  new URL(a.getAttribute("href")!, "http://x").searchParams.toString());

it("plans a trip of several journeys, and opens it again from its link", async () => {
  vi.useFakeTimers({ now: new Date("2027-01-01T12:00:00"), toFake: ["Date"] });
  api.getCities.mockResolvedValue({ Paris: ["par", "par2"] });
  api.getStations.mockResolvedValue({ stations: [...stations, station("par2", "Paris Nord"), station("lil", "Lille")] });
  const to = (origin: string, id: string, minutes: number) => ({ ...reachFrom("x"), origin, destinations: [
    { id, direct_per_day: 1, journeys: [{ trains: 1, duration_min: minutes, legs: [
      { train: "T", dep: "", arr: "", from: origin, to: id, via: [] }] }] }] });
  api.getReach.mockImplementation(async (id: string) => ({
    ber: to("ber", "par", 465), par: to("par", "ber", 465), par2: to("par2", "lil", 62), lil: to("lil", "par2", 62),
  })[id]);
  render(<App />);
  await flush();
  await click("ber");
  await click("par", "dest");
  await startTrip(); // the journey on screen becomes the first one
  expect(screen.queryByText("Search on Trainline")).toBeNull();
  expect(map.legs.map((leg) => leg.destination.id)).toEqual(["par"]);
  expect(map.selectedDest).toBeNull();
  await click("lil", "dest"); // arrived at one Paris station, leaves from the other
  fireEvent.change(screen.getByRole("combobox", { name: "Nights in Paris" }), { target: { value: "2" } });
  await flush();
  expect(screen.getByRole("region", { name: "My trip" }).textContent).toContain("8 h 47 min of travel in total");
  const links = ["from=ber&to=par&date=2027-01-02", "from=par2&to=lil&date=2027-01-04"];
  expect(bookLinks()).toEqual(links);
  const shared = window.location.search;
  expect(shared).not.toContain("&to=");
  expect(shared).toBe(
    "?leg=Berlin_Paris_1_2&leg=Paris+%28All+stations%29_Lille_1_1&start=2027-01-02&from=Lille&trains=1");
  cleanup();

  window.history.replaceState(null, "", `/${shared}`);
  render(<App />);
  await flush();
  expect(window.location.search).toBe(shared);
  expect(bookLinks()).toEqual(links);

  await goBack();
  expect(map.legs).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Remove Berlin to Paris" }));
  await flush();
  expect([map.reach?.origin, map.selectedDest, map.legs.length]).toEqual(["ber", null, 0]);
  vi.useRealTimers();
});

it("keeps the trip when the map is tapped beside a station, and closes it on request", async () => {
  render(<App />);
  await flush();
  await startTrip();
  await click("ber");
  await click("par", "dest");
  act(() => map.onEmptyClick());
  expect(map.legs).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Close trip" }));
  await flush();
  expect([map.legs.length, map.reach]).toEqual([0, null]);
  expect(window.location.search).toBe("");
});

it("leaves out the part of a shared trip that no longer exists", async () => {
  window.history.replaceState(null, "", "/?leg=Berlin_Paris_1_1&leg=Paris_Atlantis_1_1&start=2099-01-01&from=Paris&trains=1");
  render(<App />);
  await flush();
  expect(map.legs).toHaveLength(1);
  expect(screen.getByRole("status").textContent).toContain("left out");
});

it("hides long-distance or regional trains", async () => {
  const reach = reachFrom("ber");
  const [leg] = reach.destinations[0].journeys[0].legs;
  Object.assign(leg, { train: "RE 1" });
  api.getReach.mockResolvedValue(reach);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  api.getBusStations.mockReset().mockResolvedValue(null);
  render(<App />);
  await flush();
  await click("ber");
  const ids = () => map.reach?.destinations.map((d) => d.id);
  expect(ids()).toEqual(["par", "lon"]);
  fireEvent.click(screen.getByRole("switch", { name: "Long-distance" }));
  expect(ids()).toEqual(["par"]);
  fireEvent.click(screen.getByRole("switch", { name: "Long-distance" }));
  fireEvent.click(screen.getByRole("switch", { name: "Regional" }));
  expect(ids()).toEqual(["lon"]);
});

it("removes any journey of a trip, and connects the stops around it", async () => {
  const all = [...stations.slice(0, 2), ...["rom", "nap"].map((id) => station(id, id))];
  api.getStations.mockResolvedValue({ stations: all });
  api.getReach.mockImplementation(async (origin: string) => ({ ...reachFrom("x"), origin,
    destinations: all.filter((s) => s.id !== origin && !(origin === "par" && s.id === "nap")).map((s) => ({
      id: s.id, direct_per_day: 1, journeys: [{ trains: 1, duration_min: 300, legs: [
        { train: "T", dep: "", arr: "", from: origin, to: s.id, via: [] }] }] })) }));
  render(<App />);
  await flush();
  await startTrip();
  for (const id of ["ber", "par", "rom", "ber"]) await click(id, id === "ber" && !map.reach ? "origin" : "dest");
  const stops = () => map.legs.map((leg) => `${leg.start.id}-${leg.destination.id}`);
  const remove = async (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: `Remove ${name}` }));
    await flush();
  };
  expect(stops()).toEqual(["ber-par", "par-rom", "rom-ber"]);
  await remove("Paris to rom");
  expect(stops()).toEqual(["ber-par", "par-ber"]);
  await click("rom", "dest");
  await click("nap", "dest");
  await remove("Berlin to rom");
  expect(stops()).toEqual(["ber-par", "par-ber", "ber-nap"]);
  await remove("Paris to Berlin"); // no train from Paris to nap
  expect(stops()).toEqual(["ber-par", "par-ber", "ber-nap"]);
  expect(screen.getByRole("status").textContent).toContain("No trip found from Paris to nap");
  await remove("Berlin to Paris");
  expect(stops()).toEqual(["par-ber", "ber-nap"]);
});
