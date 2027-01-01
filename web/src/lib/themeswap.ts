import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import {
  asSquare, lineColor, trackColors, reachDotColors, stationDotColors, stationNameColors, themeTokens, tripEdgeColor, type ThemeTokens,
} from "./colors";
import type { Theme } from "./theme";

const CUSTOM_SOURCE_IDS =
  ["all-stations", "reach-lines", "reach-segments", "transfer-points",
    "reach-dots", "coverage", "capitals", "hub-tracks", "station-names", "trip-lines", "trip-stops"] as const;

const CUSTOM_LAYER_IDS = new Set([
  "hub-sleepers", "hub-rails", "coverage-veil", "reach-lines", "reach-lines-selected",
  "all-stations", "main-all-stations", "reach-dots", "main-reach-dots", "origin-dot", "capital-stars", "transfer-points", "station-names",
  "trip-edge", "trip-lines", "trip-stops", "trip-numbers",
]);

function withPaint(layer: LayerSpecification, extra: Record<string, unknown>): LayerSpecification {
  const paint = (layer as { paint?: Record<string, unknown> }).paint ?? {};
  return { ...layer, paint: { ...paint, ...extra } } as LayerSpecification;
}

function retintLayer(
  layer: LayerSpecification, tokens: ThemeTokens, theme: Theme,
): LayerSpecification {
  if (layer.id === "reach-lines" || layer.id === "reach-lines-selected" || layer.id === "trip-lines") {
    return withPaint(layer, { "line-color": lineColor(theme) });
  }
  if (layer.id === "trip-edge") return withPaint(layer, { "line-color": tripEdgeColor(theme) });
  if (layer.id === "origin-dot") {
    return withPaint(layer, { "circle-stroke-color": tokens.stationDot });
  }
  if (layer.id === "all-stations") return withPaint(layer, stationDotColors(theme));
  if (layer.id === "main-all-stations") return withPaint(layer, asSquare(stationDotColors(theme)));
  if (layer.id === "main-reach-dots") return withPaint(layer, asSquare(reachDotColors(theme)));
  if (layer.id === "station-names") return withPaint(layer, stationNameColors(theme));
  if (layer.id === "hub-rails") return withPaint(layer, { "line-color": trackColors(theme).rails });
  if (layer.id === "hub-sleepers") return withPaint(layer, { "line-color": trackColors(theme).sleepers });
  if (layer.id === "coverage-veil") return withPaint(layer, { "fill-color": tokens.veil });
  if (layer.id === "reach-dots") return withPaint(layer, reachDotColors(theme));
  return layer;
}

/** Id of the first name on the base map: our lines and areas go below it. */
export function firstLabelId(layers: LayerSpecification[]): string | undefined {
  return layers.find((l) => l.type === "symbol")?.id;
}

export function mergeCustomStyle(
  previous: StyleSpecification | undefined,
  next: StyleSpecification,
  theme: Theme,
): StyleSpecification {
  if (!previous) return next;
  const tokens = themeTokens(theme);
  const sources = { ...next.sources };
  for (const id of CUSTOM_SOURCE_IDS) {
    if (previous.sources[id]) sources[id] = previous.sources[id];
  }
  const custom = previous.layers
    .filter((l) => CUSTOM_LAYER_IDS.has(l.id))
    .map((l) => retintLayer(l, tokens, theme));
  const isMark = (l: LayerSpecification) => l.type === "circle" || l.type === "symbol";
  const firstLabel = firstLabelId(next.layers);
  const at = firstLabel ? next.layers.findIndex((l) => l.id === firstLabel) : next.layers.length;
  return {
    ...next, sources, layers: [
      ...next.layers.slice(0, at), ...custom.filter((l) => !isMark(l)),
      ...next.layers.slice(at), ...custom.filter(isMark),
    ],
  };
}
