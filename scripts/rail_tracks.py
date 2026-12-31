"""Make web/src/assets/rail-tracks.json, the start map's railway background.

Run by hand on a workstation: uv run python scripts/rail_tracks.py
Reads the rail-only OSM extracts in data/osm (Geofabrik, ODbL).
"""

import heapq
import json
from collections import Counter, defaultdict
from itertools import pairwise
from pathlib import Path

import osmium
from shapely import LineString, line_merge, segmentize
from shapely.geometry import MultiLineString

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web/src/assets/rail-tracks.json"
NO_TIMETABLE = {"great-britain", "romania"}  # tracks there would promise trains we don't have
HIGH_SPEED_KMH = 200
MAX_GAP_DEG = 1.3  # about 110 km of slower track, usually through a city, is bridged
SHORT_GAP_DEG = 0.45  # about 40 km, closed even where the stretches meet elsewhere
MIN_HIGH_SPEED_DEG = 1.5  # about 130 km; shorter lonely stretches count as ordinary track
MIN_ORDINARY_DEG = 0.05
CELL = 0.008  # degrees, about 1 px at zoom 8: tracks closer than this are one line
TOLERANCE = 0.004


def passenger_track(tags) -> bool:
    return (
        tags.get("railway") in ("rail", "narrow_gauge")
        and "service" not in tags
        and tags.get("usage") not in ("industrial", "military", "tourism", "test")
        and tags.get("railway:traffic_mode") != "freight"
    )


def speed(tags) -> int:
    value = tags.get("maxspeed", "")
    return int(value) if value.isdigit() else 0


def read_tracks(path: Path) -> tuple[list, list]:
    fast, ordinary = [], []
    for way in osmium.FileProcessor(str(path)).with_locations():
        if not way.is_way() or not passenger_track(way.tags):
            continue
        coords = [(n.lon, n.lat) for n in way.nodes if n.location.valid()]
        if len(coords) > 1:
            (fast if speed(way.tags) >= HIGH_SPEED_KMH else ordinary).append(coords)
    return fast, ordinary


def merged(lines: list) -> list[LineString]:
    result = line_merge(MultiLineString(lines))
    return list(getattr(result, "geoms", [result]))


def without_parallels(lines: list[LineString], taken: set) -> list[LineString]:
    """Keep only the stretches that no longer line has covered yet."""
    kept = []
    for line in sorted(lines, key=lambda x: -x.length):
        points = segmentize(line, CELL / 2).coords
        cells = [(round(x / CELL), round(y / CELL)) for x, y in points]
        free = [cell not in taken for cell in cells]
        run = [points[0]]
        for (_, a_free), (b, b_free) in pairwise(zip(points, free, strict=True)):
            if a_free or b_free:  # one covered point at each end keeps the lines joined
                run.append(b)
                continue
            if len(run) > 1:
                kept.append(LineString(run))
            run = [b]
        if len(run) > 1:
            kept.append(LineString(run))
        taken.update((x + dx, y + dy) for x, y in cells for dx in (-1, 0, 1) for dy in (-1, 0, 1))
    return kept


def pieces(tracks: list, joints: Counter) -> list[tuple]:
    """Cut tracks at every point they share with another track."""
    cut = []
    for coords in tracks:
        start = 0
        for i in range(1, len(coords)):
            if i == len(coords) - 1 or joints[coords[i]] > 1:
                cut.append(tuple(coords[start : i + 1]))
                start = i
    return cut


def fragments(lines: list[tuple]) -> dict[tuple, int]:
    """Number of the connected high-speed stretch each end point belongs to. Works on
    grid cells, so the two tracks of one line count as the same stretch."""
    cells = {
        (round(x / CELL), round(y / CELL))
        for line in lines
        for x, y in segmentize(LineString(line), CELL / 2).coords
    }
    number: dict[tuple, int] = {}
    for first in cells:
        if first in number:
            continue
        number[first] = len(number)
        todo = [first]
        while todo:
            x, y = todo.pop()
            for cell in ((x + dx, y + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)):
                if cell in cells and cell not in number:
                    number[cell] = number[first]
                    todo.append(cell)
    return {
        end: number[(round(end[0] / CELL), round(end[1] / CELL))]
        for line in lines
        for end in (line[0], line[-1])
    }


