import type { MaxTrains } from "../lib/geojson";

const OPTIONS: { value: MaxTrains; label: string; changes: string }[] = [
  { value: 1, label: "Nonstop", changes: "no change" },
  { value: 2, label: "One stop", changes: "up to 1 change" },
  { value: 3, label: "Two stops", changes: "up to 2 changes" },
];

export default function StopToggle(props: { value: MaxTrains; onChange: (v: MaxTrains) => void }) {
  return (
    <div className="stop-toggle" role="group" aria-label="Maximum trains">
      {OPTIONS.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === props.value}
                className={o.value === props.value ? "active" : ""}
                onClick={() => props.onChange(o.value)}>
          {o.label} <small>{o.changes}</small>
        </button>
      ))}
    </div>
  );
}
