"""Local trains: everything on rails that the long-distance feeds.toml entries leave out.

They don't go through the graph (build.py, through.py): a week of them as Trip objects
would not fit the server. They are read here as plain tuples, their stops are matched to
the stations of the graph, and only the rest become new stations marked `local`.
"""

import logging
import re
import zipfile
import zlib
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

from pipeline.build import ASSET
from pipeline.config import LocalConfig
from pipeline.geo import country_at, load_countries
from pipeline.gtfs import (
    _parse_calendar,
    _parse_feed_once,
    calendar_active_services,
    calendar_window,
)
from pipeline.merge import _dist_m, _norm, _similar, _uic_match
from pipeline.names import clean_name

logger = logging.getLogger(__name__)

SAME_PLACE_M = 150  # e.g. "Frankfurt Hbf (tief)": close enough under any name


@dataclass(slots=True)
class Train:
    name: str
    feed: str
    stops: tuple[int, ...]  # station numbers
    times: tuple[int, ...]  # arrival, departure at each stop


@dataclass
class LocalTrains:
    stations: list[dict] = field(default_factory=list)  # new ones, as in stations.json
    by_date: dict[str, list[Train]] = field(default_factory=dict)
    validity: dict[str, dict[str, dict]] = field(default_factory=dict)  # date -> feed -> covered
    starts: set[int] = field(default_factory=set)  # station numbers a local train leaves from


@dataclass
class _Feed:
    name: str
    config: LocalConfig
    stops: dict[str, tuple[str, float, float]]  # feed stop id -> name, position
    trains: list[tuple[str, str, tuple[str, ...], tuple[int, ...]]]  # service, name, stops, times
    active: dict[str, set[str]]  # date -> services
    window: tuple[str, str] | None


class _Places:
    """Nearby lookup on a grid of about 1 km."""

    def __init__(self) -> None:
        self.cells: dict[tuple[int, int], list[tuple[int, str, float, float]]] = defaultdict(list)

    def add(self, number: int, name: str, lat: float, lon: float) -> None:
        self.cells[(int(lat * 100), int(lon * 100))].append((number, name, lat, lon))

    def near(self, lat: float, lon: float) -> list[tuple[float, int, str]]:
        ci, cj = int(lat * 100), int(lon * 100)
        return sorted(
            (_dist_m(lat, lon, p[2], p[3]), p[0], p[1])
            for i in range(ci - 1, ci + 2) for j in range(cj - 1, cj + 2)
            for p in self.cells.get((i, j), [])
        )

    def find(self, name: str, lat: float, lon: float) -> int | None:
        """The nearest known station that is the same place as this one."""
        for dist, number, other in self.near(lat, lon):
            if (
                dist < SAME_PLACE_M
                or dist < 250 and _similar(name, other)
                or dist < 500 and _norm(name) == _norm(other)
            ):
                return number
        return None


def _display_name(name: str) -> str:
    """Without the station words: "S+U Jungfernheide Bhf (Berlin)", "Annapark Bahnhof (Bus)"."""
    name = re.sub(r"^(S\+U|S|U) | ?\(Bus(haltestelle)?\)$", "", clean_name(name))
    name = re.sub(r" (Bereich )?(Gleis|Gl) ?[\d+]+$", "", name)
    return re.sub(r"(,? |/)(Bahnhof|Bahnhst|Bf|Bhf)\.?(?= \(|$)", "", name)


def _train_name(name: str, config: LocalConfig) -> str:
    if config.label:
        return config.label + name  # "TER K16"
    return re.sub(r"^([A-Z]+)(\d)", r"\1 \2", name)  # "RE5" -> "RE 5"


def _read(path: Path, name: str, config: LocalConfig, dates: list[str]) -> _Feed:
    with zipfile.ZipFile(path) as zf:
        calendar = _parse_calendar(zf)
        active = {d: calendar_active_services(calendar, date.fromisoformat(d)) for d in dates}
        parsed = _parse_feed_once(zf, path, config, set().union(*active.values()))
    stop_sets: dict[tuple, tuple] = {}
    trains = []
    for trip in parsed.trip_order:
        if trip not in parsed.trip_ok:
            continue
        calls = [
            c for c in parsed.resolved_stops.pop(trip)
            if c[1] in parsed.stop_recs and parsed.stop_recs[c[1]][1]
        ]
        times = tuple(t for _, _, arr, dep in calls for t in (arr, dep))
        if len(calls) < 2 or any(b < a for a, b in zip(times, times[1:], strict=False)):
            continue
        stops = tuple(c[1] for c in calls)
        trains.append((
            parsed.trip_service[trip], _train_name(parsed.trip_label[trip], config),
            stop_sets.setdefault(stops, stops), times,
        ))
    used = {stop for stops in stop_sets for stop in stops}
    stops = {
        s: (r[0], float(r[1]), float(r[2])) for s, r in parsed.stop_recs.items() if s in used
    }
    return _Feed(name, config, stops, trains, active, calendar_window(calendar))


