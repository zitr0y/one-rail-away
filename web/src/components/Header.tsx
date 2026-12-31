import type { RefObject } from "react";
import headerLogo from "../assets/header-logo.svg?raw";
import type { Theme } from "../lib/theme";

interface HeaderProps {
  theme: Theme;
  onToggleTheme: () => void;
  aboutButtonRef: RefObject<HTMLButtonElement | null>;
  onOpenAbout: () => void;
}

export default function Header({ theme, onToggleTheme, aboutButtonRef, onOpenAbout }: HeaderProps) {
  return (
    <header className="header-bar">
      {/* Brand lockup — edit web/src/assets/header-logo.svg in Inkscape; it is
          inlined here (Vite ?raw) so the wordmark uses the page's Barlow font. */}
      <span className="header-logo" role="img" aria-label="onestopeurope"
            dangerouslySetInnerHTML={{ __html: headerLogo }} />
      <span className="header-tagline">nonstopeurope with onestopeurope</span>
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
