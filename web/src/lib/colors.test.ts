import { describe, expect, it } from "vitest";
import { BUCKET_COLORS, themeTokens } from "./colors";

/** Linear RGB of a hex colour. */
function linear(hex: string): number[] {
  return [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
}

/** OKLab, where the distance between two colours matches how different they look. */
function oklab(rgb: number[]): number[] {
  const [r, g, b] = rgb.map((c) => Math.min(1, Math.max(0, c)));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

// Machado et al. 2009, full severity, applied to linear RGB.
const VISION = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};

function luminance(hex: string): number {
  const [r, g, b] = linear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe.each([["light", "#F2EFE9"], ["dark", "#101C36"]] as const)(
  "BUCKET_COLORS %s", (theme, land) => {
    const colors = BUCKET_COLORS[theme];

    it.each(Object.entries(VISION))("keeps all steps apart with %s vision", (_, matrix) => {
      const seen = colors.map((hex) => oklab(
        matrix.map((row) => row.reduce((sum, m, i) => sum + m * linear(hex)[i], 0))));
      for (let i = 0; i < seen.length; i++) {
        for (let j = i + 1; j < seen.length; j++) {
          expect(Math.hypot(...seen[i].map((v, k) => v - seen[j][k]))).toBeGreaterThan(0.1);
        }
      }
    });

    it("stands out from the land", () => {
      for (const hex of colors) {
        const [hi, lo] = [luminance(hex), luminance(land)].sort((a, b) => b - a);
        expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThan(1.5);
      }
    });
  });

describe("themeTokens", () => {
  it("light matches today's calibrated values", () => {
    expect(themeTokens("light")).toEqual({
      stationDot: "#003399",
      reachDotStroke: "#F2EFE9",
      veil: "#9c9589",
      riderStroke: "#003399",
      riderHollow: "#F2EFE9",
    });
  });
  it("dark swaps to deep-night starting values", () => {
    expect(themeTokens("dark")).toEqual({
      stationDot: "#5B7FDB",
      reachDotStroke: "#101C36",
      veil: "#6B7590",
      riderStroke: "#F2EFE9",
      riderHollow: "#101C36",
    });
  });
});