def _unique_names(stations: list[dict], new: list[dict]) -> None:
    """Search and shared links go by name, so a name used twice gets the nearest big station."""
    names = Counter(_norm(s["name"]) for s in [*stations, *new])
    twice = [s for s in new if names[_norm(s["name"])] > 1]
    big = [s for s in stations if s["n_routes"] >= 5]
    for s in twice:
        hub = min(big, key=lambda b: _dist_m(s["lat"], s["lon"], b["lat"], b["lon"]), default=None)
        if hub:
            s["name"] += f" (near {hub['name']})"


def read_local_trains(
    raw_dir: Path, configs: dict[str, LocalConfig], stations: list[dict],
    known_stops: dict[str, dict[str, str]], dates: list[str],
) -> LocalTrains:
    """`stations`: the ones of the graph. `known_stops`: feed -> its stop id -> graph station
    id. A feed that can't be read is left out with a warning, never the whole data set."""
    feeds = []
    for name, config in configs.items():
        path = raw_dir / f"{config.feed or name}.zip"
        try:
            feed = _read(path, name, config, dates)
        except Exception as exc:
            print(f"WARNING local trains: {name} left out: {exc!r}")
            continue
        print(f"local trains: {name}: {len(feed.trains)} trains, {len(feed.stops)} stops")
        feeds.append(feed)

    countries = load_countries(ASSET)
    number = {s["id"]: i for i, s in enumerate(stations)}
    places = _Places()
    for i, s in enumerate(stations):
        places.add(i, s["name"], s["lat"], s["lon"])
    new: list[dict] = []
    ids = set(number)

    def new_id(stop: str) -> str:
        """Short, because the website loads thousands of them, and the same every week."""
        n = zlib.crc32(stop.encode())
        while f"l{n:x}" in ids:
            n += 1
        ids.add(f"l{n:x}")
        return f"l{n:x}"

    at: dict[tuple[str, str], int] = {}
    country: dict[int, str | None] = {i: s["country"] for i, s in enumerate(stations)}

    def settle(feed: _Feed, stop: str, where: str | None) -> None:
        name, lat, lon = feed.stops[stop]
        station = number.get(known_stops.get(feed.config.feed or feed.name, {}).get(stop))
        if station is None and feed.config.uic_regex:
            station = number.get(_uic_match(re.compile(feed.config.uic_regex), stop))
        if station is None:
            station = places.find(name, lat, lon)
        if station is None:
            station = len(stations) + len(new)
            shown = _display_name(name)
            new.append({
                "id": new_id(f"{feed.name}:{stop}"), "name": shown, "lat": round(lat, 5),
                "lon": round(lon, 5), "country": where or feed.config.country,
            })
            country[station] = where
            places.add(station, name, lat, lon)
        at[feed.name, stop] = station

    # A country's own feed names its stations, so stops abroad wait for the second round.
    abroad = []
    for feed in feeds:
        for stop, (_, lat, lon) in feed.stops.items():
            where = country_at(lat, lon, countries)
            if where == feed.config.country:
                settle(feed, stop, where)
            else:
                abroad.append((feed, stop, where))
    for feed, stop, where in abroad:
        settle(feed, stop, where)

    # Two countries' feeds list the same cross-border train: take it from the one where it
    # has most of its stops.
    homes = {feed.config.country for feed in feeds}
    result = LocalTrains(new, {d: [] for d in dates}, {d: {} for d in dates})
    for feed in feeds:
        dropped = 0
        for service, name, stops, times in feed.trains:
            days = [d for d in dates if service in feed.active[d]]
            numbers = tuple(at[feed.name, stop] for stop in stops)
            main, n = Counter(country[i] for i in numbers).most_common(1)[0]
            if main != feed.config.country and main in homes and n * 2 > len(numbers):
                dropped += 1
                continue
            train = Train(name, feed.name, numbers, times)
            for d in days:
                result.by_date[d].append(train)
        if dropped:
            print(f"local trains: {feed.name}: {dropped} left to the neighbours' feeds")
        for d in dates:
            ymd = d.replace("-", "")
            result.validity[d][feed.name] = {
                "covered": feed.window is None or feed.window[0] <= ymd <= feed.window[1]}

    trains = [t for day in result.by_date.values() for t in day]
    used = {i for t in trains for i in t.stops}
    result.starts = {i for t in trains for i in t.stops[:-1]}
    calls = Counter(i for t in result.by_date[dates[len(dates) // 2]] for i in t.stops)
    for i, s in enumerate(new, len(stations)):
        s["has_reach"] = i in result.starts
        s["n_trains"] = calls[i]  # on one weekday: how soon the map shows it
    _unique_names(stations, [s for i, s in enumerate(new, len(stations)) if i in used])
    return result
