"""`ose compute`: run reachability from every station and write the per-station
reach files, the station registry (with `has_reach` flags), and run metadata
consumed by the server.

Per-origin work is independent, so it runs on a process pool by default
(workers=1 forces the serial in-process path). Reach files left over from
previous runs are pruned afterwards: the server derives `has_reach` from files
on disk, so a stale file for a renamed canonical id (Konstanz alias,
2026-07-09) would resurrect a dead station in search.
"""

import gc
import json
import os
from concurrent.futures import ProcessPoolExecutor
from datetime import UTC, datetime
from multiprocessing import get_context
from pathlib import Path

from pipeline.artifacts import write_json_with_gzip
from pipeline.capitals import load_capitals
from pipeline.cities import ResolvedTransfer, load_cities, load_transfers
from pipeline.coverage import build_coverage, covered_from_feeds
from pipeline.models import Destination, Frequency, Journey, Leg, ReachFile, Station, Trip
from pipeline.raptor import (
    INF,
    DepartureEvidence,
    compute_departure_evidence,
    compute_reachability,
)
from pipeline.trainline import load_candidates, match_stations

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


def station_display_offsets(stations: list[Station]) -> dict[str, int]:
    """Nonzero display offsets keyed by station id (compact: most stations are CET)."""
    return {
        s.id: off
        for s in stations
        if (off := STATION_UTC_OFFSET_FROM_REF_MIN.get(s.country or "", 0))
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


def _write_reach(
    trips_by_date: dict[str, list[Trip]],
    station_id: str,
    out_dir: Path,
    sample_date: str,
    now: str,
    feed_validity_by_date: dict[str, dict[str, dict[str, object]]] | None = None,
    extra_trips: list[Trip] | None = None,
    footpaths: list[ResolvedTransfer] | None = None,
    display_offsets: dict[str, int] | None = None,
) -> int:
    """Compute one origin's reachability and write its reach file.

    Returns the destination count (0 = nothing reachable, no file written)."""
    destinations = _aggregate_reach(
        trips_by_date, station_id, feed_validity_by_date, extra_trips, footpaths,
        display_offsets,
    )
    if not destinations:
        return 0
    rf = ReachFile(
        origin=station_id,
        computed_at=now,
        sample_date=sample_date,
        destinations=destinations,
    )
    write_json_with_gzip(out_dir / f"reach_{station_id}.json", rf.model_dump_json(by_alias=True))
    return len(destinations)


# Worker-process state, loaded once by _worker_init before the workers fork,
# instead of the parent pickling the whole trip list for every origin.
_worker_trips_by_date: dict[str, list[Trip]] = {}
_worker_feed_validity_by_date: dict[str, dict[str, dict[str, object]]] = {}
_worker_extra_trips: list[Trip] = []
_worker_footpaths: list[ResolvedTransfer] = []
_worker_display_offsets: dict[str, int] = {}


def _load_trips_json(graph_dir: Path) -> tuple[
    dict[str, list[Trip]], dict[str, dict[str, dict[str, object]]], list[Trip]
]:
    raw = json.loads((graph_dir / "trips.json").read_text())
    by_date = raw.get("trips_by_date") or {"legacy": raw["trips"]}
    trips_by_date = {day: [Trip(**t) for t in trips] for day, trips in by_date.items()}
    extra_trips = [Trip(**trip) for trip in raw.get("extra_trips", [])]
    return trips_by_date, raw.get("feed_validity_by_date", {}), extra_trips


def _worker_init(
    graph_dir_str: str,
    footpaths: list[ResolvedTransfer],
    display_offsets: dict[str, int],
) -> None:
    global _worker_trips_by_date, _worker_feed_validity_by_date
    global _worker_extra_trips, _worker_footpaths, _worker_display_offsets
    _worker_trips_by_date, _worker_feed_validity_by_date, _worker_extra_trips = (
        _load_trips_json(Path(graph_dir_str))
    )
    _worker_footpaths = footpaths
    _worker_display_offsets = display_offsets


def _free_worker_data() -> None:
    global _worker_trips_by_date, _worker_extra_trips
    _worker_trips_by_date, _worker_extra_trips = {}, []


def _compute_one(args: tuple[str, str, str, str]) -> tuple[str, int]:
    station_id, out_dir_str, sample_date, now = args
    return station_id, _write_reach(
        _worker_trips_by_date,
        station_id,
        Path(out_dir_str),
        sample_date,
        now,
        _worker_feed_validity_by_date,
        _worker_extra_trips,
        _worker_footpaths,
        _worker_display_offsets,
    )


def route_counts(trips_path: Path) -> dict[str, int]:
    """Distinct train routes (unordered endpoint pair) calling at each station.

    Counts lines meeting at a station rather than stops made or stations
    reachable, so long stopping trains (PKP TLK) don't inflate hub size the way
    n_dest does. Used for dot sizing on the map.
    """
    payload = json.loads(trips_path.read_text())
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
) -> None:
    """For each station in the graph, compute reachability and, if any
    destination is reached, write `out_dir/reach_<id>.json`. Always writes
    `out_dir/stations.json` (registry with `has_reach` flags) and
    `out_dir/meta.json` (run metadata, including upstream feed metadata when
    available). Stale reach files from previous runs are deleted.

    `workers` defaults to one per CPU; 1 runs serially in-process."""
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

    display_offsets = station_display_offsets(stations)
    results: dict[str, int] = {}
    if workers == 1:
        trips_by_date, feed_validity_by_date, extra_trips = _load_trips_json(graph_dir)
        for station in stations:
            results[station.id] = _write_reach(
                trips_by_date, station.id, out_dir, sample_date, now, feed_validity_by_date,
                extra_trips, footpaths, display_offsets,
            )
    else:
        # Load once, then fork: the workers share the parent's pages. Each loading its own
        # copy ran past the server's 2.5 GB cap. freeze() keeps the GC from touching them.
        _worker_init(str(graph_dir), footpaths, display_offsets)
        gc.freeze()
        with ProcessPoolExecutor(max_workers=workers, mp_context=get_context("fork")) as pool:
            tasks = [(s.id, str(out_dir), sample_date, now) for s in stations]
            for station_id, n in pool.map(_compute_one, tasks, chunksize=8):
                results[station_id] = n
        gc.unfreeze()
        _free_worker_data()  # before the FlixBus layer loads its own trips

    capital_ids, cap_warnings = load_capitals(capitals_path, stations)
    for w in cap_warnings:
        print(w)

    n_routes = route_counts(graph_dir / "trips.json")
    written: set[str] = set()
    for station in stations:
        n = results[station.id]
        station.n_dest = n
        station.n_routes = n_routes.get(station.id, 0)
        if n:
            station.has_reach = True
            written.add(f"reach_{station.id}.json")
        if station.id in capital_ids:
            station.is_capital = True

    pruned = 0
    for path in out_dir.glob("reach_*.json"):
        if path.name not in written:
            path.unlink()
            gz_path = path.with_name(path.name + ".gz")
            if gz_path.exists():
                gz_path.unlink()
            pruned += 1
    print(f"wrote {len(written)} reach files, pruned {pruned} stale")

    # The build's recoverable problems ship with the data set they describe.
    issues_path = graph_dir / "build_issues.json"
    if issues_path.exists():
        (out_dir / "build_issues.json").write_text(issues_path.read_text())

    # stations.json has no .gz sibling: the server merges it with a live
    # has_reach set per request, so it's never served verbatim (see
    # server/app.py's _cached_stations).
    (out_dir / "stations.json").write_text(
        json.dumps({"stations": [s.model_dump() for s in stations]}, ensure_ascii=False)
    )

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
        [(s.id, s.name, s.lat, s.lon) for s in stations], candidates, stats=tl_stats
    )
    print(
        f"trainline: matched {len(trainline_ids)}/{len(stations)} stations "
        f"(name {tl_stats['name']}, coord {tl_stats['coord']}, border {tl_stats['border']})"
    )
    (out_dir / "trainline_ids.json").write_text(json.dumps(trainline_ids))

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
        json.dumps(build_coverage(covered, reachable), ensure_ascii=False),
    )

    # Optional FlixBus layer runs after all train files are written; a missing
    # or broken bus feed never affects train output or fails the run.
    if flix_zip is not None:
        from pipeline.flixbus import compute_buses

        compute_buses(flix_zip, stations, sample_date, out_dir, workers=workers, now=now)
