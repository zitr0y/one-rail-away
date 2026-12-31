"""The main lines on the start map: direct trains between big stations.

Writes network.json: {"links": [[station id, station id, is fast], ...]}.
"""

import heapq
import json
from collections import defaultdict
from pathlib import Path

from pipeline.artifacts import write_json_with_gzip
from pipeline.geo import _haversine_m

MIN_ROUTES = 10  # a big station has this many routes (capitals always count) ...
HUB_SPACING_KM = 60  # ... and this much room to the next bigger one
CITY_KM = 12  # other stations this close count as the big one
MIN_TRAINS_PER_DAY = 6
MIN_KMH = 55  # as the crow flies, best train
FAST_KMH = 115
MAX_DETOUR = 1.25  # no own line if smaller steps lead there with at most this detour


def _km(a: dict, b: dict) -> float:
    return _haversine_m(a["lat"], a["lon"], b["lat"], b["lon"]) / 1000


def _hub_of_station(stations: list[dict]) -> dict[str, dict]:
    hubs: list[dict] = []
    for s in sorted(
        stations, key=lambda s: (not s["is_capital"], -s["n_routes"], -s["n_dest"], s["id"])
    ):
        if s["is_capital"] or (
            s["n_routes"] >= MIN_ROUTES and all(_km(s, h) >= HUB_SPACING_KM for h in hubs)
        ):
            hubs.append(s)
    nearest = {s["id"]: min(hubs, key=lambda h: _km(s, h)) for s in stations} if hubs else {}
    return {
        s["id"]: nearest[s["id"]] for s in stations if hubs and _km(s, nearest[s["id"]]) <= CITY_KM
    }


def _direct_rides(days: list[list[dict]], hub_of: dict[str, dict]) -> dict[tuple, list[int]]:
    """Minutes of every ride between two hubs without another hub in between."""
    rides = defaultdict(list)
    for trips in days:
        for trip in trips:
            last = None  # hub, departure
            for stop in trip["stops"]:
                hub = hub_of.get(stop["station"])
                if not hub:
                    continue
                if last and last[0] != hub["id"] and stop["arr"] > last[1]:
                    rides[tuple(sorted((last[0], hub["id"])))].append(stop["arr"] - last[1])
                last = (hub["id"], stop["dep"])
    return rides


def _reachable(links: dict, start: str, goal: str, limit_km: float) -> bool:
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


def main_links(stations: list[dict], days: list[list[dict]]) -> list[list]:
    by_id = {s["id"]: s for s in stations}
    candidates = []
    for (a, b), minutes in _direct_rides(days, _hub_of_station(stations)).items():
        km = _km(by_id[a], by_id[b])
        kmh = km / min(minutes) * 60
        if len(minutes) >= MIN_TRAINS_PER_DAY * len(days) and kmh >= MIN_KMH:
            candidates.append((km, a, b, kmh >= FAST_KMH))
    links, kept = defaultdict(list), []
    for km, a, b, fast in sorted(candidates):
        if _reachable(links, a, b, km * MAX_DETOUR):
            continue
        links[a].append((b, km))
        links[b].append((a, km))
        kept.append([a, b, fast])
    return kept


def write_network(graph_dir: Path, out_dir: Path) -> None:
    stations = json.loads((out_dir / "stations.json").read_text())["stations"]
    days = list(json.loads((graph_dir / "trips.json").read_text())["trips_by_date"].values())
    links = main_links(stations, days)
    write_json_with_gzip(out_dir / "network.json", json.dumps({"links": links}))
    print(f"network: {len(links)} main lines")
