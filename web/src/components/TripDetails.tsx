import { useEffect, useRef, useState } from "react";
import { api, type SiteConfig } from "../lib/api";
import { bookingUrl, friendlyDateLabel, localDate, shiftDate } from "../lib/booking";
import { bestJourney, type MaxTrains } from "../lib/geojson";
import { changesLabel } from "../lib/planner";
import type { Destination, Station, TransferMode } from "../lib/types";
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
  if (f.direct_days === f.sample_days && f.direct_per_active_day != null) {
    return `${f.direct_per_active_day} direct trains per day · ${availability}`;
  }
  return `about ${f.weekly_direct_estimate ?? 0} direct trains per week · ${availability}`;
}

interface Props {
  origin: Station;
  destination: Station;
  dest: Destination;
  maxTrains: MaxTrains;
  maxMinutes: number;
  stationsById: Map<string, Station>;
}

export default function TripDetails(
  { origin, destination, dest, maxTrains, maxMinutes, stationsById }: Props,
) {
  const [bookingDate, setBookingDate] = useState(() => localDate(1));
  const dateInputRef = useRef<HTMLInputElement>(null);
  const today = localDate();
  const rows = histogramRows(histogramForTrains(dest.histogram_by_trains, maxTrains));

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

  const journey = bestJourney(dest, maxTrains, maxMinutes);
  if (!journey) return <p className="hint">No trip within your limits. Allow more changes or a longer travel time.</p>;
  // A city origin covers several stations: name the one this journey leaves from.
  const firstLeg = journey.legs[0];
  const startId = firstLeg?.type === "transfer" ? firstLeg.from_id : firstLeg?.from;
  const start = stationsById.get(startId) ?? origin;
  const h = Math.floor(journey.duration_min / 60);
  const m = journey.duration_min % 60;
  return (
    <div className="trip-details">
      <h2>{start.name} → {destination.name}</h2>
      <p className="duration">{h} h {m ? `${m} min` : ""} · {changesLabel(journey.trains)}{!rows && ` · ${frequencyLabel(dest)}`}</p>
      <ol className="legs">
        {journey.legs.map((leg) => leg.type === "transfer" ? (
          <li className="transfer-leg" key={`transfer-${leg.from_id}-${leg.to_id}`}>
            <span className="transfer-icon" aria-hidden="true">{transferModeIcon(leg.mode)}</span>
            {" "}~{leg.minutes} min {leg.mode} to{" "}
            {stationsById.get(leg.to_id)?.name ?? leg.to_id}
          </li>
        ) : (
          <li key={`${leg.train}-${leg.to}`}>
            <strong>{leg.train}</strong> {stationsById.get(leg.from)?.name ?? leg.from}
            {" → "} {stationsById.get(leg.to)?.name ?? leg.to}
          </li>
        ))}
      </ol>
      {rows && <FrequencyHeatStrip rows={rows} maxTrains={maxTrains} />}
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
      <a className="book" href={bookingUrl(start.id, destination.id, bookingDate)}
         target="_blank" rel="noopener noreferrer">
        Search on {siteConfig.booking_partner ?? "Trainline"}
      </a>
      {siteConfig.affiliate_links && (
        <a className="affiliate-note" href="/legal.html#affiliate-links">Affiliate link</a>
      )}
    </div>
  );
}
