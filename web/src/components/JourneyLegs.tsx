import { CHANGE_MINUTES, rhythmLabel } from "../lib/feeders";
import type { Journey, Station, TransferMode } from "../lib/types";

const TRANSFER_MODE_ICONS: Record<TransferMode, string> = {
  walk: "🚶",
  metro: "🚇",
  tram: "🚋",
  cercanias: "🚆",
  rer: "🚆",
  "train-shuttle": "🚆",
  bus: "🚌",
};

export function transferModeIcon(mode: TransferMode): string {
  return TRANSFER_MODE_ICONS[mode];
}

/** The trains, buses and walks of a journey, one line each. */
export default function JourneyLegs(
  { journey, stationsById }: { journey: Journey; stationsById: Map<string, Station> },
) {
  return (
    <ol className="legs">
      {journey.legs.map((leg, i) => leg.type === "transfer" ? (
        <li className="transfer-leg" key={`transfer-${leg.from_id}-${leg.to_id}`}>
          <span className="transfer-icon" aria-hidden="true">{transferModeIcon(leg.mode)}</span>
          {" "}~{leg.minutes} min {leg.mode} to{" "}
          {stationsById.get(leg.to_id)?.name ?? leg.to_id}
        </li>
      ) : (
        <li key={`${leg.train}-${leg.to}`}>
          {leg.mode === "bus" && <span aria-hidden="true">🚌 </span>}
          <strong>{leg.train}</strong> {stationsById.get(leg.from)?.name ?? leg.from}
          {" → "} {stationsById.get(leg.to)?.name ?? leg.to}
          {leg.estimate && (
            <span className="leg-estimate">
              about {leg.estimate.minutes} min by regional train {leg.train},{" "}
              {rhythmLabel(leg.estimate.perDay)}
              {journey.legs.length > 1 && `, plus ${CHANGE_MINUTES} min to ${i === 0 ? "change" : "reach it"}`}
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}
