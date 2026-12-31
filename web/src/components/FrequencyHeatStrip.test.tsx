// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import FrequencyHeatStrip, { histogramForTrains, histogramRows } from "./FrequencyHeatStrip";

afterEach(cleanup);

const bins = (fill: Record<number, number> = {}): number[] =>
  Array.from({ length: 24 }, (_, hour) => fill[hour] ?? 0);

describe("histogramRows", () => {
  it("buckets 24 hour bins into morning/afternoon/evening per weekday, Monday first", () => {
    const rows = histogramRows({
      "2026-07-21": bins({ 6: 2, 13: 1, 20: 3 }), // a Tuesday
      "2026-07-20": bins({ 0: 1, 11: 1 }),        // a Monday
    })!;
    expect(rows.map((row) => row.weekday)).toEqual(["Mon", "Tue"]);
    expect(rows[0].dayparts).toEqual([2, 0, 0]);
    expect(rows[1].dayparts).toEqual([2, 1, 3]);
  });

  it("adds up equal weekdays, because feeds are sampled in different weeks", () => {
    const rows = histogramRows({
      "2026-12-13": bins({ 8: 1 }), "2026-12-28": bins({ 8: 2 }), "2027-01-03": bins({ 9: 4 }),
    })!;
    expect(rows.map((row) => [row.weekday, row.dayparts[0]])).toEqual([["Mon", 2], ["Sun", 5]]);
  });

  it("rejects missing, empty, wrong-length, and negative histograms", () => {
    expect(histogramRows(undefined)).toBeNull();
    expect(histogramRows({})).toBeNull();
    expect(histogramRows({ "2026-07-20": [1, 2, 3] })).toBeNull();
    expect(histogramRows({ "2026-07-20": bins({ 5: -1 }) })).toBeNull();
  });
});

describe("histogramForTrains", () => {
  const direct = { "2026-07-20": bins({ 8: 1 }) };
  const oneChange = { "2026-07-20": bins({ 8: 3 }) };

  it("picks the tier matching the trains filter", () => {
    const byTrains = { "1": direct, "2": oneChange };
    expect(histogramForTrains(byTrains, 1)).toBe(direct);
    expect(histogramForTrains(byTrains, 2)).toBe(oneChange);
  });

  it("falls back to the highest lower tier (omitted tiers equal the one below)", () => {
    expect(histogramForTrains({ "1": direct, "2": oneChange }, 3)).toBe(oneChange);
    expect(histogramForTrains({ "1": direct }, 3)).toBe(direct);
  });

  it("finds nothing when only higher tiers exist or there is no histogram", () => {
    expect(histogramForTrains({ "2": oneChange }, 1)).toBeUndefined();
    expect(histogramForTrains(undefined, 3)).toBeUndefined();
  });
});

describe("FrequencyHeatStrip", () => {
  const rows = histogramRows({
    "2026-07-20": bins({ 8: 4 }),
    "2026-07-21": bins({ 8: 1, 14: 2 }),
  })!;

  const renderStrip = () => render(<FrequencyHeatStrip rows={rows} maxTrains={1} />);

  it("renders days as column headers and dayparts as icon-labelled rows", () => {
    const { container } = renderStrip();
    const days = [...container.querySelectorAll(".frequency-heat-day")].map((el) => el.textContent);
    expect(days).toEqual(["Mon", "Tue"]);
    const labels = [...container.querySelectorAll(".frequency-heat-daypart")];
    expect(labels).toHaveLength(3);
    expect(labels.map((el) => el.getAttribute("title"))).toEqual(["Morning", "Afternoon", "Evening"]);
    expect(labels.every((el) => el.querySelector("svg.frequency-daypart-icon"))).toBe(true);
    expect([...container.querySelectorAll(".frequency-daypart-word")].map((el) => el.textContent))
      .toEqual(["Morning", "Afternoon", "Evening"]);
    expect(container.querySelectorAll(".frequency-heat-cell")).toHaveLength(6);
  });

  it("assigns levels relative to the busiest daypart and titles every cell", () => {
    const { container } = renderStrip();
    const cells = [...container.querySelectorAll(".frequency-heat-cell")];
    // Row-major by daypart: Mon/Tue morning, Mon/Tue afternoon, Mon/Tue evening.
    expect(cells[0].className).toContain("frequency-heat-level-4"); // 4 of max 4
    expect(cells[1].className).toContain("frequency-heat-level-1"); // 1 of max 4
    expect(cells[3].className).toContain("frequency-heat-level-2"); // 2 of max 4
    expect(cells[4].className).toContain("frequency-heat-level-0"); // 0
    expect(cells[0].getAttribute("title")).toBe("Mon morning: 4 direct trains");
    expect(cells[0].getAttribute("aria-label")).toBe("Mon morning: 4 direct trains");
  });

  it("shows a legend from 0 to the max count with 5 swatches", () => {
    const { container } = renderStrip();
    const legend = container.querySelector(".frequency-heat-legend")!;
    expect(legend.querySelectorAll(".frequency-heat-swatch")).toHaveLength(5);
    const counts = [...legend.querySelectorAll(".frequency-heat-legend-count")].map((el) => el.textContent);
    expect(counts).toEqual(["0", "4"]);
    expect(legend.textContent).toContain("direct trains");
  });

  it("names what it counts after the trains filter", () => {
    const { container } = render(<FrequencyHeatStrip rows={rows} maxTrains={2} />);
    const cells = [...container.querySelectorAll(".frequency-heat-cell")];
    expect(cells[0].getAttribute("title")).toBe("Mon morning: 4 connections (up to 1 change)");
    expect(container.querySelector(".frequency-heat-legend")!.textContent)
      .toContain("connections (up to 1 change)");
    cleanup();
    const three = render(<FrequencyHeatStrip rows={rows} maxTrains={3} />).container;
    expect(three.querySelector(".frequency-heat-legend")!.textContent)
      .toContain("connections (up to 2 changes)");
  });

  it("is a plain display, not a toggle button", () => {
    const { container } = renderStrip();
    const strip = container.querySelector(".frequency-heat-strip")!;
    expect(strip.tagName).not.toBe("BUTTON");
    expect(strip.getAttribute("aria-expanded")).toBeNull();
  });

  it("keeps the sampling note beneath the strip", () => {
    const { container } = renderStrip();
    expect(container.querySelector(".frequency-heat-note")!.textContent)
      .toBe("From one sample week. Check times before booking.");
  });
});
