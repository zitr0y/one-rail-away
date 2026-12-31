"""Make web/public/rail-tracks.json, the start map's railway background.

Run by hand on a workstation: uv run python scripts/rail_tracks.py
Reads the rail-only OSM extracts in data/osm (Geofabrik, ODbL).
"""

import json
from itertools import pairwise
from pathlib import Path

import osmium
from shapely import LineString, line_merge, segmentize
from shapely.geometry import MultiLineString

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web/public/rail-tracks.json"
NO_TIMETABLE = {"great-britain", "romania"}  # tracks there would promise trains we don't have
HIGH_SPEED_KMH = 200
MIN_HIGH_SPEED_DEG = 0.35  # about 35 km; shorter scraps would break the colour into pieces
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
    fast_lines = merged(fast)
    ordinary += [list(x.coords) for x in fast_lines if x.length < MIN_HIGH_SPEED_DEG]
    taken: set = set()
    fast_kept = without_parallels([x for x in fast_lines if x.length >= MIN_HIGH_SPEED_DEG], taken)
    ordinary_kept = without_parallels(merged(ordinary), taken)
    features = [feature(ordinary_kept, MIN_ORDINARY_DEG, False), feature(fast_kept, 0, True)]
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
