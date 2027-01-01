import { bookingLink, friendlyDateLabel, localDate } from "../lib/booking";
import type { ShownEntry } from "../lib/geojson";
import { changesLabel, durationLabel } from "../lib/planner";
import { journeyStart } from "../lib/trip";
import type { Station } from "../lib/types";
import { useSiteConfig } from "../lib/useSiteConfig";
import DatePicker from "./DatePicker";
import JourneyLegs from "./JourneyLegs";

/** A journey of the trip; the one being picked right now has no nights yet. */
export interface TripRow { start: Station; destination: Station; trip: ShownEntry; date: string; nights?: number }

interface Props {
  rows: TripRow[];
  stationsById: Map<string, Station>;
  onStartDate: (date: string) => void;
  onNights: (index: number, nights: number) => void;
  onRemoveLast: () => void;
  onShare: () => void;
  onStartOver: () => void;
}

export function tripSummary(rows: { trip: ShownEntry }[]): string {
  const minutes = rows.reduce((sum, { trip }) => sum + trip.j.duration_min, 0);
  return `${rows.length} ${rows.length === 1 ? "journey" : "journeys"} · ${durationLabel(minutes)} travel`;
}

export default function TripList(props: Props) {
  const { rows, stationsById } = props;
  const siteConfig = useSiteConfig();
  return (
    <section className="trip-list" aria-label="My trip">
      <h2>My trip <small>{tripSummary(rows)}</small></h2>
      <DatePicker date={rows[0].date} min={localDate()} onChange={props.onStartDate} />
      <ol>
        {rows.map(({ start, destination, trip, date, nights }, i) => {
          const from = journeyStart(trip.j, stationsById) ?? start;
          return (
            <li key={i}>
              <div className="trip-row">
                <div>
                  <span className="trip-date">{friendlyDateLabel(date)}</span>
                  <strong>{from.name} → {destination.name}</strong>
                  <details>
                    <summary>{durationLabel(trip.j.duration_min)} · {changesLabel(trip.j.trains)}{trip.d.mode === "bus" && " by bus"}</summary>
                    <JourneyLegs journey={trip.j} stationsById={stationsById} />
                  </details>
                </div>
                <a className="trip-book" target="_blank" rel="noopener noreferrer"
                   aria-label={`Book ${from.name} to ${destination.name}`}
                   href={bookingLink(trip, from, destination, stationsById, date)}>Book</a>
                {i === rows.length - 1 && (
                  <button type="button" className="trip-remove" onClick={props.onRemoveLast}
                          aria-label={`Remove ${from.name} to ${destination.name}`}>×</button>
                )}
              </div>
              {nights !== undefined && (
                <div className="trip-nights">
                  <button type="button" aria-label={`Fewer nights in ${destination.name}`} disabled={nights === 0}
                          onClick={() => props.onNights(i, nights - 1)}>−</button>
                  <span>{nights === 0 ? "same day" : `${nights} ${nights === 1 ? "night" : "nights"}`}</span>
                  <button type="button" aria-label={`More nights in ${destination.name}`}
                          onClick={() => props.onNights(i, nights + 1)}>+</button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <div className="trip-actions">
        <button type="button" onClick={props.onShare}>Share trip</button>
        <button type="button" onClick={props.onStartOver}>Start over</button>
      </div>
      <p className="hint">
        Times are typical ones; the ticket site has those for your date. With an Interrail pass some trains need a{" "}
        <a href="https://www.interrail.com/en/book-reservations" target="_blank" rel="noopener noreferrer">seat reservation</a>{" "}
        instead of a ticket.
        {siteConfig.affiliate_links && <>{" "}<a href="/legal.html#affiliate-links">Booking links are affiliate links.</a></>}
      </p>
    </section>
  );
}
