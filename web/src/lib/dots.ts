// Pure helpers for dot sizing and the capital star icon.
// Spec: docs/superpowers/specs/2026-07-11-dots-clustering-design.md §2–4.

import type { ExpressionSpecification } from "maplibre-gl";

/**
 * Hub value 0–1 from n_routes = distinct train routes calling at the station
 * (July 2026: p50=3, p90=16, p99=42, max=74).
 */
const HUB = ["min", 1, ["sqrt", ["/", ["get", "n_routes"], 74]]];

/** Circle radius growing with zoom; each stop is [zoom, px at an ordinary
 *  stop, px at the biggest hub]. MapLibre only accepts `zoom` as the input of
 *  the outermost interpolate, so the hub scale is nested per zoom stop. */
function radiusByZoom(stops: [number, number, number][]): ExpressionSpecification {
  return [
    "interpolate", ["linear"], ["zoom"],
    ...stops.flatMap(([zoom, small, hub]) =>
      [zoom, ["interpolate", ["linear"], HUB, 0, small, 1, hub]]),
  ] as unknown as ExpressionSpecification;
}

/** Plain station dots: quiet specks from afar, clear targets close up. */
export function dotRadiusExpression(): ExpressionSpecification {
  return radiusByZoom([[2.5, 0.4, 1.8], [4, 0.8, 3.8], [6, 1.8, 6.5], [9, 4.5, 11]]);
}

/** Hubs are white dots with an outline; closer in, other important stations
 *  too. Zoom must be the outermost input, hence the wrapper. */
export const MAIN_STATION_ROUTES = 12;
export function forHubs(hub: unknown, other: unknown) {
  const isHub = ["to-boolean", ["get", "hub"]];
  return [
    "step", ["zoom"], ["case", isHub, hub, other],
    5.2, ["case", ["any", isHub, [">=", ["get", "n_routes"], MAIN_STATION_ROUTES]], hub, other],
  ];
}

export function hubStrokeWidthExpression(): ExpressionSpecification {
  const [step, zoom, fromAfar, ...closer] = forHubs(1.6, 0);
  return [step, zoom, ["*", 0.5, fromAfar], 3.5, fromAfar, ...closer] as unknown as ExpressionSpecification;
}

/** Reachable stations sit above the plain dots, so they are slightly larger. */
export function reachDotRadiusExpression(): ExpressionSpecification {
  return radiusByZoom([[2.5, 0.7, 2.6], [4, 1.5, 6], [6, 2.6, 8], [9, 5.5, 12]]);
}

/** The ring that separates touching dots: a hairline from afar. Places reached
 *  by bus have a green ring, so theirs is thicker. */
export function dotStrokeWidthExpression(): ExpressionSpecification {
  const width = (train: number, bus: number) =>
    ["case", ["==", ["get", "frequency_class"], "bus"], bus, train];
  return [
    "interpolate", ["linear"], ["zoom"], 4, width(0.4, 1.6), 6, width(0.8, 2), 9, width(2, 3),
  ] as unknown as ExpressionSpecification;
}

/** Solid for trains, dashed where they run on few days, dotted for buses.
 *  Dash patterns must be ["literal", …]: a bare array reads as an expression,
 *  and MapLibre rejects the whole layer at addLayer time. */
export function lineDashExpression(): ExpressionSpecification {
  return [
    "match", ["get", "frequency_class"],
    "infrequent", ["literal", [1.2, 1.8]],
    "bus", ["literal", [0.01, 2]],
    ["literal", [1, 0.01]],
  ] as unknown as ExpressionSpecification;
}

/** Line width from the number of destinations a stretch serves (1 to about
 *  1000), so main corridors stand out from branches. */
export function lineWidthExpression(): ExpressionSpecification {
  const byWeight = (branch: number, trunk: number) =>
    ["interpolate", ["linear"], ["ln", ["get", "weight"]], 0, branch, 6, trunk];
  return [
    "interpolate", ["linear"], ["zoom"],
    2.5, byWeight(0.6, 2), 4, byWeight(1.2, 4), 6, byWeight(1.5, 5.5), 9, byWeight(2, 8),
  ] as unknown as ExpressionSpecification;
}

/**
 * Data-driven icon-size for capital stars: same sqrt(n_routes) hub scale as
 * the dots, so Wien Hbf (74 routes) reads bigger than a quiet capital.
 * 0.55–1.05 of the 22px logical star = ~12px to ~23px.
 */
export function starSizeExpression(): ExpressionSpecification {
  const size = [
    "interpolate",
    ["linear"],
    ["sqrt", ["max", ["get", "n_routes"], 0]],
    0, 0.55,
    Math.sqrt(74), 1.05,
  ];
  return [
    "interpolate", ["linear"], ["zoom"], 2.5, ["*", 0.45, size], 4.5, size,
  ] as unknown as ExpressionSpecification;
}

function insidePolygon(x: number, y: number, poly: [number, number][]): boolean {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
  }
  return odd;
}

