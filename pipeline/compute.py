"""`ose compute`: write the data set the server works from: the timetable it searches
(timetable.bin), the station list, cities, coverage and run metadata.

Journeys are computed by server/router.c when somebody picks a start. The Python search
in this file and raptor.py still makes the FlixBus files (flixbus.py).
"""

import json
import os
from collections.abc import Iterable
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from functools import partial
from pathlib import Path

from pipeline.artifacts import write_json_with_gzip
from pipeline.capitals import load_capitals
from pipeline.cities import ResolvedTransfer, load_cities, load_transfers
from pipeline.config import load_local
from pipeline.coverage import build_coverage, covered_from_feeds
from pipeline.local_trains import read_local_trains
from pipeline.models import Destination, Frequency, Journey, Leg, Station, Trip
from pipeline.raptor import (
    INF,
    DepartureEvidence,
    compute_departure_evidence,
    compute_reachability,
)
from pipeline.timetable import write_timetable
from pipeline.trainline import load_candidates, match_stations
from server.router import MAIN_NETWORK, Timetable

MONTH_NAMES = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

# Station-local wall clock minus the reference clock (CET/CEST) all trip times
# are normalized to at parse (see gtfs.REF_TZ), in minutes, by country. EU/UK
# DST transitions are simultaneous, so these are constant year-round. Countries
# absent here share the reference clock. Used to localize the displayed leg
# times and departure histograms; all journey arithmetic stays on the
# reference clock.
STATION_UTC_OFFSET_FROM_REF_MIN = {
    "PT": -60, "GB": -60, "IE": -60,  # WET
    "BG": 60, "CY": 60, "EE": 60, "FI": 60, "GR": 60, "LT": 60, "LV": 60,  # EET
    "MD": 60, "RO": 60, "UA": 60,
}


def station_display_offsets(
    stations: list[Station], small: Iterable[dict] = (),
) -> dict[str, int]:
    """Nonzero display offsets keyed by station id (compact: most stations are CET)."""
    places = [(s.id, s.country) for s in stations] + [(s["id"], s["country"]) for s in small]
    return {
        station: off
        for station, country in places
        if (off := STATION_UTC_OFFSET_FROM_REF_MIN.get(country or "", 0))
    }


def _frequency(
    requested_dates: list[str],
    covered_dates: list[str],
    reaches: dict[str, list[Journey]],
    directs: dict[str, int],
) -> Frequency:
    """Summarize finite sampling evidence without turning it into calendar truth."""
    active_dates = [day for day in covered_dates if day in reaches]
    direct_dates = [day for day in covered_dates if directs.get(day, 0)]
    direct_trips = sum(directs.values())
    months = list(dict.fromkeys(MONTH_NAMES[int(day[5:7]) - 1] for day in active_dates))
    direct_per_active_day = round(direct_trips / len(direct_dates), 1) if direct_dates else None
    # One sampled week cannot prove a timetable.  This is intentionally a rounded
    # rate for the UI's "about N/week" wording, not an asserted service count.
    weekly = (
        round(direct_trips * 7 / len(covered_dates)) if direct_trips and covered_dates else None
    )
    # Too few in-horizon probes to say anything about frequency; otherwise,
    # honest observed presence across the sampled week -- reachable every
    # covered date is "year_round", reachable on only some is "limited". This
    # is deliberately NOT a seasonality classification: a calendar's published
    # span says nothing about whether a service is actually part-year (see
    # backlog AF for real, hand-curated seasonal data).
    availability = (
        "coverage_limited"
        if len(covered_dates) < 3
        else "year_round"
        if len(active_dates) == len(covered_dates)
        else "limited"
    )
    return Frequency(
        requested_sample_days=len(requested_dates),
        sample_days=len(covered_dates),
        available_days=len(active_dates),
        direct_days=len(direct_dates),
        direct_trips=direct_trips,
        direct_per_active_day=direct_per_active_day,
        weekly_direct_estimate=weekly,
        availability=availability,
        active_months=months,
    )


HISTOGRAM_TIERS = (1, 2, 3)


