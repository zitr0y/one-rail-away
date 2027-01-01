// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { act, useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TripDetailsView, { frequencyLabel } from "./TripDetails";
import { transferModeIcon } from "./JourneyLegs";
import { localDate } from "../lib/booking";
import type { Destination, TransferMode } from "../lib/types";
import { api, __clearConfigCacheForTests } from "../lib/api";

/** With the travel date the app keeps for it. */
function TripDetails(props: Omit<ComponentProps<typeof TripDetailsView>, "date" | "minDate" | "onDate">) {
  const [date, setDate] = useState(() => localDate(1));
  return <TripDetailsView {...props} date={date} minDate={localDate()} onDate={setDate} />;
}

const origin = { id: "A", name: "Amsterdam Centraal", lat: 52.4, lon: 4.9, country: "NL", has_reach: true };
const destination = { id: "B", name: "Paris Nord", lat: 48.9, lon: 2.4, country: "FR", has_reach: true };
const dest = {
  id: "B", direct_per_day: 2,
  journeys: [{ trains: 2, duration_min: 240, legs: [
    { train: "ICE 1", dep: "08:00", arr: "10:00", from: "A", to: "B", via: [] },
  ] }],
};
const directDest = { ...dest, journeys: [{ ...dest.journeys[0], trains: 1 }] };
const stationsById = new Map([[origin.id, origin], [destination.id, destination]]);

