import { FLIXBUS_URL } from "./bus";
import { isTrainLeg, type ShownEntry } from "./geojson";
import type { Journey, Station } from "./types";

export function localDate(offsetDays = 0, now = new Date()): string {
  const date = new Date(now);
  date.setDate(date.getDate() + offsetDays);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateStamp(date: string): number {
  const [year, month, day] = date.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

export function shiftDate(date: string, offsetDays: number): string {
  return localDate(offsetDays, new Date(`${date}T12:00:00`));
}

export function friendlyDateLabel(date: string, today = localDate()): string {
  const difference = (dateStamp(date) - dateStamp(today)) / (24 * 60 * 60 * 1000);
  if (difference === 0) return "Today";
  if (difference === 1) return "Tomorrow";
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" })
    .format(new Date(`${date}T12:00:00`)).replace(",", "");
}

// The server resolves our station ids to Trainline ids and redirects to the
// search results (or the Trainline homepage when it can't). See /api/book.
export function bookingUrl(fromId: string, toId: string, date: string): string {
  return `/api/book?${new URLSearchParams({ from: fromId, to: toId, date })}`;
}

/** Where the ticket search starts and ends: the journey's own ends, or the hub
 *  next to a small station that can't be booked. */
export function bookingEnds(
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

/** The ticket search for a journey. FlixBus has no links to a single route. */
export function bookingLink(
  { d, j }: ShownEntry, start: Station, destination: Station, stationsById: Map<string, Station>, date: string,
): string {
  if (d.mode === "bus") return FLIXBUS_URL;
  const { bookFrom, bookTo } = bookingEnds(j, start, destination, stationsById);
  return bookingUrl(bookFrom.id, bookTo.id, date);
}