def bridges(fast: list[tuple], ordinary: list[tuple]) -> list[tuple]:
    """Ordinary track that closes a short gap between two high-speed stretches."""
    links = defaultdict(list)
    for line in ordinary:
        length = LineString(line).length
        links[line[0]].append((line[-1], length, line))
        links[line[-1]].append((line[0], length, line))
    owner = fragments(fast)
    distance = dict.fromkeys(owner, 0.0)
    came_by: dict[tuple, tuple] = {}
    queue = [(0.0, point) for point in owner]
    heapq.heapify(queue)
    while queue:
        so_far, point = heapq.heappop(queue)
        if so_far > distance[point]:
            continue
        for other, length, line in links[point]:
            total = so_far + length
            if total <= MAX_GAP_DEG and total < distance.get(other, MAX_GAP_DEG + 1):
                distance[other] = total
                owner[other] = owner[point]
                came_by[other] = (point, line)
                heapq.heappush(queue, (total, other))
    best: dict[tuple, tuple] = {}
    for line in ordinary:
        a, b = line[0], line[-1]
        if a in owner and b in owner and owner[a] != owner[b]:
            total = distance[a] + LineString(line).length + distance[b]
            pair = tuple(sorted((owner[a], owner[b])))
            if total <= MAX_GAP_DEG and total < best.get(pair, (MAX_GAP_DEG + 1,))[0]:
                best[pair] = (total, line)
    # Shortest first, and a longer gap only if the stretches aren't joined yet: no loops.
    joined = {number: number for number in set(owner.values())}
    found = []
    for (a, b), (total, line) in sorted(best.items(), key=lambda item: item[1][0]):
        if joined[a] == joined[b] and total > SHORT_GAP_DEG:
            continue
        old, new = joined[a], joined[b]
        joined = {n: new if group == old else group for n, group in joined.items()}
        found.append(line)
        for point in (line[0], line[-1]):
            while point in came_by:
                point, step = came_by[point]
                found.append(step)
    return found


def feature(lines: list[LineString], min_length: float, fast: bool) -> dict:
    coords = [
        [[round(x, 3), round(y, 3)] for x, y in line.simplify(TOLERANCE).coords]
        for line in lines
        if line.length >= min_length
    ]
    return {
        "type": "Feature",
        "properties": {"fast": fast},
        "geometry": {"type": "MultiLineString", "coordinates": coords},
    }


def main() -> None:
    fast, ordinary = [], []
    for path in sorted((ROOT / "data/osm").glob("*-rail.osm.pbf")):
        if path.name.removesuffix("-rail.osm.pbf") not in NO_TIMETABLE:
            f, o = read_tracks(path)
            fast += f
            ordinary += o
    joints = Counter(point for coords in fast + ordinary for point in set(coords))
    fast_pieces, ordinary_pieces = pieces(fast, joints), pieces(ordinary, joints)
    fast_pieces += bridges(fast_pieces, ordinary_pieces)
    stretch = fragments(fast_pieces)
    lengths: Counter = Counter()
    for line in merged(fast_pieces):
        lengths[stretch[line.coords[0]]] += line.length / 2  # two parallel tracks
    fast_lines = merged([x for x in fast_pieces if lengths[stretch[x[0]]] >= MIN_HIGH_SPEED_DEG])
    taken: set = set()
    fast_kept = merged(without_parallels(fast_lines, taken))
    ordinary_kept = without_parallels(merged(ordinary + fast), taken)
    features = [
        feature(ordinary_kept, MIN_ORDINARY_DEG, False),
        feature(fast_kept, MIN_ORDINARY_DEG, True),
    ]
    OUT.write_text(
        json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":"))
    )
    print(
        OUT,
        f"{OUT.stat().st_size / 1e3:.0f} KB,",
        *(len(x["geometry"]["coordinates"]) for x in features),
    )


if __name__ == "__main__":
    main()
