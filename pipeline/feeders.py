"""Small German stations with one regional train to or from the main network.

The regional feed never enters the main graph (docs/superpowers/research/
2026-12-31-regional-trains-feasibility.md, option D). It is streamed once and
reduced to `feeders.json`: per small station the few best main-network stations
("hubs") on a direct regional line, with typical minutes and trains per weekday.
The web app composes journeys from that and marks them as estimates.
"""

import json
import re
import zipfile
from collections import Counter, defaultdict
from collections.abc import Iterable
from datetime import date, timedelta
from pathlib import Path
from statistics import median_low

from pipeline.artifacts import write_json_with_gzip
from pipeline.build import ASSET
from pipeline.config import FeedConfig
from pipeline.geo import country_at, load_countries
from pipeline.gtfs import (
    _get,
    _minutes,
    _parse_calendar,
    _require,
    _row_reader,
    calendar_active_services,
    calendar_window,
)
from pipeline.merge import _dist_m, _norm, _similar
from pipeline.names import clean_name
from pipeline.trainline import load_candidates, match_stations

MAX_MINUTES = 90
MIN_TRAINS = 4  # per weekday; fewer is nothing to plan a journey around
HUBS_PER_STATION = 3
SAME_PLACE_M = 150  # e.g. "Frankfurt Hbf (tief)": close enough under any name


class _Places:
    """Nearby lookup on a grid of about 1 km."""

    def __init__(self) -> None:
        self.cells: dict[tuple[int, int], list[tuple[str, str, float, float]]] = defaultdict(list)

    def add(self, key: str, name: str, lat: float, lon: float) -> None:
        self.cells[(int(lat * 100), int(lon * 100))].append((key, name, lat, lon))

    def find(self, name: str, lat: float, lon: float) -> str | None:
        """The nearest known station that is the same place as this one."""
        ci, cj = int(lat * 100), int(lon * 100)
        nearby = sorted(
            (_dist_m(lat, lon, p[2], p[3]), p[0], p[1])
            for i in range(ci - 1, ci + 2) for j in range(cj - 1, cj + 2)
            for p in self.cells.get((i, j), [])
        )
        for dist, key, other in nearby:
            if (
                dist < SAME_PLACE_M
                or dist < 250 and _similar(name, other)
                or dist < 500 and _norm(name) == _norm(other)
            ):
                return key
        return None


def _typical_weekday(cal, trains_per_service: Counter[str]) -> date:
    """The weekday with the median number of trains: neither a holiday nor a peak."""
    first, last = (date.fromisoformat(d) for d in calendar_window(cal))
    days = [first + timedelta(days=n) for n in range((last - first).days + 1)]
    counts = [
        (sum(trains_per_service[s] for s in calendar_active_services(cal, day)), day)
        for day in days if day.weekday() < 5
    ]
    return median_low(counts)[1]


def _display_name(name: str) -> str:
    """Without the station words: "S+U Jungfernheide Bhf (Berlin)", "Annapark Bahnhof (Bus)"."""
    name = re.sub(r"^(S\+U|S|U) | ?\(Bus(haltestelle)?\)$", "", clean_name(name))
    name = re.sub(r" (Bereich )?(Gleis|Gl) ?[\d+]+$", "", name)
    return re.sub(r"(,? |/)(Bahnhof|Bf|Bhf)\.?(?= \(|$)", "", name)


def _line_name(short_name: str) -> str:
    return re.sub(r"^([A-Z]+)(\d)", r"\1 \2", short_name)  # "RE5" -> "RE 5"


def _cost(ride: tuple[int, int, str]) -> float:
    """Minutes on the train plus the average wait for a line running 18 hours a day."""
    minutes, trains, _line = ride
    return minutes + 18 * 60 / trains / 2


def _best_hubs(rides: dict[str, dict[str, list[int]]], hubs: dict[str, dict]) -> list[tuple]:
    """[(hub, minutes, trains per weekday, line)], a big hub beating a slightly nearer small one."""
    ranked = []
    for hub, by_line in rides.items():
        lines = [
            (median_low(m), len(m), line) for line, m in by_line.items() if len(m) >= MIN_TRAINS
        ]
        if not lines:
            continue
        best = min(lines, key=_cost)
        ranked.append((_cost(best) / hubs[hub]["n_routes"] ** 0.5, hub, *best))
    return [r[1:] for r in sorted(ranked)[:HUBS_PER_STATION]]


