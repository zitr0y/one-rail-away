// @vitest-environment jsdom
// Regression test for the live-site "no station dots" bug: stations arrive
// from the API BEFORE the map's `load` event (small gzipped JSON vs. remote
// style + glyphs + tiles), so the stations effect no-ops on a null map — the
// load handler must then run the station sync itself or the all-stations and
// capitals sources stay empty forever.
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Station } from "../lib/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockEaseTo = vi.fn();
const mockAddControl = vi.fn();
const mockRemoveControl = vi.fn();
const mockSetPadding = vi.fn();
const mockNavigationControl = vi.fn();
const mockAttributionControl = vi.fn();

const mockSetPaintProperty = vi.fn();
const mockSetLayoutProperty = vi.fn();
const mockSetStyle = vi.fn();
const mockZoom = { value: 4.5 };

const handlers: Record<string, () => void> = {};
const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();

vi.mock("maplibre-gl", () => {
  class FakeMap {
    getZoom() { return mockZoom.value; }
    getBounds() {
      return { getWest: () => 7, getEast: () => 13, getSouth: () => 49, getNorth: () => 51, contains: () => true };
    }
    on(event: string, a: unknown, b?: unknown) {
      if (typeof a === "function") handlers[event] = a as () => void;
      else if (typeof b === "function") handlers[`${event}:${a as string}`] = b as () => void;
      return this;
    }
    once(event: string, a: () => void) { handlers[event] = a; return this; }
    addSource(id: string) { sources.set(id, { setData: vi.fn() }); }
    addLayer() {}
    getStyle() { return { layers: [] }; }
    setLayoutProperty(...args: unknown[]) { mockSetLayoutProperty(...args); }
    addImage() {}
    getSource(id: string) { return sources.get(id); }
    setFilter() {}
    setPaintProperty(...args: unknown[]) { mockSetPaintProperty(...args); }
    setStyle(url: string) { mockSetStyle(url); }
    easeTo(options: any) { mockEaseTo(options); }
    addControl(control: unknown, position: string) { mockAddControl(control, position); }
    removeControl(control: unknown) { mockRemoveControl(control); }
    setPadding(padding: unknown) { mockSetPadding(padding); }
    getCanvas() { return { style: {} }; }
    queryRenderedFeatures() { return []; }
    remove() {}
  }
  class FakePopup {
    setLngLat() { return this; }
    setText() { return this; }
    setDOMContent() { return this; }
    addTo() { return this; }
    remove() { return this; }
  }
  class FakeMarker {
    setLngLat() { return this; }
    setRotation() { return this; }
    addTo() { return this; }
    remove() { return this; }
  }
  class FakeNavigationControl {
    constructor() { mockNavigationControl(); }
  }
  class FakeAttributionControl {
    _container?: HTMLElement;
    constructor(options: unknown) { mockAttributionControl(options); }
  }
  return {
    default: {
      Map: FakeMap, Popup: FakePopup, Marker: FakeMarker, NavigationControl: FakeNavigationControl,
      AttributionControl: FakeAttributionControl,
    },
  };
});

vi.mock("../lib/api", () => ({
  api: { getCoverage: () => new Promise(() => {}), getNetwork: () => new Promise(() => {}) },
}));

import MapView from "./Map";

const stations: Station[] = [
  { id: "A", name: "Aachen Hbf", lat: 50.8, lon: 6.1, country: "DE",
    has_reach: true, is_capital: false, n_dest: 12, n_routes: 3 },
  { id: "B", name: "Berlin Hbf", lat: 52.5, lon: 13.4, country: "DE",
    has_reach: true, is_capital: true, n_dest: 400, n_routes: 60 },
] as never;

const baseProps: ComponentProps<typeof MapView> = {
  stations, reach: null, maxTrains: 1, maxMinutes: Infinity, selectedDest: null, theme: "light",
  cityGroups: {}, armed: "from", legs: [], byBus: false, onStationClick: () => {},
  onSelectCityOrigin: () => {}, onEmptyClick: () => {}, onDrawn: () => {},
  mobile: false, sheetState: "collapsed", sheetHasContext: false,
};

