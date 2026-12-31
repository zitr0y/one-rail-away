// Data-palette and theme colors.
// Spec: docs/superpowers/specs/2026-07-11-branding-design.md §Color tokens.
import { IS_HUB } from "./dots";

/** Travel-time colours, short to long, for the map and the slider legend. One
 *  lightness ramp per theme so every step stays visible on its background and
 *  distinguishable for colour-blind users (checked in colors.test.ts). */
export const BUCKET_COLORS = {
  light: ["#F2B200", "#2FA58A", "#2C6FA6", "#4B1D78"],
  dark: ["#FFD84A", "#6ECFC2", "#3A7BE8", "#8F3B8A"],
} as const;

/** MapLibre colour expression for features with a `bucket` property. */
export function bucketColorExpression(theme: "light" | "dark") {
  return ["to-color", ["at", ["get", "bucket"], ["literal", BUCKET_COLORS[theme]]]];
}

/** FlixBus green for everything that goes by bus; darker on the light map to stay visible. */
const BUS_COLOR = { light: "#4E9F00", dark: "#73D700" } as const;
const BY_BUS = ["==", ["get", "frequency_class"], "bus"];

/** Journey lines: travel-time colours by train, green by bus. */
export function lineColor(theme: "light" | "dark") {
  return ["case", BY_BUS, BUS_COLOR[theme], bucketColorExpression(theme)];
}

/** Plain station dots: hubs white with an outline, the rest one flat colour. */
export function stationDotColors(theme: "light" | "dark") {
  const color = ["case", ["to-boolean", ["get", "only_bus"]], BUS_COLOR[theme], themeTokens(theme).stationDot];
  return { "circle-color": ["case", IS_HUB, "#fff", color], "circle-stroke-color": color };
}

/** Station names, readable on top of lines and dots. */
export function stationNameColors(theme: "light" | "dark") {
  return theme === "dark"
    ? { "text-color": "#FFFFFF", "text-halo-color": "#101C36" }
    : { "text-color": "#14213D", "text-halo-color": "#F2EFE9" };
}

/** Main lines of the start map: the fast ones stand out. */
export function mainLineColor(theme: "light" | "dark") {
  const [fast, other] = theme === "dark" ? ["#7FA0F5", "#3A508F"] : ["#3F66C4", "#A9B8DC"];
  return ["case", ["get", "fast"], fast, other];
}

/** Reached places in their travel-time colour, with a green ring if only a bus goes there. */
export function reachDotColors(theme: "light" | "dark") {
  return {
    "circle-color": bucketColorExpression(theme),
    "circle-stroke-color": ["case", BY_BUS, BUS_COLOR[theme], themeTokens(theme).reachDotStroke],
  };
}

export interface ThemeTokens {
  stationDot: string;
  reachDotStroke: string;
  veil: string;
  riderStroke: string;
  riderHollow: string;
}

export function themeTokens(theme: "light" | "dark"): ThemeTokens {
  return theme === "dark"
    ? {
        stationDot: "#5B7FDB",
        reachDotStroke: "#101C36",
        veil: "#6B7590",
        riderStroke: "#F2EFE9",
        riderHollow: "#101C36",
      }
    : {
        stationDot: "#003399",
        reachDotStroke: "#F2EFE9",
        veil: "#9c9589",
        riderStroke: "#003399",
        riderHollow: "#F2EFE9",
      };
}
