import { useEffect, useId, useRef, useState } from "react";
import { api } from "../lib/api";
import { DATA_CREDIT, DATA_SOURCES_URL, IN_USE, WANTED_COUNTRIES, WANTED_OPERATORS } from "./aboutContent";

interface Props { onClose: () => void }

export default function AboutDialog({ onClose }: Props) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const [timetableDate, setTimetableDate] = useState("");
  useEffect(() => {
    api.getMeta()
      .then((meta) => setTimetableDate(new Date(meta.computed_at).toLocaleDateString("en-GB", {
        day: "numeric", month: "long", year: "numeric",
      })))
      .catch(console.error); // the dialog simply shows no date
  }, []);

  useEffect(() => {
    closeRef.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (e.key !== "Tab") return;
      // Keep focus inside the dialog: wrap at both ends.
      const panel = panelRef.current!;
      const items = [...panel.querySelectorAll<HTMLElement>("a[href], button")];
      const edge = e.shiftKey ? items[0] : items.at(-1);
      if (document.activeElement === edge || !panel.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div className="about-backdrop" onClick={onClose}>
      <div ref={panelRef} className="about-panel" role="dialog" aria-modal="true" aria-labelledby={titleId}
           onClick={(e) => e.stopPropagation()}>
        <div className="about-head">
          <h2 id={titleId}>About onestopeurope</h2>
          <button ref={closeRef} type="button" className="about-close" aria-label="Close"
                  onClick={onClose}>×</button>
        </div>

        <h3>Why this map exists</h3>
        <p>Flying is often the default for trips in Europe, mostly because it’s hard to see
          what’s possible by train. onestopeurope shows, from any station, everywhere you can
          reach by train — and how many changes it takes. It starts with <strong>nonstop</strong>{" "}
          trains, because a journey without changes is the one people actually enjoy taking.</p>

        <h3>How to read it</h3>
        <p>Pick a starting station. Lines show the routes, colours show the travel time,
          stars mark capitals.{" "}
          <strong>Nonstop</strong> means you stay on one train, <strong>One stop</strong> that
          you change trains once, <strong>Two stops</strong> twice. Tap a destination for example
          trains, how often they run, and a link to book.</p>
        <p>To share a trip, copy the address of the page.</p>

        <h3>Data</h3>
        {timetableDate && <p><strong>Timetables as of {timetableDate}.</strong></p>}
        <p><strong>Timetables from:</strong>{" "}
          {IN_USE.map((s) => `${s.operator} (${s.country})`).join(", ")}.
          {" "}{DATA_CREDIT}.</p>
        <p><strong>Not covered yet.</strong> No feed of their own: {WANTED_COUNTRIES.join(", ")}{" "}
          — trains <em>into</em> them show up, journeys <em>from</em> them don’t. Missing
          operators: {WANTED_OPERATORS.map((o) => `${o.operator} (${o.where})`).join(", ")}.</p>
        <p>Know an open timetable feed for one of these?{" "}
          <a href="/legal.html">Get in touch</a>. Full, current list:{" "}
          <a href={DATA_SOURCES_URL} target="_blank" rel="noopener noreferrer">data sources</a>.</p>

        <p className="about-foot">
          <a href="/legal.html">Legal notice</a> · <a href="/privacy.html">Privacy</a> ·
          Built by Aaron Bussche as a free side project.
        </p>
      </div>
    </div>
  );
}