def _useful_tiers(
    departures: list[DepartureEvidence], max_trains: int = len(HISTOGRAM_TIERS)
) -> list[int | None]:
    """Fewest trains at which each first departure is a useful connection.

    Every direct train counts. A connection with changes counts unless another
    departs no earlier, arrives no later and uses no more trains -- so a
    feeder that only catches the same onward train as a later feeder drops
    out. None: never useful.
    """
    # (departure, trains, arrival, index) for each tier that improves arrival.
    points = [
        (item.departure_min, k + 1, arrival, i)
        for i, item in enumerate(departures)
        for k, arrival in enumerate(item.arrivals)
        if arrival < INF and (k == 0 or arrival < item.arrivals[k - 1])
    ]
    # Sweep latest departure first; within a departure, fewer trains and
    # earlier arrival first, so everything already seen with <= trains
    # dominates the current point iff it arrives no later.
    points.sort(key=lambda p: (-p[0], p[1], p[2], p[3]))
    best = [INF] * (max_trains + 1)  # best[t]: min arrival, <= t trains
    useful: list[int | None] = [None] * len(departures)
    for _, trains, arrival, i in points:
        if trains == 1 or arrival < best[trains]:
            if useful[i] is None or trains < useful[i]:
                useful[i] = trains
        for t in range(trains, len(best)):
            best[t] = min(best[t], arrival)
    return useful


def _tiered_histogram(
    by_day: dict[str, dict[int, list[int]]],
    sample_dates: list[str],
    tiers: tuple[int, ...] = HISTOGRAM_TIERS,
) -> dict[str, dict[str, list[int]]]:
    """Per-tier {date: bins}; a tier identical to the one below is omitted."""
    out: dict[str, dict[str, list[int]]] = {}
    below = None
    for tier in tiers:
        rows = {
            day: by_day.get(day, {}).get(tier, [0] * 24).copy() for day in sample_dates
        }
        if rows != below:
            out[str(tier)] = rows
            below = rows
    return out


def _aggregate_reach(
    trips_by_date: dict[str, list[Trip]],
    station_id: str,
    feed_validity_by_date: dict[str, dict[str, dict[str, object]]] | None = None,
    extra_trips: list[Trip] | None = None,
    footpaths: list[ResolvedTransfer] | None = None,
    display_offsets: dict[str, int] | None = None,
    max_trains: int = 3,
) -> list[Destination]:
    """Keep each date's routes independent, then select the best tier per dest."""
    sample_dates = list(trips_by_date)
    origin_off = (display_offsets or {}).get(station_id, 0)
    histogram_tiers = tuple(range(1, max_trains + 1))
    evidence: dict[str, dict[str, list[Journey]]] = {}
    directs: dict[str, dict[str, int]] = {}
    histograms: dict[str, dict[str, dict[int, list[int]]]] = {}
    for day, trips in trips_by_date.items():
        for dest, journeys in compute_reachability(
            trips,
            station_id,
            max_trains=max_trains,
            footpaths=footpaths,
            display_offsets=display_offsets,
        ).items():
            evidence.setdefault(dest, {})[day] = journeys
        departure_evidence = compute_departure_evidence(
            trips, station_id, max_trains=max_trains, footpaths=footpaths
        )
        for dest, departures in departure_evidence.items():
            direct_count = sum(item.direct for item in departures)
            if direct_count:
                directs.setdefault(dest, {})[day] = direct_count
            bins = {tier: [0] * 24 for tier in histogram_tiers}
            for item, useful in zip(departures, _useful_tiers(departures, max_trains)):
                if useful is None:
                    continue
                # Histogram hours are origin wall-clock time.
                hour = (item.departure_min + origin_off) // 60 % 24
                for tier in histogram_tiers[useful - 1 :]:
                    bins[tier][hour] += 1
            histograms.setdefault(dest, {})[day] = bins
    # `extra_trips` are services absent from every sampled date (see
    # build._rare_direct_trips). They run on different dates, so only direct
    # rides are real: max_trains=1. Keyed under a pseudo-date outside
    # `sample_dates` so an extra-only destination never counts as sampled-week
    # evidence and lands in "coverage_limited" or "limited" below.
    extra_direct = compute_reachability(
        extra_trips or [], station_id, max_trains=1, display_offsets=display_offsets
    )
    for dest, journeys in extra_direct.items():
        if dest not in evidence:
            evidence[dest] = {"extra": journeys}

    destinations: list[Destination] = []
    for dest in sorted(evidence):
        best_by_trains: dict[int, Journey] = {}
        for journeys in evidence[dest].values():
            for journey in journeys:
                current = best_by_trains.get(journey.trains)
                if current is None or journey.duration_min < current.duration_min:
                    best_by_trains[journey.trains] = journey
        tiers: list[Journey] = []
        for trains in sorted(best_by_trains):
            journey = best_by_trains[trains]
            if not tiers or journey.duration_min < tiers[-1].duration_min:
                tiers.append(journey)
        # Where the sampled week only offers changes, a rare direct train adds a
        # 1-train tier. The UI shows the fastest tier, so one that is faster
        # than the sampled journey would hide it and is left out.
        rare = extra_direct.get(dest)
        if rare and tiers[0].trains > 1 and rare[0].duration_min > tiers[0].duration_min:
            tiers.insert(0, rare[0])
        # A destination can have alternatives that use different feeds.  A date
        # is valid evidence when at least one observed route's complete feed set
        # is inside that feed's selected, published service week. ``covered``
        # distinguishes expired GTFS from no service; ``sampled`` prevents a
        # different feed's week inflating this feed's frequency denominator.
        feed_sets = {
            frozenset(
                feed
                for leg in journey.legs
                if isinstance(leg, Leg)
                for feed in leg.feeds
            )
            for journeys in evidence[dest].values()
            for journey in journeys
        }
        covered_dates = (
            [
                day
                for day in sample_dates
                if any(
                    all(
                        feed_validity_by_date.get(day, {}).get(feed, {}).get("covered", True)
                        is not False
                        and feed_validity_by_date.get(day, {}).get(feed, {}).get("sampled", True)
                        is not False
                        for feed in feed_set
                    )
                    for feed_set in feed_sets
                )
            ]
            if feed_validity_by_date is not None and feed_sets
            else sample_dates
        )
        freq = _frequency(sample_dates, covered_dates, evidence[dest], directs.get(dest, {}))
        # Legacy field remains present.  On a multi-day run it is the rounded
        # average on observed direct days; consumers should prefer frequency.
        direct_per_day = round(freq.direct_per_active_day or 0)
        histogram_by_trains = _tiered_histogram(
            histograms.get(dest, {}), covered_dates, histogram_tiers
        )
        destinations.append(
            Destination(
                id=dest,
                direct_per_day=direct_per_day,
                journeys=tiers,
                frequency=freq,
                histogram_by_trains=histogram_by_trains,
            )
        )
    return destinations


