export interface Station {
  id: string; name: string; lat: number; lon: number; country: string; has_reach: boolean;
  n_dest?: number; n_routes?: number; is_capital?: boolean;
  small?: SmallStation; // only on stations from feeders.json
  min_zoom?: number; // the map shows it from this zoom level on
  only_bus?: boolean; // buses but no trains start here
  hub?: boolean; // one of the big cities joined by tracks on the start map
}
/** A regional line between a small station and a main one ("hub"). */
export interface Ride { hub: string; minutes: number; perDay: number; line: string }
export interface SmallStation { out: Ride[]; in: Ride[]; bookable: boolean }
/** /api/feeders. A ride is [position in hubs, minutes, trains per weekday, position in lines]. */
export interface FeederFile {
  hubs: string[]; lines: string[];
  stations: {
    id: string; name: string; lat: number; lon: number; bookable: boolean;
    out: number[][]; in: number[][];
  }[];
}
/** /api/bus/stations. shared_ids are train stations with a bus stop of their own;
 *  walks link the other bus stops to the nearest train station. */
export interface BusFile {
  stations: Station[]; shared_ids: string[];
  walks: { bus_id: string; train_id: string; minutes: number }[];
}
export type TransferMode =
  | "walk" | "metro" | "tram" | "cercanias" | "rer" | "train-shuttle" | "bus";
export interface Leg {
  type?: never;
  train: string; dep: string; arr: string; from: string; to: string; via?: string[] | null;
  estimate?: { minutes: number; perDay: number }; // a regional train without exact times
  mode?: "bus"; // absent on trains
}
export interface TransferLeg {
  type: "transfer";
  mode: TransferMode;
  minutes: number;
  from_id: string;
  to_id: string;
}
export type JourneyLeg = Leg | TransferLeg;
export interface Journey { trains: number; duration_min: number; legs: JourneyLeg[] }
export interface Frequency {
  requested_sample_days?: number; sample_days: number; available_days: number; direct_days: number; direct_trips: number;
  direct_per_active_day?: number | null; weekly_direct_estimate?: number | null;
  availability: "year_round" | "limited" | "coverage_limited"; active_months: string[];
}
export type HourlyHistogram = Record<string, number[]>;
/** Keyed by max trains; a tier equal to the one below is omitted (fall back downwards). */
export type HistogramByTrains = Partial<Record<"1" | "2" | "3", HourlyHistogram>>;
export interface Destination {
  id: string; direct_per_day: number; journeys: Journey[];
  limited?: boolean; // not on every day of the week
  frequency?: Frequency | null; // for trains only after api.getDetails
  histogram_by_trains?: HistogramByTrains;
  mode?: "bus"; // its journeys are bus trips
  bus?: Destination; // the same place by bus; journeys is empty when no train goes there
}
export interface ReachFile {
  origin: string; destinations: Destination[];
  bus?: "loaded" | "failed"; // whether the bus trips were added (lib/bus.ts)
}
/** /api/journeys/{from}/{to}: how often the journeys run. */
export type JourneyDetails = Pick<Destination, "direct_per_day" | "frequency" | "histogram_by_trains">;
export type CityGroups = Record<string, string[]>;

export interface CoverageFeature {
  type: "Feature";
  geometry: unknown;
  properties: { tier: "light" | "dark" };
}
export interface CoverageCollection {
  type: "FeatureCollection";
  features: CoverageFeature[];
}

/** A track of the start map between two hubs: their station ids. */
export type HubLink = [string, string];
