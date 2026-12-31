// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useTheme } from "./theme";

it("still works and toggles when localStorage is blocked", () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false, addEventListener: () => {}, removeEventListener: () => {},
  }));
  const blocked = () => { throw new DOMException("blocked", "SecurityError"); };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });

  const { result } = renderHook(() => useTheme());
  expect(result.current[0]).toBe("light");
  act(() => result.current[1]());
  expect(result.current[0]).toBe("dark");
  vi.unstubAllGlobals();
});
