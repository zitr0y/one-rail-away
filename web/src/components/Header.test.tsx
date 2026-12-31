// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Header from "./Header";

let container: HTMLDivElement;
let root: Root;
let reducedMotion: boolean;
let animated: { target: Element; animation: { onfinish?: () => void } }[];

beforeEach(() => {
  reducedMotion = false;
  animated = [];
  // jsdom has neither the Web Animations API, matchMedia nor SVG viewBox.
  Element.prototype.animate = function (this: Element) {
    const animation = {};
    animated.push({ target: this, animation });
    return animation as Animation;
  };
  vi.stubGlobal("matchMedia", () => ({ matches: reducedMotion }));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(
    <Header theme="light" onToggleTheme={() => {}} aboutButtonRef={createRef()} onOpenAbout={() => {}} />));
  Object.defineProperty(container.querySelector("svg"), "viewBox", { value: { baseVal: { width: 600 } } });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(Element.prototype, "animate");
  vi.unstubAllGlobals();
});

const click = () => container.querySelector<HTMLButtonElement>('[aria-label="Make the train drive"]')!.click();
const runs = (name: string) => animated.filter((a) => a.target.classList.contains(`logo-${name}`));

it("starts the drive on click and ignores clicks until it has finished", () => {
  click();
  expect(runs("train")).toHaveLength(1);
  click();
  expect(runs("train")).toHaveLength(1);
  runs("train")[0].animation.onfinish!();
  click();
  expect(runs("train")).toHaveLength(2);
});

it("only winks with reduced motion", () => {
  reducedMotion = true;
  click();
  expect(runs("wink")).toHaveLength(1);
  expect(runs("train")).toHaveLength(0);
});