def route_counts(payload: dict) -> dict[str, int]:
    """Distinct train routes (unordered endpoint pair) calling at each station.

    Counts lines meeting at a station rather than stops made or stations
    reachable, so long stopping trains (PKP TLK) don't inflate hub size the way
    n_dest does. Used for dot sizing on the map. `payload`: the content of trips.json.
    """
    raw = [
        trip for trips in payload.get("trips_by_date", {}).values() for trip in trips
    ] or payload["trips"]
    routes: dict[str, set[frozenset[str]]] = {}
    for t in raw:
        stops = [st["station"] for st in t["stops"]]
        key = frozenset((stops[0], stops[-1]))
        for sid in stops:
            routes.setdefault(sid, set()).add(key)
    return {sid: len(keys) for sid, keys in routes.items()}


def compute_all(
    graph_dir: Path,
    out_dir: Path,
    workers: int | None = None,
    feeds_path: Path = Path("feeds.toml"),
    cities_path: Path = Path("cities.toml"),
    capitals_path: Path = Path("capitals.toml"),
    trainline_csv: Path = Path("data/raw/trainline_stations.csv"),
    flix_zip: Path | None = None,
    local_raw: Path | None = None,
) -> None:
    """Write the data set for `graph_dir` into `out_dir`. `workers`: default one per CPU.

    `local_raw`: the folder with the downloaded timetables, to add the local trains."""
    graph = json.loads((graph_dir / "stations.json").read_text())
    sample_date = graph["sample_date"]
    stations = [Station(**s) for s in graph["stations"]]
    city_groups, city_warnings = load_cities(cities_path, stations)
    footpaths, transfer_warnings = load_transfers(cities_path, stations)
    for warning in [*city_warnings, *transfer_warnings]:
        print(warning)
    out_dir.mkdir(parents=True, exist_ok=True)
    now = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    workers = workers or os.process_cpu_count() or 1

    raw = json.loads((graph_dir / "trips.json").read_text())
    n_routes = route_counts(raw)
    for station in stations:
        station.n_routes = n_routes.get(station.id, 0)
    trips_by_date = raw.get("trips_by_date") or {sample_date: raw["trips"]}
    local = None
    if local_raw is not None:
        stops_path = graph_dir / "stops.json"
        local = read_local_trains(
            local_raw, load_local(feeds_path), [s.model_dump() for s in stations],
            json.loads(stops_path.read_text()) if stops_path.exists() else {}, list(trips_by_date),
        )
    small = local.stations if local else []
    timetable_path = out_dir / "timetable.bin"
    write_timetable(
        timetable_path, [s["id"] for s in [*(s.model_dump() for s in stations), *small]],
        trips_by_date, raw.get("extra_trips", []),
        footpaths, station_display_offsets(stations, small), raw.get("feed_validity_by_date", {}),
        now, local,
    )
    del raw, trips_by_date
    starts = local.starts if local else set()
    del local
    # The search runs outside Python's lock, so threads are enough.
    timetable = Timetable(timetable_path)
    with ThreadPoolExecutor(workers) as pool:
        # How many places the main network reaches: a measure of importance for the map.
        count = partial(timetable.count_reached, kinds=MAIN_NETWORK)
        reached = list(pool.map(count, range(len(stations))))

    capital_ids, cap_warnings = load_capitals(capitals_path, stations)
    for w in cap_warnings:
        print(w)

    for i, (station, n) in enumerate(zip(stations, reached, strict=True)):
        station.n_dest = n
        station.has_reach = n > 0 or i in starts
        if station.id in capital_ids:
            station.is_capital = True

    print(f"timetable: {sum(s.has_reach for s in stations)} of {len(stations)} stations have "
          f"journeys, and {len(small)} small ones")

    # The build's recoverable problems ship with the data set they describe.
    issues_path = graph_dir / "build_issues.json"
    if issues_path.exists():
        (out_dir / "build_issues.json").write_text(issues_path.read_text())


    # Booking handoff (backlog N): our ids -> Trainline location ids, per slot,
    # so it always agrees with this slot's station ids.
    candidates = load_candidates(trainline_csv)
    if not candidates:
        print(
            f"WARNING trainline: no candidates in {trainline_csv}; "
            "Book falls back to the homepage"
        )
    tl_stats: dict[str, int] = {}
    trainline_ids = match_stations(
        [(s.id, s.name, s.lat, s.lon) for s in stations]
        + [(s["id"], s["name"].partition(" (near ")[0], s["lat"], s["lon"]) for s in small],
        candidates, stats=tl_stats,
    )
    print(
        f"trainline: matched {len(trainline_ids)}/{len(stations) + len(small)} stations "
        f"(name {tl_stats['name']}, coord {tl_stats['coord']}, border {tl_stats['border']})"
    )
    (out_dir / "trainline_ids.json").write_text(json.dumps(trainline_ids))

    # The small stations follow in a list of their own, loaded after the map is there. In the
    # timetable they are numbered on from the last main one.
    for s in small:
        s["bookable"] = s["id"] in trainline_ids
    write_json_with_gzip(out_dir / "stations.json", json.dumps(
        {"version": now, "stations": [s.model_dump() for s in stations]}, ensure_ascii=False))
    write_json_with_gzip(out_dir / "small_stations.json", json.dumps(
        {"version": now, "stations": small}, ensure_ascii=False, separators=(",", ":")))

    write_json_with_gzip(out_dir / "cities.json", json.dumps(city_groups, ensure_ascii=False))

    fetch_meta_path = Path("data/raw/fetch_meta.json")
    feeds_meta = json.loads(fetch_meta_path.read_text()) if fetch_meta_path.exists() else {}
    write_json_with_gzip(
        out_dir / "meta.json",
        json.dumps(
            {
                "computed_at": now,
                "sample_date": sample_date,
                "sample_dates": graph.get("sample_dates", [sample_date]),
                "feeds": feeds_meta,
            }
        ),
    )

    covered = (
        covered_from_feeds(feeds_path, graph.get("loaded_feeds")) if feeds_path.exists() else set()
    )
    reachable = {s.country for s in stations} - covered
    write_json_with_gzip(
        out_dir / "coverage.json",
        json.dumps(build_coverage(covered, reachable), separators=(",", ":")),
    )

    # Optional FlixBus layer runs after all train files are written; a missing
    # or broken bus feed never affects train output or fails the run.
    if flix_zip is not None:
        from pipeline.flixbus import compute_buses

        compute_buses(flix_zip, stations, sample_date, out_dir, workers=workers, now=now)