def extract_feeders(
    zip_path: Path, route_allow: list[str], stations: Iterable[dict]
) -> tuple[date, list[dict]]:
    """(weekday counted, small German stations with their best hubs `out` and `in`)."""
    hubs = {s["id"]: s for s in stations if s["has_reach"] and s.get("n_routes")}
    known = _Places()
    for s in stations:
        known.add(s["id"], s["name"], s["lat"], s["lon"])
    allow = [re.compile(p) for p in route_allow]

    with zipfile.ZipFile(zip_path) as zf:
        col, rows = _row_reader(zf, "routes.txt")
        lines = {
            _require(r, col, "route_id"): _get(r, col, "route_short_name") for r in rows
        }
        lines = {k: _line_name(v) for k, v in lines.items() if any(p.search(v) for p in allow)}

        col, rows = _row_reader(zf, "trips.txt")
        trips = {
            _require(r, col, "trip_id"): (_require(r, col, "service_id"), route)
            for r in rows if (route := _require(r, col, "route_id")) in lines
        }
        cal = _parse_calendar(zf)
        day = _typical_weekday(cal, Counter(service for service, _ in trips.values()))
        active = calendar_active_services(cal, day)
        trip_line = {t: lines[route] for t, (service, route) in trips.items() if service in active}
        del trips, cal

        # Every stop -> its station: one of the main network, or a new small one.
        col, rows = _row_reader(zf, "stops.txt")
        stops = {
            _require(r, col, "stop_id"): (
                _get(r, col, "parent_station"), _require(r, col, "stop_name"),
                float(_require(r, col, "stop_lat")), float(_require(r, col, "stop_lon")),
            )
            for r in rows
        }
        station_of: dict[str, str] = {}
        small: dict[str, tuple[str, float, float]] = {}

        def resolve(stop_id: str) -> str:
            if stop_id not in station_of:
                parent, name, lat, lon = stops[stop_id]
                if parent in stops:
                    station_of[stop_id] = resolve(parent)
                else:
                    key = known.find(name, lat, lon)
                    if key is None:
                        key = f"regional:{stop_id}"
                        small[key] = (_display_name(name), lat, lon)
                        known.add(key, name, lat, lon)
                    station_of[stop_id] = key
            return station_of[stop_id]

        # trip -> (sequence, station, arrival, departure, may leave the train, may board)
        calls: dict[str, list[tuple[int, str, int, int, bool, bool]]] = defaultdict(list)
        col, rows = _row_reader(zf, "stop_times.txt")
        for r in rows:
            trip = _require(r, col, "trip_id")
            if trip in trip_line:
                calls[trip].append((
                    int(_require(r, col, "stop_sequence")), resolve(_require(r, col, "stop_id")),
                    _minutes(_require(r, col, "arrival_time")),
                    _minutes(_require(r, col, "departure_time")),
                    _get(r, col, "drop_off_type") != "1", _get(r, col, "pickup_type") != "1",
                ))

    # {"out" | "in": {small station: {hub: {line: [minutes of each train]}}}}
    rides: dict[str, dict] = {
        way: defaultdict(lambda: defaultdict(lambda: defaultdict(list))) for way in ("out", "in")
    }
    for trip, trip_calls in calls.items():
        trip_calls.sort()
        line = trip_line[trip]
        for i, (_, a, _, dep, _, boards) in enumerate(trip_calls):
            for _, b, arr, _, leaves, _ in trip_calls[i + 1:]:
                if not (boards and leaves) or arr - dep > MAX_MINUTES:
                    continue
                if a in small and b in hubs:
                    rides["out"][a][b][line].append(max(arr - dep, 1))
                elif a in hubs and b in small:
                    rides["in"][b][a][line].append(max(arr - dep, 1))

    countries = load_countries(ASSET)
    found = [
        {
            "id": key, "name": name, "lat": round(lat, 5), "lon": round(lon, 5),
            "out": _best_hubs(rides["out"].get(key, {}), hubs),
            "in": _best_hubs(rides["in"].get(key, {}), hubs),
        }
        for key, (name, lat, lon) in small.items()
    ]
    found = [
        s for s in found
        if (s["out"] or s["in"]) and country_at(s["lat"], s["lon"], countries) == "DE"
    ]
    # Shared links and search go by name, so a name used twice gets its hub added.
    names = Counter(_norm(s["name"]) for s in [*stations, *found])
    for s in found:
        if names[_norm(s["name"])] > 1:
            s["name"] += f" (near {hubs[(s['out'] or s['in'])[0][0]]['name']})"
    return day, found


def write_feeders(raw_dir: Path, out_dir: Path, feeds: dict[str, FeedConfig]) -> None:
    """Write feeders.json for the data set in `out_dir`. Any problem with the regional
    feed only leaves the file out, which switches the layer off in the web app."""
    path = out_dir / "feeders.json"
    for old in (path, path.with_name("feeders.json.gz")):
        old.unlink(missing_ok=True)
    try:
        stations = json.loads((out_dir / "stations.json").read_text())["stations"]
        [(name, cfg)] = feeds.items()
        day, found = extract_feeders(raw_dir / f"{name}.zip", cfg.route_allow, stations)
        if not found:
            raise ValueError("no station connects to the main network")
        booking = match_stations(
            [(s["id"], s["name"].partition(" (near ")[0], s["lat"], s["lon"]) for s in found],
            load_candidates(raw_dir / "trainline_stations.csv"),
        )
        # Rides as [hub, minutes, trains per weekday, line], hub and line as list positions.
        hub_ids = sorted({ride[0] for s in found for ride in s["out"] + s["in"]})
        lines = sorted({ride[3] for s in found for ride in s["out"] + s["in"]})
        hub_at = {hub: i for i, hub in enumerate(hub_ids)}
        line_at = {line: i for i, line in enumerate(lines)}

        def pack(rides: list[tuple]) -> list[list[int]]:
            return [[hub_at[h], minutes, n, line_at[line]] for h, minutes, n, line in rides]

        ids_path = out_dir / "trainline_ids.json"
        ids_path.write_text(json.dumps({**json.loads(ids_path.read_text()), **booking}))
        write_json_with_gzip(path, json.dumps({
            "weekday": day.isoformat(), "hubs": hub_ids, "lines": lines,
            "stations": [
                {**s, "out": pack(s["out"]), "in": pack(s["in"]), "bookable": s["id"] in booking}
                for s in found
            ],
        }, ensure_ascii=False, separators=(",", ":")))
        print(f"feeders: {len(found)} small stations, {len(booking)} bookable, trains of {day}")
    except Exception as exc:  # an extra layer must never fail the refresh
        print(f"WARNING feeders: no small stations in this data set: {exc!r}")
