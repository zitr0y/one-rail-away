"""`coverage.json` emission: dissolve non-covered country polygons into a single
veil MultiPolygon that covers all land except covered countries.

World asset provenance: pipeline/assets/countries_world_10m.geojson is derived
from ne_10m_admin_0_countries.geojson (Natural Earth, public domain):
  https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson

Built one-off with:
  npx -y mapshaper ne_10m_admin_0_countries.geojson \\
    -filter-fields ISO_A2_EH \\
    -simplify visvalingam 40% keep-shapes \\
    -o precision=0.0001 format=geojson \\
    pipeline/assets/countries_world_10m.geojson

Properties reduced to ISO_A2_EH, simplified to 40% retention (visvalingam, keep-shapes),
coordinates rounded to 4 decimals (~11 m). The existing
countries_europe_50m.geojson is untouched — geo.py station->country assignment
keeps using it.
"""

import json
from pathlib import Path

from shapely import set_precision, unary_union
from shapely.geometry import MultiPolygon, box, mapping, shape

from pipeline.config import load_feeds

# Bounding box for Europe: includes Canaries and Iceland, excludes all overseas territories
EUROPE_BBOX = box(-25, 27, 45, 72)

# Every visitor loads the veil, so it is drawn no finer than it shows: about 1 km around
# Europe, 30 km elsewhere. Small islands go.
NEAR, FAR = 0.015, 0.3
SMALLEST = 0.002  # square degrees

WORLD_ASSET = Path(__file__).parent / "assets" / "countries_world_10m.geojson"


def _drawn(geom):
    """`geom` with no more points than the map needs."""
    near = geom.intersection(EUROPE_BBOX).simplify(NEAR)
    far = geom.difference(EUROPE_BBOX).simplify(FAR)
    parts = [
        part for side in (near, far) for part in getattr(side, "geoms", [side])
        if part.geom_type == "Polygon" and part.area > SMALLEST
    ]
    return set_precision(MultiPolygon(parts), 0.001, mode="pointwise")


def build_coverage(covered: set[str], reachable: set[str], asset_path: Path = WORLD_ASSET) -> dict:
    """GeoJSON FeatureCollection with one Feature per NON-EMPTY geometry:
    light first with properties {"tier": "light"} (countries in reachable - covered,
    intersected with EUROPE_BBOX), then dark with properties {"tier": "dark"}
    (all land minus covered holes and light geom)."""
    fc = json.loads(asset_path.read_text(encoding="utf-8"))

    effective_reachable = reachable - covered

    all_geoms = []
    light_geoms = []
    covered_geoms = []

    for f in fc["features"]:
        geom = shape(f["geometry"])
        all_geoms.append(geom)
        iso = f["properties"].get("ISO_A2_EH")
        if iso and iso != "-99":
            if iso in covered:
                covered_geoms.append(geom)
            elif iso in effective_reachable:
                light_geoms.append(geom)

    light_geom = unary_union(light_geoms).intersection(EUROPE_BBOX)

    covered_holes = unary_union(covered_geoms).intersection(EUROPE_BBOX)

    all_union = unary_union(all_geoms)
    dark_geom = all_union.difference(covered_holes).difference(light_geom)

    features = []
    if not light_geom.is_empty:
        features.append(
            {
                "type": "Feature",
                "geometry": mapping(_drawn(light_geom)),
                "properties": {"tier": "light"},
            }
        )
    if not dark_geom.is_empty:
        features.append(
            {
                "type": "Feature",
                "geometry": mapping(_drawn(dark_geom)),
                "properties": {"tier": "dark"},
            }
        )

    return {
        "type": "FeatureCollection",
        "features": features,
    }


def covered_from_feeds(feeds_path: Path, loaded: list[str] | None = None) -> set[str]:
    """Countries of the feeds in a feeds.toml, limited to the `loaded` ones if given."""
    return {
        cfg.country
        for name, cfg in load_feeds(feeds_path).items()
        if loaded is None or name in loaded
    }
