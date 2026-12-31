// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import StationField from "./StationField";
import { toFieldOptions } from "../lib/planner";

afterEach(cleanup);

const berlin = { id: "ber", name: "Berlin Hbf", lat: 0, lon: 0, country: "DE", has_reach: true };
const search = async (q: string) => {
  if (q === "down") throw new Error("offline");
  return q === "ber" ? toFieldOptions([berlin]) : [];
};
function setup(value = "") {
  render(<StationField label="From" placeholder="Start" value={value} search={search}
                       onPick={vi.fn()} onClear={vi.fn()} onFocusField={vi.fn()} />);
}
function type(text: string) {
  const input = screen.getByRole("combobox", { name: "From" });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: text } });
  return input;
}

it("says when nothing matches, and when the search itself failed", async () => {
  setup();
  type("xyz");
  expect(await screen.findByText("No station found")).toBeTruthy();
  type("down");
  expect(await screen.findByText("Search failed. Please try again.")).toBeTruthy();
});

it("closes the suggestions on blur", async () => {
  setup();
  const input = type("ber");
  expect(await screen.findByRole("option", { name: "Berlin Hbf, DE" })).toBeTruthy();
  fireEvent.blur(input);
  expect(screen.queryByRole("listbox")).toBeNull();
});

it("returns to the selected station on Escape without any results", () => {
  setup("Paris Nord");
  fireEvent.click(screen.getByRole("button", { name: "Paris Nord" }));
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  expect(screen.getByRole("button", { name: "Paris Nord" })).toBeTruthy();
});
