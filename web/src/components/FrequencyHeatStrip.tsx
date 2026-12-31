import { Fragment, type CSSProperties } from "react";
import type { MaxTrains } from "../lib/geojson";
import type { HistogramByTrains, HourlyHistogram } from "../lib/types";

const DAYPARTS = [
  { name: "morning", label: "Morning", start: 0, end: 12 },
  { name: "afternoon", label: "Afternoon", start: 12, end: 18 },
  { name: "evening", label: "Evening", start: 18, end: 24 },
] as const;
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const COUNTED: Record<MaxTrains, string> = {
  1: "direct trains",
  2: "connections (up to 1 change)",
  3: "connections (up to 2 changes)",
};

/** The histogram for a trains filter: the highest tier present at or below it. */
export function histogramForTrains(
  byTrains: HistogramByTrains | undefined, maxTrains: MaxTrains,
): HourlyHistogram | undefined {
  for (let tier = maxTrains; tier >= 1; tier--) {
    const histogram = byTrains?.[String(tier) as keyof HistogramByTrains];
    if (histogram) return histogram;
  }
  return undefined;
}

export interface HistogramRow {
  weekday: string;
  dayparts: number[];
}

/** One row per weekday. Every feed is sampled for one week of its own, so the
 *  dates can span several weeks: adding up equal weekdays gives a full week. */
export function histogramRows(histogram: HourlyHistogram | undefined): HistogramRow[] | null {
  if (!histogram) return null;
  const entries = Object.entries(histogram);
  if (!entries.length || entries.some(([, bins]) => !Array.isArray(bins) || bins.length !== 24
    || bins.some((count) => !Number.isFinite(count) || count < 0))) return null;
  return WEEKDAYS.flatMap((weekday, index) => {
    const days = entries
      .filter(([date]) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7 === index)
      .map(([, bins]) => bins);
    if (!days.length) return [];
    return [{
      weekday,
      dayparts: DAYPARTS.map(({ start, end }) => days.flatMap((bins) => bins.slice(start, end))
        .reduce((total, count) => total + count, 0)),
    }];
  });
}

/** Faint daypart glyphs: sunrise, sun, crescent moon. Stroke follows text color. */
function DaypartIcon({ part }: { part: (typeof DAYPARTS)[number]["name"] }) {
  const shared = {
    className: "frequency-daypart-icon",
    viewBox: "0 0 16 16",
    "aria-hidden": true,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round",
  } as const;
  if (part === "morning") {
    return (
      <svg {...shared}>
        <path d="M4.5 11a3.5 3.5 0 0 1 7 0" />
        <line x1="1.5" y1="11" x2="14.5" y2="11" />
        <line x1="8" y1="2.5" x2="8" y2="4.5" />
        <line x1="3.4" y1="5.4" x2="4.8" y2="6.8" />
        <line x1="12.6" y1="5.4" x2="11.2" y2="6.8" />
      </svg>
    );
  }
  if (part === "afternoon") {
    return (
      <svg {...shared}>
        <circle cx="8" cy="8" r="3" />
        <line x1="8" y1="1.5" x2="8" y2="3" />
        <line x1="8" y1="13" x2="8" y2="14.5" />
        <line x1="1.5" y1="8" x2="3" y2="8" />
        <line x1="13" y1="8" x2="14.5" y2="8" />
        <line x1="3.4" y1="3.4" x2="4.5" y2="4.5" />
        <line x1="11.5" y1="11.5" x2="12.6" y2="12.6" />
        <line x1="3.4" y1="12.6" x2="4.5" y2="11.5" />
        <line x1="11.5" y1="4.5" x2="12.6" y2="3.4" />
      </svg>
    );
  }
  return (
    <svg {...shared}>
      <path d="M12.9 9.7A5.4 5.4 0 1 1 6.3 3.1a4.3 4.3 0 0 0 6.6 6.6Z" />
    </svg>
  );
}

interface Props {
  rows: HistogramRow[];
  maxTrains: MaxTrains;
  byBus?: boolean;
}

export default function FrequencyHeatStrip({ rows, maxTrains, byBus }: Props) {
  const counted = byBus && maxTrains === 1 ? "direct buses" : COUNTED[maxTrains];
  const maximum = Math.max(...rows.flatMap((row) => row.dayparts));
  return (
    <>
      <h3>How often it runs</h3>
      <div className="frequency-heat-strip">
        <span className="frequency-heat-grid"
              style={{ "--heat-days": rows.length } as CSSProperties}>
          <span className="frequency-heat-corner" aria-hidden="true" />
          {rows.map((row) => (
            <span className="frequency-heat-day" key={row.weekday}>{row.weekday}</span>
          ))}
          {DAYPARTS.map((daypart, index) => (
            <Fragment key={daypart.name}>
              <span className="frequency-heat-daypart" title={daypart.label}
                    role="img" aria-label={daypart.label}>
                <DaypartIcon part={daypart.name} />
                <span className="frequency-daypart-word" aria-hidden="true">{daypart.label}</span>
              </span>
              {rows.map((row) => {
                const count = row.dayparts[index];
                const level = count === 0 ? 0 : Math.max(1, Math.ceil(count / maximum * 4));
                const detail = `${row.weekday} ${daypart.name}: ${count} ${counted}`;
                return <span className={`frequency-heat-cell frequency-heat-level-${level}`}
                             title={detail} role="img" aria-label={detail} key={row.weekday} />;
              })}
            </Fragment>
          ))}
        </span>
        <span className="frequency-heat-legend">
          <span className="frequency-heat-legend-count">0</span>
          {[0, 1, 2, 3, 4].map((level) => (
            <span className={`frequency-heat-swatch frequency-heat-level-${level}`}
                  aria-hidden="true" key={level} />
          ))}
          <span className="frequency-heat-legend-count">{maximum}</span>
          <span className="frequency-heat-legend-caption">{counted}</span>
        </span>
      </div>
      <p className="frequency-heat-note">From one sample week. Check times before booking.</p>
    </>
  );
}
