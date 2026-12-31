import { BUCKET_COLORS } from "../lib/colors";
import type { Theme } from "../lib/theme";

// The slider doubles as the color legend: its track carries the bucket gradient,
// so travel-time → color is read directly off the control. It caps at 16 h; the
// top position means "max" (no upper limit) so the long-tail >10 h purple can't
// dominate the scale.
const MIN = 60; // 1 h
export const TIME_MAX = 960; // 16 h; value >= TIME_MAX means "max" (unlimited)
const SPAN = TIME_MAX - MIN;

// Bucket boundaries in minutes, matching timeBucket() in geojson.ts (180/360/600).
const BOUNDS = [180, 360, 600];
const pct = (m: number) => Math.round(((m - MIN) / SPAN) * 1000) / 10;
const gradient = (colors: readonly string[]) =>
  `linear-gradient(90deg,` +
  ` ${colors[0]} 0 ${pct(BOUNDS[0])}%,` +
  ` ${colors[1]} ${pct(BOUNDS[0])}% ${pct(BOUNDS[1])}%,` +
  ` ${colors[2]} ${pct(BOUNDS[1])}% ${pct(BOUNDS[2])}%,` +
  ` ${colors[3]} ${pct(BOUNDS[2])}% 100%)`;

export default function TimeSlider(props: {
  value: number; theme: Theme; onChange: (v: number) => void;
}) {
  const atMax = props.value >= TIME_MAX;
  const label = atMax ? "any" : `up to ${Math.round(props.value / 60)} h`;
  return (
    <label className="time-slider">
      <span>Travel time: <strong>{label}</strong></span>
      <input type="range" aria-valuetext={label} min={MIN} max={TIME_MAX} step={60}
             value={Math.min(props.value, TIME_MAX)}
             onChange={(e) => props.onChange(Number(e.target.value))}
             style={{ background: gradient(BUCKET_COLORS[props.theme]) }} />
      <span className="time-scale" aria-hidden="true">
        <span>1 h</span>
        {BOUNDS.map((m) => <span key={m} style={{ left: `${pct(m)}%` }}>{m / 60} h</span>)}
        <span>any</span>
      </span>
      <span className="time-legend">Lines and dots on the map use these colours.</span>
    </label>
  );
}
