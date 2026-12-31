"""The tracks on the start map: which big cities have direct trains to each other.

The cities are the hand-picked [map] hubs in cities.toml. Writes network.json:
{"links": [[station id, station id], ...]}. All hubs end up in one network if trains allow it.
"""

import heapq
import json
import tomllib
from collections import Counter, defaultdict
from pathlib import Path

from pipeline.artifacts import write_json_with_gzip
from pipeline.geo import _haversine_m

CITY_KM = 15  # other stations this close count as the hub
MIN_TRAINS_PER_DAY = 5
MAX_DETOUR = 1.5  # no own track if other tracks lead there with at most this detour


def _km(a: dict, b: dict) -> float:
    return _haversine_m(a["lat"], a["lon"], b["lat"], b["lon"]) / 1000


def _count_trains(days: list[list[dict]], hub_of: dict[str, str]) -> Counter:
    """Trains between two hubs without another hub in between."""
    trains: Counter = Counter()
    for trips in days:
        for trip in trips:
            hubs = [hub_of[s["station"]] for s in trip["stops"] if s["station"] in hub_of]
            for a, b in zip(hubs, hubs[1:], strict=False):
                if a != b:
                    trains[tuple(sorted((a, b)))] += 1
    return trains


def _connected(links: dict, start: str, goal: str, limit_km: float) -> bool:
    queue, done = [(0.0, start)], set()
    while queue:
        km, here = heapq.heappop(queue)
        if here == goal:
            return True
        if here in done:
            continue
        done.add(here)
        for there, step in links[here]:
            if km + step <= limit_km:
                heapq.heappush(queue, (km + step, there))
    return False


def hub_links(stations: list[dict], hubs: list[dict], days: list[list[dict]]) -> list[list[str]]:
    by_id = {h["id"]: h for h in hubs}
    hub_of = {}
    for s in stations:
        nearest = min(hubs, key=lambda h: _km(s, h))
        if _km(s, nearest) <= CITY_KM:
            hub_of[s["id"]] = nearest["id"]
    trains = _count_trains(days, hub_of)
    links, kept = defaultdict(list), []

    def add(a: str, b: str, limit_km: float) -> None:
        if _connected(links, a, b, limit_km):
            return
        km = _km(by_id[a], by_id[b])
        links[a].append((b, km))
        links[b].append((a, km))
        kept.append([a, b])

    frequent = [pair for pair, n in trains.items() if n >= MIN_TRAINS_PER_DAY * len(days)]
    for km, a, b in sorted((_km(by_id[a], by_id[b]), a, b) for a, b in frequent):
        add(a, b, km * MAX_DETOUR)
    # A hub or region still on its own joins by the shortest daily train, else by any train.
    rest = [(n < len(days), _km(by_id[a], by_id[b]), a, b) for (a, b), n in trains.items()]
    for _, _, a, b in sorted(rest):
        add(a, b, float("inf"))
    return kept


def write_network(graph_dir: Path, out_dir: Path, cities_path: Path = Path("cities.toml")) -> None:
    stations = json.loads((out_dir / "stations.json").read_text())["stations"]
    by_name = {s["name"]: s for s in stations}
    names = tomllib.loads(cities_path.read_text(encoding="utf-8"))["map"]["hubs"]
    for name in names:
        if name not in by_name:
            print(f"WARNING network: no station called {name!r}")
    hubs = [by_name[name] for name in names if name in by_name]
    days = list(json.loads((graph_dir / "trips.json").read_text())["trips_by_date"].values())
    links = hub_links(stations, hubs, days) if hubs else []
    write_json_with_gzip(out_dir / "network.json", json.dumps({"links": links}))
    print(f"network: {len(links)} tracks between {len(hubs)} hubs")
