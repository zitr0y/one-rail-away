import { describe, expect, it } from "vitest";
import { styleUrl } from "./mapstyle";

describe("styleUrl", () => {
  it("returns the local light style path", () => {
    expect(styleUrl("light")).toContain("mapstyle-light");
  });

  it("returns the local dark style path", () => {
    expect(styleUrl("dark")).toContain("mapstyle-dark");
  });
});