describe("TripDetails booking date", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-12T12:00:00"));
  });

  afterEach(() => vi.useRealTimers());

  it("renders a friendly date selector and booking URL for an eligible journey", () => {
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={dest}
                   maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />,
    );
    expect(markup).toContain('aria-label="Previous day"');
    expect(markup).toContain(">Tomorrow</button>");
    expect(markup).toContain('aria-label="Next day"');
    expect(markup).toContain('type="date"');
    expect(markup).toContain('value="2026-07-13"');
    expect(markup).toContain('min="2026-07-12"');
    expect(markup).toContain('href="/api/book?from=A&amp;to=B&amp;date=2026-07-13"');
    expect(markup).toContain(">Search on Trainline</a>");
    expect(markup).not.toContain("Pick your time at checkout");
  });

  it("carries the picked date into the booking link", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => {
      root.render(<TripDetails origin={origin} destination={destination} dest={dest}
                               maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />);
    });
    act(() => {
      container.querySelector<HTMLButtonElement>('[aria-label="Next day"]')!.click();
    });
    expect(container.querySelector<HTMLAnchorElement>("a.book")!.getAttribute("href"))
      .toBe("/api/book?from=A&to=B&date=2026-07-14");
    act(() => root.unmount());
  });

  it("keeps the date when the picker is cleared and clamps past dates to today", () => {
    render(<TripDetails origin={origin} destination={destination} dest={dest}
                        maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />);
    const input = screen.getByLabelText<HTMLInputElement>("Travel date");
    fireEvent.change(input, { target: { value: "" } });
    expect(input.value).toBe("2026-07-13");
    fireEvent.change(input, { target: { value: "2026-07-01" } });
    expect(input.value).toBe("2026-07-12");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Previous day" }).disabled).toBe(true);
    cleanup();
  });

  it("does not render a date input without an eligible journey", () => {
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={dest}
                   maxTrains={1} maxMinutes={Infinity} stationsById={stationsById} />,
    );
    expect(markup).not.toContain('type="date"');
  });

  it("names and books the station the journey really leaves from, not the city's first one", () => {
    const lyon = { ...origin, id: "L", name: "Paris Gare de Lyon" };
    const lyonDest: Destination = { ...directDest, journeys: [{ trains: 1, duration_min: 240, legs: [
      { train: "TGV", dep: "08:00", arr: "12:00", from: "L", to: "B" },
    ] }] };
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={lyonDest} maxTrains={1}
                   maxMinutes={Infinity} stationsById={new Map([...stationsById, ["L", lyon]])} />,
    );
    expect(markup).toContain("<h2>Paris Gare de Lyon → Paris Nord</h2>");
    expect(markup).toContain("/api/book?from=L&amp;to=B");
  });

  it("shows no journey when it is over the time limit", () => {
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={dest} maxTrains={2}
                   maxMinutes={180} stationsById={stationsById} />,
    );
    expect(markup).toContain("No trip within your limits.");
  });

  it("renders an explicit transfer line with icon and approximate minutes", () => {
    const transferStationsById = new Map([
      ...stationsById,
      ["south", { ...origin, id: "south", name: "South Terminal" }],
      ["north", { ...destination, id: "north", name: "North Terminal" }],
    ]);
    const transferDest: Destination = {
      ...dest,
      journeys: [{ trains: 2, duration_min: 240, legs: [
        { train: "ICE 1", dep: "08:00", arr: "10:00", from: "A", to: "south", via: [] },
        { type: "transfer", mode: "metro", minutes: 20, from_id: "south", to_id: "north" },
        { train: "TGV 2", dep: "10:20", arr: "12:00", from: "north", to: "B", via: [] },
      ] }],
    };
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={transferDest}
                   maxTrains={2} maxMinutes={Infinity} stationsById={transferStationsById} />,
    );
    expect(markup).toContain("~20 min metro to North Terminal");
    expect(markup).toContain('aria-hidden="true">🚇</span>');
    expect(markup).toContain("ICE 1");
    expect(markup).toContain("TGV 2");
    expect(markup).toContain('class="transfer-leg"');
    expect(markup).not.toContain("undefined");
  });

  it("provides an icon for every configured transfer mode", () => {
    const modes: TransferMode[] = [
      "walk", "metro", "tram", "cercanias", "rer", "train-shuttle", "bus",
    ];
    for (const mode of modes) {
      expect(transferModeIcon(mode)).not.toBe("");
    }
  });

  it("labels the Book button as an affiliate link when affiliate links are on", async () => {
    __clearConfigCacheForTests();
    const spy = vi.spyOn(api, "getConfig").mockResolvedValue({ affiliate_links: true });
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(<TripDetails origin={origin} destination={destination} dest={dest}
                               maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />);
    });
    const note = container.querySelector<HTMLAnchorElement>("a.affiliate-note");
    expect(note?.getAttribute("href")).toBe("/legal.html#affiliate-links");
    expect(note?.textContent).toBe("Affiliate link");
    act(() => root.unmount());
    spy.mockRestore();
  });

  it("shows no affiliate note when affiliate links are off", async () => {
    __clearConfigCacheForTests();
    const spy = vi.spyOn(api, "getConfig").mockResolvedValue({ affiliate_links: false });
    const container = document.createElement("div");
    const root = createRoot(container);
    await act(async () => {
      root.render(<TripDetails origin={origin} destination={destination} dest={dest}
                               maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />);
    });
    expect(container.querySelector("a.affiliate-note")).toBeNull();
    act(() => root.unmount());
    spy.mockRestore();
  });

  it("names the configured booking partner and only shows the affiliate note when enabled", async () => {
    for (const affiliate_links of [false, true]) {
      __clearConfigCacheForTests();
      const spy = vi.spyOn(api, "getConfig")
        .mockResolvedValue({ affiliate_links, booking_partner: "Omio" });
      const container = document.createElement("div");
      const root = createRoot(container);
      await act(async () => {
        root.render(<TripDetails origin={origin} destination={destination} dest={dest}
                                 maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />);
      });
      expect(container.querySelector<HTMLAnchorElement>("a.book")?.textContent)
        .toBe("Search on Omio");
      expect(container.querySelector("a.affiliate-note") !== null).toBe(affiliate_links);
      act(() => root.unmount());
      spy.mockRestore();
    }
  });
});

describe("frequencyLabel", () => {
  it("says when a limited service is present in the selected week", () => {
    expect(frequencyLabel({ ...dest, frequency: {
      sample_days: 8, available_days: 3, direct_days: 3, direct_trips: 3,
      weekly_direct_estimate: 3, availability: "limited", active_months: [],
    } })).toBe("about 3 direct trains per week · limited service · found on 3/8 selected dates");
  });

  it("says when a limited service is absent from the selected week", () => {
    expect(frequencyLabel({ ...dest, frequency: {
      sample_days: 8, available_days: 0, direct_days: 0, direct_trips: 0,
      weekly_direct_estimate: 0, availability: "limited", active_months: [],
    } })).toBe("not running in the selected service week");
  });

  it("never mentions seasonality, even for a stale reach file's retired availability value", () => {
    const label = frequencyLabel({ ...dest, frequency: {
      sample_days: 8, available_days: 3, direct_days: 3, direct_trips: 3,
      weekly_direct_estimate: 3, active_months: [],
      // @ts-expect-error -- old files carry the retired "seasonal_or_limited" value
      availability: "seasonal_or_limited",
    } });
    expect(label.toLowerCase()).not.toContain("seasonal");
  });
});

