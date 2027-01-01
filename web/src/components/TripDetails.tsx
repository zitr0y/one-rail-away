import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { bookingEnds, bookingLink, localDate } from "../lib/booking";
import { bestTrip, type MaxTrains, type ShownEntry } from "../lib/geojson";
import { changesLabel, durationLabel } from "../lib/planner";
import { journeyStart } from "../lib/trip";
import type { Destination, JourneyDetails, Station } from "../lib/types";
import { useSiteConfig } from "../lib/useSiteConfig";
import DatePicker from "./DatePicker";
import JourneyLegs from "./JourneyLegs";
import FrequencyHeatStrip, { histogramForTrains, histogramRows } from "./FrequencyHeatStrip";

export function frequencyLabel(dest: Destination): string {
  const f = dest.frequency!;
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

/** How often the trains of a journey run. Null while loading and where it is not known. */
function useDetails(from: string, to: string, wanted: boolean): JourneyDetails | null {
  const [loaded, setLoaded] = useState<{ key: string; details: JourneyDetails } | null>(null);
  const key = `${from}>${to}`;
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    api.getDetails(from, to)
      .then((details) => { if (live) setLoaded({ key: `${from}>${to}`, details }); })
      .catch((error) => console.error(error)); // the journey is complete without it
    return () => { live = false; };
  }, [from, to, wanted]);
  return loaded?.key === key ? loaded.details : null;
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
  date: string;
  onDate: (date: string) => void;
}

export default function TripDetails(
  { origin, destination, dest, maxTrains, maxMinutes, stationsById, byBus, busTrip, onByBus, date, onDate }: Props,
) {
  const siteConfig = useSiteConfig();
  const trip = bestTrip(dest, maxTrains, maxMinutes, byBus);
  // A city origin covers several stations: name the one this journey leaves from.
  const start = (trip && journeyStart(trip.j, stationsById)) ?? origin;
  const byTrainOnly = trip !== null && trip.d.mode !== "bus" && !start.small && !destination.small;
  const details = useDetails(start.id, trip?.d.id ?? "", byTrainOnly);
  if (!trip) return <p className="hint">No trip within your limits. Allow more changes or a longer travel time.</p>;
  const journey = trip.j;
  const isBus = trip.d.mode === "bus";
  const runs: Destination = { ...trip.d, ...details };
  const rows = histogramRows(histogramForTrains(runs.histogram_by_trains, maxTrains));
  const byTrain = bestTrip({ ...dest, bus: undefined }, maxTrains, maxMinutes);
  // Trainline doesn't know every small station; then book the long-distance part.
  const { bookFrom, bookTo } = bookingEnds(journey, start, destination, stationsById);
  const estimated = !isBus && (start.small || destination.small);
  const frequency = !rows && runs.frequency ? frequencyLabel(runs) : null;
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
      <JourneyLegs journey={journey} stationsById={stationsById} />
      {rows && <FrequencyHeatStrip rows={rows} maxTrains={maxTrains} byBus={isBus} />}
      {estimated && (
        <p className="hint">
          {bookFrom === start && bookTo === destination
            ? "Regional times are estimates. Check the exact times when you book."
            : `Regional times are estimates. The search covers ${bookFrom.name} → ${bookTo.name}; buy the regional ticket separately.`}
        </p>
      )}
      {isBus ? (
        <a className="book" href={bookingLink(trip, start, destination, stationsById, date)} target="_blank" rel="noopener noreferrer">
          Search on FlixBus
        </a>
      ) : (
        <>
          <DatePicker date={date} min={localDate()} onChange={onDate} />
          <a className="book" href={bookingLink(trip, start, destination, stationsById, date)}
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
