import { createExpression, type ExpressionSpecification } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";

// Mock canvas and document for headless node environment
class MockHTMLCanvasElement {}
if (typeof globalThis.HTMLCanvasElement === "undefined") {
  globalThis.HTMLCanvasElement = MockHTMLCanvasElement as any;
}
if (typeof globalThis.document === "undefined") {
  const mockContext = {
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    closePath: () => {},
    fill: () => {},
    stroke: () => {},
  } as unknown as CanvasRenderingContext2D;

  const mockCanvas = Object.create(MockHTMLCanvasElement.prototype);
  Object.assign(mockCanvas, {
    getContext: () => mockContext,
    width: 0,
    height: 0,
  });

  globalThis.document = {
    createElement: (tag: string) => {
      if (tag === "canvas") {
        return mockCanvas;
      }
      return {};
    },
  } as unknown as Document;
}

import {
  dotRadiusExpression,
  reachDotRadiusExpression,
  starSizeExpression,
  lineWidthExpression,
  drawStarIcon,
  drawStopSignIcon,
} from "./dots";

/** Pixel size of a zoom-interpolated expression at each zoom stop. */
function sizes(expr: ExpressionSpecification, properties: Record<string, number>): number[] {
  const parsed = createExpression(expr);
  if (parsed.result === "error") throw new Error(JSON.stringify(parsed.value));
  return [4, 6, 9].map((zoom) =>
    parsed.value.evaluate({ zoom }, { type: "Point", properties }) as number);
}

describe("map sizes", () => {
  it.each([
    ["station dots", dotRadiusExpression(), { n_routes: 1 }, { n_routes: 60 }],
    ["reach dots", reachDotRadiusExpression(), { n_routes: 1 }, { n_routes: 60 }],
    ["lines", lineWidthExpression(), { weight: 1 }, { weight: 400 }],
  ])("%s grow with zoom and with importance", (_, expr, minor, major) => {
    const small = sizes(expr, minor);
    const big = sizes(expr, major);
    expect(small).toEqual([...small].sort((a, b) => a - b));
    small.forEach((size, i) => expect(big[i]).toBeGreaterThan(size * 1.5));
  });

  it("scales capital stars by n_routes", () => {
    const stops = starSizeExpression().slice(3);
    expect(stops[1]).toBe(0.55);
    expect(stops[stops.length - 1]).toBe(1.05);
  });
});

describe("drawStarIcon", () => {
  // map.addImage accepts {width, height, data} but NOT a raw canvas element —
  // passing a canvas throws at runtime and aborts the whole map load handler.
  it("returns addImage-compatible {width, height, data} of the requested size", () => {
    const img = drawStarIcon(30);
    expect(img.width).toBe(30);
    expect(img.height).toBe(30);
    expect(img.data).toBeInstanceOf(Uint8ClampedArray);
    expect(img.data.length).toBe(30 * 30 * 4);
  });

  it("paints a gold star center and transparent corners", () => {
    const img = drawStarIcon(30);
    const at = (x: number, y: number) => (y * 30 + x) * 4;
    expect(img.data[at(15, 15) + 3]).toBe(255); // center opaque
    expect(img.data[at(15, 15)]).toBe(255); // brand-gold fill (255,204,0)
    expect(img.data[at(15, 15) + 1]).toBe(204);
    expect(img.data[at(0, 0) + 3]).toBe(0); // corner transparent
    expect(img.data[at(29, 29) + 3]).toBe(0);
  });
});

describe("drawStopSignIcon", () => {
  it("returns addImage-compatible {width, height, data} of the requested size", () => {
    const img = drawStopSignIcon(30);
    expect(img.width).toBe(30);
    expect(img.height).toBe(30);
    expect(img.data).toBeInstanceOf(Uint8ClampedArray);
    expect(img.data.length).toBe(30 * 30 * 4);
  });

  it("paints a red field with a white centre stripe and transparent corners", () => {
    const img = drawStopSignIcon(30);
    const at = (x: number, y: number) => (y * 30 + x) * 4;
    // Centre row is the white stripe.
    expect(img.data[at(15, 15) + 3]).toBe(255); // opaque
    expect(img.data[at(15, 15)]).toBe(255); // white stripe
    expect(img.data[at(15, 15) + 1]).toBe(255);
    expect(img.data[at(15, 15) + 2]).toBe(255);
    // Off the stripe, inside the octagon: stop-red.
    expect(img.data[at(15, 8)]).toBe(193); // #C1121F red (193,18,31)
    expect(img.data[at(15, 8) + 1]).toBe(18);
    expect(img.data[at(15, 8) + 2]).toBe(31);
    expect(img.data[at(0, 0) + 3]).toBe(0); // octagon corner transparent
    expect(img.data[at(29, 29) + 3]).toBe(0);
  });
});
