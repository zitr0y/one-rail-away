import { bookingLink, friendlyDateLabel, localDate } from "../lib/booking";
import type { ShownEntry } from "../lib/geojson";
import { changesLabel, durationLabel } from "../lib/planner";
import { journeyStart } from "../lib/trip";
import type { Station } from "../lib/types";
import { useSiteConfig } from "../lib/useSiteConfig";
import JourneyLegs from "./JourneyLegs";

/** A journey of the trip. Without nights it is the last one: no train we know leaves from its end. */
export interface TripRow { start: Station; destination: Station; trip: ShownEntry; date: string; nights?: number }

interface Props {
  rows: TripRow[];
  stationsById: Map<string, Station>;
  onStartDate: (date: string) => void;
  onNights: (index: number, nights: number) => void;
  onRemove: (index: number) => void;
  onShare: () => void;
  onEndTrip: () => void;
}

/** "My trip": every journey with its date and ticket search, and the nights between them. */
export default function TripList(props: Props) {
  const { rows, stationsById } = props;
  const siteConfig = useSiteConfig();
  const minutes = rows.reduce((sum, { trip }) => sum + trip.j.duration_min, 0);
  return (
    <section className="trip-list" aria-label="My trip">
      <header>
        <h2>My trip</h2>
        {rows.length > 0 && (
          <label>Start <input type="date" value={rows[0].date} min={localDate()} onChange={(event) => {
            const date = event.target.value; // "" when the picker's Clear is used
            if (date) props.onStartDate(date < localDate() ? localDate() : date);
          }} /></label>
        )}
      </header>
      <ol>
        {rows.map(({ start, destination, trip, date, nights }, i) => {
          const from = journeyStart(trip.j, stationsById) ?? start;
          return (
            <li key={i}>
              <div className="trip-row">
                <button type="button" className="trip-remove" onClick={() => props.onRemove(i)}
                        aria-label={`Remove ${from.name} to ${destination.name}`}>−</button>
                <details>
                  <summary>
                    <strong>{from.name} → {destination.name}</strong>
                    <span>{friendlyDateLabel(date)} · {durationLabel(trip.j.duration_min)} · {changesLabel(trip.j.trains)}{trip.d.mode === "bus" && " by bus"} <span aria-hidden="true">▾</span></span>
                  </summary>
                  <JourneyLegs journey={trip.j} stationsById={stationsById} />
                </details>
                <a className="trip-book" target="_blank" rel="noopener noreferrer"
                   aria-label={`Book ${from.name} to ${destination.name}`}
                   href={bookingLink(trip, from, destination, stationsById, date)}>Book</a>
              </div>
              {nights !== undefined && i < rows.length - 1 && (
                <div className="trip-nights">
                  <select aria-label={`Nights in ${destination.name}`} value={nights}
                          onChange={(event) => props.onNights(i, Number(event.target.value))}>
                    {Array.from({ length: Math.max(15, nights + 1) }, (_, n) => (
                      <option key={n} value={n}>{n === 0 ? "same day" : `${n} ${n === 1 ? "night" : "nights"}`}</option>
                    ))}
                  </select>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <p className="hint">
        {rows.length === 0
          ? "Pick where you start and where you go first. Every place you pick becomes the next stop."
          : rows[rows.length - 1].nights === undefined
          ? "We know no trains from here, so the trip ends here."
          : "Where next? Pick it on the map or type it above."}
      </p>
      <div className="trip-actions">
        {rows.length > 0 && <button type="button" onClick={props.onShare}>Share</button>}
        <button type="button" onClick={props.onEndTrip}>Close trip</button>
      </div>
      {rows.length > 0 && (
        <p className="trip-note">
          {durationLabel(minutes)} of travel in total. Times are typical; the ticket site has those for your date.
          With an Interrail pass some trains need a{" "}
          <a href="https://www.interrail.com/en/book-reservations" target="_blank" rel="noopener noreferrer">seat reservation</a>.
          {siteConfig.affiliate_links && <>{" "}<a href="/legal.html#affiliate-links">Booking links are affiliate links.</a></>}
        </p>
      )}
    </section>
  );
}
