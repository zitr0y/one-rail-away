import { useRef, type RefObject } from "react";
import headerLogo from "../assets/header-logo.svg?raw";
import type { Theme } from "../lib/theme";

interface HeaderProps {
  theme: Theme;
  onToggleTheme: () => void;
  aboutButtonRef: RefObject<HTMLButtonElement | null>;
  onOpenAbout: () => void;
}

const WINK_MS = 600;
const DRIVE_MS = 3800;
// Logo geometry in SVG units (header-logo.svg).
const TRAIN_LEFT = 34;
const TRAIN_RIGHT = 162;
const RAIL_LENGTH = 473;

/** Winks, then drives the logo train out to the right and back in from the left.
 *  Returns the animation that ends last. */
function driveTrain(logo: HTMLElement): Animation {
  const part = (name: string) => logo.querySelector<SVGElement>(`.logo-${name}`)!;
  part("eye").animate({ opacity: [1, 0, 0, 1] }, WINK_MS);
  const wink = part("wink").animate({ opacity: [0, 1, 1, 0] }, WINK_MS);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return wink;

  // Distances from the logo to both page edges, in SVG units.
  const svg = logo.querySelector("svg")!;
  const box = svg.getBoundingClientRect();
  const unitsPerPx = svg.viewBox.baseVal.width / box.width;
  const toLeft = box.left * unitsPerPx;
  const toRight = (document.documentElement.clientWidth - box.left) * unitsPerPx;

  const railAtRest = "translateX(0) scaleX(1)";
  const railToRight = `translateX(0) scaleX(${toRight / RAIL_LENGTH})`;
  const railFull = `translateX(${-toLeft}px) scaleX(${(toLeft + toRight) / RAIL_LENGTH})`;
  part("rail").animate([
    { transform: railAtRest, offset: 0 },
    { transform: railAtRest, offset: 0.12 },
    { transform: railToRight, offset: 0.35 },
    { transform: railToRight, offset: 0.62 },
    { transform: railFull, offset: 0.67 },
    { transform: railFull, offset: 0.85 },
    { transform: railAtRest, offset: 1 },
  ], DRIVE_MS);
  return part("train").animate([
    { transform: "translateX(0)", offset: 0 },
    { transform: "translateX(0)", offset: 0.15, easing: "ease-in" },
    { transform: `translateX(${toRight - TRAIN_LEFT}px)`, offset: 0.62, easing: "step-end" },
    { transform: `translateX(${-toLeft - TRAIN_RIGHT}px)`, offset: 0.67, easing: "ease-out" },
    { transform: "translateX(0)", offset: 1 },
  ], DRIVE_MS);
}

export default function Header({ theme, onToggleTheme, aboutButtonRef, onOpenAbout }: HeaderProps) {
  const logoRef = useRef<HTMLSpanElement>(null);
  const driving = useRef(false);

  function onTrainClick() {
    if (driving.current) return;
    driving.current = true;
    driveTrain(logoRef.current!).onfinish = () => { driving.current = false; };
  }

  return (
    <header className="header-bar">
      {/* Brand lockup — edit web/src/assets/header-logo.svg in Inkscape; it is
          inlined here (Vite ?raw) so the wordmark uses the page's Barlow font. */}
      <span className="header-logo">
        <span ref={logoRef} role="img" aria-label="onestopeurope"
              dangerouslySetInnerHTML={{ __html: headerLogo }} />
        <button type="button" className="train-button" aria-label="Make the train drive"
                onClick={onTrainClick} />
      </span>
      <span className="header-tagline">See where trains take you: nonstop, or with one or two changes</span>
      <button ref={aboutButtonRef} type="button" className="about-toggle"
              aria-label="About & legal" title="About & legal" aria-haspopup="dialog"
              onClick={onOpenAbout}>?</button>
      <button className="theme-toggle" onClick={onToggleTheme}
              aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}>
        {theme === "light" ? "🌙" : "☀️"}
      </button>
    </header>
  );
}