/**
 * Rasterize an icon for map.addImage() as {width, height, data} — one of
 * addImage's accepted shapes (a raw canvas element is NOT: passing one throws
 * and aborts the whole map load handler). Pixels outside `rim` stay
 * transparent; the rest get the colour `colorAt` picks for the pixel centre.
 * Pure math, no DOM/canvas, so it behaves identically in the browser and in
 * tests.
 */
function rasterizeIcon(
  size: number,
  rim: [number, number][],
  colorAt: (px: number, py: number) => [number, number, number],
): { width: number; height: number; data: Uint8ClampedArray } {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      if (!insidePolygon(px, py, rim)) continue;
      const o = (y * size + x) * 4;
      const [r, g, b] = colorAt(px, py);
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = 255;
    }
  }
  return { width: size, height: size, data };
}

/**
 * Rasterize a 5-point star for map.addImage().
 * Brand-gold fill (#FFCC00) with a navy rim (#003399): the EU star, readable on
 * both the warm-paper land and the pale water.
 */
export function drawStarIcon(size: number): { width: number; height: number; data: Uint8ClampedArray } {
  const cx = size / 2;
  const cy = size / 2;

  function starVertices(outerR: number): [number, number][] {
    const pts: [number, number][] = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? outerR : outerR * 0.4;
      const angle = (Math.PI / 5) * i - Math.PI / 2;
      pts.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
    }
    return pts;
  }

  const rim = starVertices(size / 2 - 0.5);
  const fill = starVertices((size / 2 - 0.5) * 0.8);
  return rasterizeIcon(size, rim, (px, py) =>
    insidePolygon(px, py, fill) ? [255, 204, 0] : [0, 51, 153],
  );
}

/**
 * Rasterize the "change trains here" sign for map.addImage(): a white disc with
 * a navy rim and two opposite arrows. Readable on both base maps, so it is
 * never retinted.
 */
export function drawChangeIcon(size: number): { width: number; height: number; data: Uint8ClampedArray } {
  const c = size / 2;
  const disc = (r: number) => Array.from({ length: 48 }, (_, i): [number, number] =>
    [c + r * Math.cos((Math.PI * i) / 24), c + r * Math.sin((Math.PI * i) / 24)]);
  // Upper arrow pointing right, in units of the icon size from the centre; the
  // lower one is the same arrow turned by 180 degrees.
  const arrow = ([
    [-0.27, -0.2], [0.06, -0.2], [0.06, -0.31], [0.29, -0.13], [0.06, 0.03], [0.06, -0.07], [-0.27, -0.07],
  ] as [number, number][]);
  const right = arrow.map(([x, y]): [number, number] => [c + x * size, c + y * size]);
  const left = arrow.map(([x, y]): [number, number] => [c - x * size, c - y * size]);
  const fill = disc((c - 0.5) * 0.86);
  return rasterizeIcon(size, disc(c - 0.5), (px, py) =>
    insidePolygon(px, py, fill) && !insidePolygon(px, py, right) && !insidePolygon(px, py, left)
      ? [255, 255, 255]
      : [0, 51, 153],
  );
}

/** Fits into the dot of a main station, see reachDotRadiusExpression. */
export function stationIconSizeExpression(): ExpressionSpecification {
  const size = (small: number, hub: number) => ["interpolate", ["linear"], HUB, 0, small, 1, hub];
  return [
    "interpolate", ["linear"], ["zoom"], 7, size(0.2, 0.55), 9, size(0.35, 0.85),
  ] as unknown as ExpressionSpecification;
}

/** A station hall with its big arched window, blue on a white disc: a main station. */
export function drawStationIcon(size: number): { width: number; height: number; data: Uint8ClampedArray } {
  const c = size / 2;
  const disc = Array.from({ length: 48 }, (_, i): [number, number] =>
    [c + (c - 0.5) * Math.cos((Math.PI * i) / 24), c + (c - 0.5) * Math.sin((Math.PI * i) / 24)]);
  // In units of the icon size from the centre: an arch of this radius standing on y = base.
  const base = 0.24;
  const arch = (radius: number, foot = base): [number, number][] => [
    [c + radius * size, c + foot * size], [c - radius * size, c + foot * size],
    ...Array.from({ length: 17 }, (_, i): [number, number] => {
      const angle = Math.PI + (Math.PI * i) / 16;
      return [c + radius * size * Math.cos(angle), c + (radius * Math.sin(angle) + 0.05) * size];
    }),
  ];
  const hall = arch(0.33);
  const window = arch(0.2);
  const bars = [-0.085, 0.085].map((x): [number, number][] => [
    [c + (x - 0.025) * size, c - 0.3 * size], [c + (x + 0.025) * size, c - 0.3 * size],
    [c + (x + 0.025) * size, c + base * size], [c + (x - 0.025) * size, c + base * size]]);
  return rasterizeIcon(size, disc, (px, py) => {
    const glass = insidePolygon(px, py, window) && !bars.some((bar) => insidePolygon(px, py, bar));
    return insidePolygon(px, py, hall) && !glass ? [0, 51, 153] : [255, 255, 255];
  });
}
