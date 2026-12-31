// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import ErrorBoundary from "./ErrorBoundary";

it("shows a reload button when a child crashes", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Broken = () => { throw new Error("boom"); };
  render(<ErrorBoundary><Broken /></ErrorBoundary>);
  expect(screen.getByRole("button", { name: "Reload the page" })).toBeTruthy();
});
