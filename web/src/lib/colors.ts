// Data-palette and theme colors.
// Spec: docs/superpowers/specs/2026-07-11-branding-design.md §Color tokens.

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
