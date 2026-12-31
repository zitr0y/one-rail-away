import { useEffect, useRef, useState } from "react";
import { api, type SiteConfig } from "../lib/api";
import { bookingUrl, friendlyDateLabel, localDate, shiftDate } from "../lib/booking";
import { FLIXBUS_URL } from "../lib/bus";
import { bestTrip, isTrainLeg, type MaxTrains, type ShownEntry } from "../lib/geojson";
import { CHANGE_MINUTES, rhythmLabel } from "../lib/feeders";
import { changesLabel } from "../lib/planner";
import type { Destination, Journey, Station, TransferMode } from "../lib/types";
import FrequencyHeatStrip, { histogramForTrains, histogramRows } from "./FrequencyHeatStrip";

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

export function frequencyLabel(dest: Destination): string {
  const f = dest.frequency;
  if (!f) return `${dest.direct_per_day}× per day`;
  const availability = f.availability === "coverage_limited"
    ? `limited feed coverage · route found on ${f.available_days}/${f.sample_days} covered dates`
    : f.availability === "year_round"
    ? "available on every sampled date"
    : f.available_days > 0
    ? `limited service · found on ${f.available_days}/${f.sample_days} selected dates`
    : "not running in the selected service week";
  if (!f.direct_trips) return availability;
  const vehicles = dest.mode === "bus" ? "buses" : "trains";
  if (f.direct_days === f.sample_days && f.direct_per_active_day != null) {
    return `${f.direct_per_active_day} direct ${vehicles} per day · ${availability}`;
  }
  return `about ${f.weekly_direct_estimate ?? 0} direct ${vehicles} per week · ${availability}`;
}

function durationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h ? `${h} h` : ""}${h && m ? " " : ""}${m || !h ? `${m} min` : ""}`;
}

/** Where the ticket search starts and ends: the journey's own ends, or the hub
 *  next to a small station that can't be booked. */
function bookingEnds(
  journey: Journey, start: Station, destination: Station, stationsById: Map<string, Station>,
) {
  const trains = journey.legs.filter(isTrainLeg);
  const hub = (id: string, end: Station) =>
    trains.length > 1 && end.small && !end.small.bookable ? stationsById.get(id) ?? end : end;
  return {
    bookFrom: hub(trains[0]?.to, start),
    bookTo: hub(trains[trains.length - 1]?.from, destination),
  };
}

interface Props {
  origin: Station;
  destination: Station;
  dest: Destination;
  maxTrains: MaxTrains;
  maxMinutes: number;
  stationsById: Map<string, Station>;
  byBus?: boolean;
  busTrip?: ShownEntry | null; // the bus to compare the train with, perhaps to another stop in the city
  onByBus?: (byBus: boolean) => void;
}

export default function TripDetails(
  { origin, destination, dest, maxTrains, maxMinutes, stationsById, byBus, busTrip, onByBus }: Props,
) {
  const [bookingDate, setBookingDate] = useState(() => localDate(1));
  const dateInputRef = useRef<HTMLInputElement>(null);
  const today = localDate();

  useEffect(() => {
    setBookingDate(localDate(1));
  }, [origin.id, destination.id]);

  const [siteConfig, setSiteConfig] = useState<SiteConfig>({ affiliate_links: false });
  useEffect(() => {
    let live = true;
    api.getConfig().then((config) => { if (live) setSiteConfig(config); });
    return () => { live = false; };
  }, []);

  const openCalendar = () => {
    const input = dateInputRef.current;
    if (!input) return;
    try {
      input.showPicker();
    } catch {
      input.click();
    }
  };

  const trip = bestTrip(dest, maxTrains, maxMinutes, byBus);
  if (!trip) return <p className="hint">No trip within your limits. Allow more changes or a longer travel time.</p>;
  const journey = trip.j;
  const isBus = trip.d.mode === "bus";
  const rows = histogramRows(histogramForTrains(trip.d.histogram_by_trains, maxTrains));
  const byTrain = bestTrip({ ...dest, bus: undefined }, maxTrains, maxMinutes);
  // A city origin covers several stations: name the one this journey leaves from.
  const firstLeg = journey.legs[0];
  const startId = firstLeg?.type === "transfer" ? firstLeg.from_id : firstLeg?.from;
  const start = stationsById.get(startId) ?? origin;
  // Trainline doesn't know every small station; then book the long-distance part.
  const { bookFrom, bookTo } = bookingEnds(journey, start, destination, stationsById);
  const estimated = !isBus && (start.small || destination.small);
  const frequency = !rows && (trip.d.frequency || !estimated) ? frequencyLabel(trip.d) : null;
  return (
    <div className="trip-details">
      <h2>{start.name} → {destination.name}</h2>
      <p className="duration">{estimated && "about "}{durationLabel(journey.duration_min)} · {changesLabel(journey.trains)}{frequency && ` · ${frequency}`}</p>
      {byTrain && busTrip && (
        <div className="stop-toggle" role="group" aria-label="Train or bus">
          <button type="button" aria-pressed={!isBus} className={isBus ? "" : "active"}
                  onClick={() => onByBus?.(false)}>
            Train <small>{durationLabel(byTrain.j.duration_min)}</small>
          </button>
          <button type="button" aria-pressed={isBus} className={isBus ? "active" : ""}
                  onClick={() => onByBus?.(true)}>
            Bus{" "}
            <small>
              {durationLabel(busTrip.j.duration_min)}
              {busTrip.d.id !== dest.id && ` to ${stationsById.get(busTrip.d.id)?.name}`}
            </small>
          </button>
        </div>
      )}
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
      {rows && <FrequencyHeatStrip rows={rows} maxTrains={maxTrains} byBus={isBus} />}
      {estimated && (
        <p className="hint">
          {bookFrom === start && bookTo === destination
            ? "Regional times are estimates. Check the exact times when you book."
            : `Regional times are estimates. The search covers ${bookFrom.name} → ${bookTo.name}; buy the regional ticket separately.`}
        </p>
      )}
      {isBus ? (
        <a className="book" href={FLIXBUS_URL} target="_blank" rel="noopener noreferrer">
          Search on FlixBus
        </a>
      ) : (
        <>
          <div className="booking-date-picker">
            <input ref={dateInputRef} className="booking-date-native" type="date"
                   value={bookingDate} min={today} tabIndex={-1}
                   aria-label="Travel date" onChange={(event) => {
                     const date = event.target.value; // "" when the picker's Clear is used
                     if (date) setBookingDate(date < today ? today : date);
                   }} />
            <button type="button" className="booking-date-step" aria-label="Previous day"
                    disabled={bookingDate <= today}
                    onClick={() => setBookingDate(shiftDate(bookingDate, -1))}>‹</button>
            <button type="button" className="booking-date-current" onClick={openCalendar}
                    aria-label={`Choose travel date, ${friendlyDateLabel(bookingDate, today)}`}>
              {friendlyDateLabel(bookingDate, today)}
            </button>
            <button type="button" className="booking-date-step" aria-label="Next day"
                    onClick={() => setBookingDate(shiftDate(bookingDate, 1))}>›</button>
          </div>
          <a className="book" href={bookingUrl(bookFrom.id, bookTo.id, bookingDate)}
             target="_blank" rel="noopener noreferrer">
            Search on {siteConfig.booking_partner ?? "Trainline"}
          </a>
          {siteConfig.affiliate_links && (
            <a className="affiliate-note" href="/legal.html#affiliate-links">Affiliate link</a>
          )}
        </>
      )}
    </div>
  );
}