describe("TripDetails frequency histogram", () => {
  it("renders feed-local histogram hours in the three exact dayparts", () => {
    const histogramDest: Destination = {
      ...directDest,
      histogram_by_trains: { "1": {
        "2026-07-14": [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 3, 2, 0, 0, 0, 0, 4],
        "2026-07-15": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2],
      } },
    };
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={histogramDest}
                   maxTrains={1} maxMinutes={Infinity} stationsById={stationsById} />,
    );
    expect(markup).toContain('aria-label="Tue morning: 4 direct trains"');
    expect(markup).toContain('aria-label="Tue afternoon: 5 direct trains"');
    expect(markup).toContain('aria-label="Tue evening: 6 direct trains"');
    expect(markup).toContain('aria-label="Wed morning: 0 direct trains"');
    expect(markup).toContain('aria-label="Wed afternoon: 2 direct trains"');
    expect(markup).toContain('aria-label="Wed evening: 2 direct trains"');
    expect(markup.indexOf(">Tue<")).toBeLessThan(markup.indexOf(">Wed<"));
    expect(markup).toContain("From one sample week");
    expect(markup).toContain("Check times before booking");
  });

  it("assigns zero-to-four heat levels relative to the busiest daypart", () => {
    const histogramDest: Destination = {
      ...dest,
      histogram_by_trains: { "1": {
        "2026-07-14": [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 0],
        "2026-07-15": [4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      } },
    };
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={histogramDest}
                   maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />,
    );
    expect(markup).toContain("frequency-heat-level-0");
    expect(markup).toContain("frequency-heat-level-1");
    expect(markup).toContain("frequency-heat-level-2");
    expect(markup).toContain("frequency-heat-level-4");
    expect(markup).not.toContain("background:");
  });

  it("shows the example connection legs before the heat strip, always visible", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const histogramDest: Destination = {
      ...dest,
      histogram_by_trains: {
        "1": { "2026-07-14": Array.from({ length: 24 }, (_, hour) => hour === 8 ? 1 : 0) },
      },
    };
    act(() => {
      root.render(<TripDetails origin={origin} destination={destination} dest={histogramDest}
                               maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />);
    });
    const strip = container.querySelector<HTMLElement>(".frequency-heat-strip")!;
    const legs = container.querySelector<HTMLOListElement>(".legs")!;
    expect(legs.hidden).toBe(false);
    expect(legs.textContent).toContain("ICE 1");
    expect(legs.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => root.unmount());
  });

  it("shows the histogram tier for the selected trains filter", () => {
    const hour8 = (count: number) => Array.from({ length: 24 }, (_, hour) => hour === 8 ? count : 0);
    const tieredDest: Destination = {
      ...directDest,
      histogram_by_trains: { "1": { "2026-07-14": hour8(1) }, "2": { "2026-07-14": hour8(5) } },
    };
    const markupFor = (maxTrains: 1 | 2 | 3) => renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={tieredDest}
                   maxTrains={maxTrains} maxMinutes={Infinity} stationsById={stationsById} />,
    );
    expect(markupFor(1)).toContain('aria-label="Tue morning: 1 direct trains"');
    expect(markupFor(2)).toContain('aria-label="Tue morning: 5 connections (up to 1 change)"');
    expect(markupFor(3)).toContain('aria-label="Tue morning: 5 connections (up to 2 changes)"');
  });

  it("hides the strip when the filter excludes every counted connection", () => {
    const changeOnlyDest: Destination = {
      ...directDest,
      histogram_by_trains: {
        "2": { "2026-07-14": Array.from({ length: 24 }, (_, hour) => hour === 8 ? 1 : 0) },
      },
    };
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={changeOnlyDest}
                   maxTrains={1} maxMinutes={Infinity} stationsById={stationsById} />,
    );
    expect(markup).not.toContain("frequency-heat-strip");
  });

  it("falls back to current frequency text and expanded connections without a histogram", () => {
    const frequencyDest: Destination = {
      ...dest,
      frequency: {
        sample_days: 8, available_days: 3, direct_days: 3, direct_trips: 3,
        weekly_direct_estimate: 3, availability: "limited", active_months: [],
      },
    };
    const markup = renderToStaticMarkup(
      <TripDetails origin={origin} destination={destination} dest={frequencyDest}
                   maxTrains={2} maxMinutes={Infinity} stationsById={stationsById} />,
    );
    expect(markup).not.toContain("frequency-heat-strip");
    expect(markup).toContain(frequencyLabel(frequencyDest));
    expect(markup).toContain('class="legs"');
    expect(markup).not.toContain('class="legs" hidden=""');
  });
});
