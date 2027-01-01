"""`timetable.bin`: the sampled week as flat arrays, searched by server/router.c.

The file is a JSON header (padded to 8 bytes) followed by the arrays. Its station
numbers are the positions in stations.json. Besides the sampled days it holds one
more "day" with the rare direct trains of other dates (build._rare_direct_trips).
"""

import json
import re
import struct
from array import array
from collections import defaultdict
from collections.abc import Iterable, Iterator
from pathlib import Path

from pipeline.cities import ResolvedTransfer
from pipeline.local_trains import LocalTrains, Train

MAGIC = b"OSETT002"
# Times outside the search's two days can't be boarded; they must still fit 16 bits.
MAX_MINUTE = 31_000

# Regional trains among the main timetables, by name.
REGIONAL = re.compile(r"^(R|RE|IR)\s?\d*$")

# name number, feed bits, kind (bit number, see server/router.py), station numbers, times
Packed = tuple[int, int, int, tuple[int, ...], tuple[int, ...]]


class _Names:
    """Train names as JSON strings, each stored once."""

    def __init__(self) -> None:
        self.numbers: dict[str, int] = {}

    def number(self, name: str) -> int:
        return self.numbers.setdefault(name, len(self.numbers))

    def pack(self) -> tuple[array, bytes]:
        texts = [json.dumps(n, ensure_ascii=False).encode() for n in self.numbers]
        at = array("i", [0])
        for text in texts:
            at.append(at[-1] + len(text))
        return at, b"".join(texts)


def _patterns(trips: Iterable[Packed]) -> list[tuple[tuple[int, ...], int, list]]:
    """Trains with the same stops, split so that no train overtakes another one."""
    same_stops: dict[tuple[tuple[int, ...], int], list] = defaultdict(list)
    for name, feeds, kind, stops, times in trips:
        same_stops[stops, kind].append((times, name, feeds))
    patterns = []
    for (stops, kind), group in same_stops.items():
        layers: list[list] = []
        for trip in sorted(group):
            for layer in layers:
                if all(a <= b for a, b in zip(layer[-1][0], trip[0], strict=True)):
                    layer.append(trip)
                    break
            else:
                layers.append([trip])
        patterns += [(stops, kind, layer) for layer in layers]
    return patterns


def _pack_day(trips: Iterable[Packed], n_stations: int) -> dict[str, array]:
    day = {
        "pattern_stop": array("i", [0]), "stops": array("i"),
        "pattern_trip": array("i", [0]), "trip_name": array("i"),
        "pattern_time": array("i"), "pattern_kind": array("i"), "times": array("h"),
        "station_call": array("i", [0]), "call_pattern": array("i"), "call_pos": array("i"),
        "trip_feeds": array("I"),
    }
    calls_at: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for number, (stops, kind, layer) in enumerate(_patterns(trips)):
        day["pattern_time"].append(len(day["times"]))
        day["pattern_kind"].append(kind)
        day["stops"].extend(stops)
        for pos, station in enumerate(stops):
            calls_at[station].append((number, pos))
        for times, name, feeds in layer:
            day["times"].extend(times)
            day["trip_name"].append(name)
            day["trip_feeds"].append(feeds)
        day["pattern_stop"].append(len(day["stops"]))
        day["pattern_trip"].append(len(day["trip_name"]))
    for station in range(n_stations):
        for pattern, pos in calls_at[station]:
            day["call_pattern"].append(pattern)
            day["call_pos"].append(pos)
        day["station_call"].append(len(day["call_pattern"]))
    return day


def write_timetable(
    path: Path,
    station_ids: list[str],
    trips_by_date: dict[str, Iterable[dict]],
    extra_trips: Iterable[dict],
    walks: list[ResolvedTransfer],
    utc_offsets: dict[str, int],
    feed_validity_by_date: dict[str, dict[str, dict]],
    version: str,
    local: LocalTrains | None = None,
) -> None:
    """`trips` as in trips.json; `walks` go both ways and last whole minutes. The stations of
    `local` are numbered in `station_ids` already."""
    number = {station: i for i, station in enumerate(station_ids)}
    names, feed_bits = _Names(), {}

    def feed_bit(feed: str) -> int:
        return 1 << feed_bits.setdefault(feed, len(feed_bits))

    def packed(trips: Iterable[dict], others: Iterable[Train]) -> Iterator[Packed]:
        for raw in trips:
            times = tuple(s[t] for s in raw["stops"] for t in ("arr", "dep"))
            if -MAX_MINUTE < min(times) and max(times) < MAX_MINUTE:
                yield (
                    names.number(raw["train"]), sum({feed_bit(f) for f in raw.get("feeds", [])}),
                    int(bool(REGIONAL.match(raw["train"]))),
                    tuple(number[s["station"]] for s in raw["stops"]), times,
                )
        for train in others:
            yield names.number(train.name), feed_bit(train.feed), 2, train.stops, train.times

    dates = list(trips_by_date)
    others = local.by_date if local else {}
    days = [
        _pack_day(packed(trips, others.get(date, ())), len(station_ids))
        for date, trips in [*trips_by_date.items(), (None, extra_trips)]
    ]
    if len(feed_bits) > 32:
        raise ValueError("more than 32 feeds: trip_feeds needs 64 bits")
    covered = []
    for date in [*dates, None]:
        bits = 0
        for feed, bit in feed_bits.items():
            validity = feed_validity_by_date.get(date, {}).get(feed) or (
                local.validity.get(date, {}).get(feed) if local else None) or {}
            if validity.get("covered", True) and validity.get("sampled", True):
                bits |= 1 << bit
        covered.append(bits)

    walks_at: dict[int, list[tuple[int, int, str]]] = defaultdict(list)
    for a, b, seconds, mode in walks:
        for start, end in ((a, b), (b, a)):
            walks_at[number[start]].append((number[end], seconds // 60, mode))
    modes = sorted({mode for *_, mode in walks})
    places = {"walk_of": array("i", [0]), "walk_to": array("i"), "walk_min": array("i"),
              "walk_mode": array("i"), "utc_offset": array("h")}
    for i, station in enumerate(station_ids):
        for end, minutes, mode in walks_at[i]:
            places["walk_to"].append(end)
            places["walk_min"].append(minutes)
            places["walk_mode"].append(modes.index(mode))
        places["walk_of"].append(len(places["walk_to"]))
        places["utc_offset"].append(utc_offsets.get(station, 0))
    name_at, name_text = names.pack()

    blobs: list[bytes] = []
    size = 0

    def add(data: array | bytes) -> list[int]:
        nonlocal size
        raw = bytes(data)
        at = size
        blobs.append(raw + b"\0" * (-len(raw) % 8))
        size += len(blobs[-1])
        return [at, len(data)]

    header = json.dumps({
        "version": version, "stations": len(station_ids), "dates": dates, "covered": covered,
        "walk_modes": modes, "feeds": sorted(feed_bits, key=feed_bits.get),
        "days": [{key: add(values) for key, values in day.items()} for day in days],
        "places": {key: add(values) for key, values in places.items()},
        "name_at": add(name_at), "names": add(name_text),
    }).encode()
    header += b" " * (-len(header) % 8)
    # A server may have the old file mapped: replace it, never write into it.
    new = path.with_suffix(".new")
    with new.open("wb") as f:
        f.write(MAGIC + struct.pack("<q", len(header)) + header)
        f.writelines(blobs)
    new.replace(path)