function renderMap(props: Partial<ComponentProps<typeof MapView>> = {}): Root {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<MapView {...baseProps} {...props} />));
  return root;
}

describe("MapView station sources", () => {
  afterEach(() => {
    sources.clear();
    mockEaseTo.mockClear();
    mockAddControl.mockClear();
    mockRemoveControl.mockClear();
    mockSetPadding.mockClear();
    mockNavigationControl.mockClear();
    mockAttributionControl.mockClear();
    mockSetPaintProperty.mockClear();
    mockSetStyle.mockClear();
    for (const key of Object.keys(handlers)) delete handlers[key];
  });

  it("hides the tracks while a station is picked", () => {
    const root = renderMap({ reach: { origin: "A", destinations: [] } });
    act(() => handlers["style.load"]());
    expect(mockSetLayoutProperty).toHaveBeenLastCalledWith("hub-rails", "visibility", "none");
    act(() => root.render(<MapView {...baseProps} reach={null} />));
    expect(mockSetLayoutProperty).toHaveBeenLastCalledWith("hub-rails", "visibility", "visible");
    act(() => root.unmount());
  });

  it("populates station dots when stations arrived before the map loaded", () => {
    const root = renderMap();
    // Stations were already in props when the map finished loading — the
    // per-prop effects all no-oped on a null map ref, so `load` must sync.
    act(() => handlers["style.load"]());

    const dotCalls = sources.get("all-stations")!.setData.mock.calls;
    const starCalls = sources.get("capitals")!.setData.mock.calls;
    expect(dotCalls.length).toBeGreaterThan(0);
    expect(starCalls.length).toBeGreaterThan(0);
    const dots = dotCalls.at(-1)![0] as { features: unknown[] };
    const stars = starCalls.at(-1)![0] as { features: unknown[] };
    expect(dots.features).toHaveLength(1); // non-capital with reach
    expect(stars.features).toHaveLength(1); // the capital

    act(() => root.unmount());
  });

  it("hides a small station until it is zoomed in, chosen or on the chosen journey", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const station = (id: string, lon: number, n_routes: number) =>
      ({ id, name: id, lat: 50, lon, country: "DE", has_reach: true, n_routes });
    const line = [station("hub", 8, 50), station("small", 8.2, 1), station("far", 12, 30)];
    const reach = { origin: "hub", destinations: ["small", "far"]
      .map((to) => ({ id: to, direct_per_day: 1, journeys: [{ trains: 1, duration_min: 60, legs: [
        { train: "", dep: "", arr: "", from: "hub", to, via: to === "far" ? ["small"] : [] },
      ] }] })) };
    const ids = (source: string) => (sources.get(source)!.setData.mock.calls.at(-1)![0] as
      { features: { properties: { id: string } }[] }).features.map((f) => f.properties.id);
    const root = renderMap({ stations: line, reach });
    act(() => handlers["style.load"]());
    const show = (props: Partial<ComponentProps<typeof MapView>>) => act(() => root.render(
      <MapView {...baseProps} stations={line} reach={reach} {...props} />));
    expect(ids("all-stations")).toEqual(["hub", "far"]);
    expect(ids("reach-dots")).toEqual(["far"]);
    expect(ids("reach-segments")).toEqual(["hub>0"]);
    for (const props of [{ selectedDest: "small" }, { selectedDest: "far" }]) {
      show(props);
      expect(ids("all-stations")).toContain("small");
      expect(ids("reach-dots")).toContain("small");
    }
    show({});
    expect(ids("reach-dots")).toEqual(["far"]);
    mockZoom.value = 7;
    act(() => handlers["zoom"]());
    expect(ids("reach-dots")).toEqual(["small", "far"]);
    act(() => handlers["moveend"]());
    expect(ids("reach-segments")).toHaveLength(2);
    mockZoom.value = 4.5;
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it("applies a theme that was toggled before the map loaded", () => {
    const root = renderMap();
    act(() => root.render(<MapView {...baseProps} theme="dark" />));
    expect(mockSetStyle).not.toHaveBeenCalled();
    act(() => handlers["style.load"]());
    expect(mockSetStyle).toHaveBeenCalledWith(expect.stringContaining("mapstyle-dark"));
    act(() => root.unmount());
  });

  it("dims other lines only while the selected journey is within the time limit", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true })); // reduced motion: no rider animation
    const leg = { train: "ICE", dep: "", arr: "", from: "A", to: "B" }; // no via
    const reach = { origin: "A", destinations: [
      { id: "B", direct_per_day: 1, journeys: [{ trains: 1, duration_min: 360, legs: [leg] }] },
    ] };
    const lastPaint = (layer: string) =>
      mockSetPaintProperty.mock.calls.filter((call) => call[0] === layer).at(-1)![2];
    const root = renderMap({ reach, selectedDest: "B" });
    act(() => handlers["style.load"]());
    expect(lastPaint("reach-lines")).toBe(0.05);

    act(() => root.render(
      <MapView {...baseProps} reach={reach} selectedDest="B" maxMinutes={240} />));
    expect(lastPaint("reach-lines")).toBe(0.75);
    // Nothing reachable: only the origin's own star stays lit.
    expect(lastPaint("capital-stars")).toEqual(["match", ["get", "id"], ["A"], 1, 0.4]);
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it("only calls easeTo when origin actually changes", () => {
    mockEaseTo.mockClear();
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    const onStationClick = vi.fn();
    const onSelectCityOrigin = vi.fn();
    const onEmptyClick = vi.fn();

    // 1. Initial render with reach = null
    act(() => {
      root.render(
        <MapView stations={stations} reach={null} maxTrains={1} maxMinutes={Infinity}
                 selectedDest={null} theme="light" cityGroups={{}} armed="from"
                 byBus={false} legs={[]} onStationClick={onStationClick}
                 onSelectCityOrigin={onSelectCityOrigin} onEmptyClick={onEmptyClick} onDrawn={() => {}}
                 mobile={false} sheetState="collapsed" sheetHasContext={false} />,
      );
    });
    act(() => handlers["style.load"]());
    expect(mockEaseTo).not.toHaveBeenCalled();

    // 2. Select origin A
    const reachA = { origin: "A", destinations: [] } as any;
    act(() => {
      root.render(
        <MapView stations={stations} reach={reachA} maxTrains={1} maxMinutes={Infinity}
                 selectedDest={null} theme="light" cityGroups={{}} armed="from"
                 byBus={false} legs={[]} onStationClick={onStationClick}
                 onSelectCityOrigin={onSelectCityOrigin} onEmptyClick={onEmptyClick} onDrawn={() => {}}
                 mobile={false} sheetState="collapsed" sheetHasContext={false} />,
      );
    });
    expect(mockEaseTo).toHaveBeenCalledTimes(1);
    expect(mockEaseTo).toHaveBeenLastCalledWith({ center: [6.1, 50.8], zoom: 5 });

    // 3. Change filter (maxTrains or maxMinutes) with same origin
    mockEaseTo.mockClear();
    act(() => {
      root.render(
        <MapView stations={stations} reach={reachA} maxTrains={2} maxMinutes={120}
                 selectedDest={null} theme="light" cityGroups={{}} armed="from"
                 byBus={false} legs={[]} onStationClick={onStationClick}
                 onSelectCityOrigin={onSelectCityOrigin} onEmptyClick={onEmptyClick} onDrawn={() => {}}
                 mobile={false} sheetState="collapsed" sheetHasContext={false} />,
      );
    });
    expect(mockEaseTo).not.toHaveBeenCalled();

    // 4. Clear origin (reach = null)
    act(() => {
      root.render(
        <MapView stations={stations} reach={null} maxTrains={2} maxMinutes={120}
                 selectedDest={null} theme="light" cityGroups={{}} armed="from"
                 byBus={false} legs={[]} onStationClick={onStationClick}
                 onSelectCityOrigin={onSelectCityOrigin} onEmptyClick={onEmptyClick} onDrawn={() => {}}
                 mobile={false} sheetState="collapsed" sheetHasContext={false} />,
      );
    });
    expect(mockEaseTo).not.toHaveBeenCalled();

    // 5. Select origin A again (should recenter)
    mockEaseTo.mockClear();
    act(() => {
      root.render(
        <MapView stations={stations} reach={reachA} maxTrains={2} maxMinutes={120}
                 selectedDest={null} theme="light" cityGroups={{}} armed="from"
                 byBus={false} legs={[]} onStationClick={onStationClick}
                 onSelectCityOrigin={onSelectCityOrigin} onEmptyClick={onEmptyClick} onDrawn={() => {}}
                 mobile={false} sheetState="collapsed" sheetHasContext={false} />,
      );
    });
    expect(mockEaseTo).toHaveBeenCalledTimes(1);
    expect(mockEaseTo).toHaveBeenLastCalledWith({ center: [6.1, 50.8], zoom: 5 });

    // 6. Select origin B
    const reachB = { origin: "B", destinations: [] } as any;
    mockEaseTo.mockClear();
    act(() => {
      root.render(
        <MapView stations={stations} reach={reachB} maxTrains={2} maxMinutes={120}
                 selectedDest={null} theme="light" cityGroups={{}} armed="from"
                 byBus={false} legs={[]} onStationClick={onStationClick}
                 onSelectCityOrigin={onSelectCityOrigin} onEmptyClick={onEmptyClick} onDrawn={() => {}}
                 mobile={false} sheetState="collapsed" sheetHasContext={false} />,
      );
    });
    expect(mockEaseTo).toHaveBeenCalledTimes(1);
    expect(mockEaseTo).toHaveBeenLastCalledWith({ center: [13.4, 52.5], zoom: 5 });

    act(() => root.unmount());
  });

  it("applies_collapsed_padding_and_no_navigation_control_in_mobile_layout", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const root = renderMap({ mobile: true, sheetState: "collapsed", sheetHasContext: false });
    act(() => handlers["style.load"]());

    expect(mockNavigationControl).not.toHaveBeenCalled();
    // The always-collapsed compact attribution is the ONLY control on mobile.
    expect(mockAttributionControl).toHaveBeenCalledWith(expect.objectContaining({ compact: true }));
    const options = mockAttributionControl.mock.calls[0][0] as { customAttribution: string };
    expect(options.customAttribution).toContain('href="/legal.html"');
    expect(options.customAttribution).toContain('href="/privacy.html"');
    expect(mockAddControl).toHaveBeenCalledTimes(1);
    expect(mockSetPadding).toHaveBeenLastCalledWith({ top: 0, right: 0, bottom: 92, left: 0 });
    act(() => root.unmount());

    const desktopRoot = renderMap();
    act(() => handlers["style.load"]());
    expect(mockSetPadding).toHaveBeenLastCalledWith({ top: 0, right: 0, bottom: 0, left: 0 });
    act(() => desktopRoot.unmount());
  });

  it("updates_camera_padding_for_expanded_sheet_and_restores_zero_on_desktop", () => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const commonProps = {
      stations, reach: null, maxTrains: 1 as const, maxMinutes: Infinity,
      selectedDest: null, theme: "light" as const, cityGroups: {}, armed: "from" as const,
      legs: [], byBus: false, onStationClick: () => {}, onSelectCityOrigin: () => {}, onEmptyClick: () => {}, onDrawn: () => {},
    };

    act(() => {
      root.render(<MapView {...commonProps} mobile sheetState="collapsed" sheetHasContext />);
    });
    act(() => handlers["style.load"]());
    expect(mockSetPadding).toHaveBeenLastCalledWith({ top: 0, right: 0, bottom: 120, left: 0 });

    act(() => {
      root.render(<MapView {...commonProps} mobile sheetState="expanded" sheetHasContext />);
    });
    expect(mockSetPadding).toHaveBeenLastCalledWith({ top: 0, right: 0, bottom: 704, left: 0 });

    act(() => {
      root.render(<MapView {...commonProps} mobile={false} sheetState="expanded" sheetHasContext />);
    });
    expect(mockRemoveControl).not.toHaveBeenCalled();
    expect(mockSetPadding).toHaveBeenLastCalledWith({ top: 0, right: 0, bottom: 0, left: 0 });
    act(() => root.unmount());
  });
});
