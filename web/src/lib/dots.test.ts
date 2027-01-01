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
  drawChangeIcon,
  drawSquare,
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
    const normal = starSizeExpression().at(-1) as unknown[]; // from zoom 4.5 on, smaller before
    expect(normal[4]).toBe(0.55);
    expect(normal.at(-1)).toBe(1.05);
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

describe("drawChangeIcon", () => {
  it("returns addImage-compatible {width, height, data} of the requested size", () => {
    const img = drawChangeIcon(30);
    expect(img.width).toBe(30);
    expect(img.height).toBe(30);
    expect(img.data).toBeInstanceOf(Uint8ClampedArray);
    expect(img.data.length).toBe(30 * 30 * 4);
  });

  it("paints two navy arrows on a white disc", () => {
    const img = drawChangeIcon(100);
    const at = (x: number, y: number) => [...img.data.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 4)];
    const navy = [0, 51, 153, 255];
    expect(at(40, 37)).toEqual(navy); // upper arrow
    expect(at(60, 63)).toEqual(navy); // lower arrow
    expect(at(50, 50)).toEqual([255, 255, 255, 255]);
    expect(at(0, 0)[3]).toBe(0);
  });
});

it("draws the square as a distance field: full inside, 3/4 at the edge, nothing far out", () => {
  const { width, data } = drawSquare();
  const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3];
  expect(alpha(32, 32)).toBe(255);
  expect(Math.abs(alpha(13, 32) - 191)).toBeLessThan(25); // the left edge lies between two pixels
  expect(alpha(1, 1)).toBe(0);
});
