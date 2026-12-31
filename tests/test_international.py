"""Known international trajectories as regression guards.

User-reported gaps (2026-07-09 feedback): border-split through-trains must stay
joined (pipeline/through.py) and foreign stations must carry their geographic
country (pipeline/geo.py). These tests validate the real pipeline OUTPUT and are
skipped on fresh clones without it; the unit suites validate the logic.

Deliberately NOT asserted: Berlin<->Warszawa. The EC 95 German half (Rzepin ->
Berlin Gesundbrunnen) runs 0x on sample date 2026-07-14 (construction); the
connection is genuinely absent from this data snapshot.
"""

import functools
import json
import math
from pathlib import Path

import pytest

from server.app import EXONYMS, normalize

GRAPH = Path("data/graph")
OUT = Path("data/out")

_needs_data = pytest.mark.skipif(
    not (GRAPH / "trips.json").exists() or not (GRAPH / "stations.json").exists(),
    reason="real pipeline output not present",
)

# Stations identified by (name, lat, lon) instead of volatile feed ids so
# feed refreshes do not break the suite.
WIEN = ("Wien Hbf", 48.1851, 16.3771)
BUDAPEST_KELETI = ("Budapest-Keleti", 47.5004, 19.0840)
VENEZIA_SL = ("Venezia Santa Lucia", 45.4424, 12.3197)
VILLACH = ("Villach Hbf", 46.6186, 13.8484)
BERLIN = ("Berlin Hbf", 52.5256, 13.3691)
PRAHA = ("Praha hl.n.", 50.0831, 14.4360)
WARSZAWA = ("Warszawa Centralna", 52.2289, 21.0032)
BARCELONA_SANTS = ("Barcelona-Sants", 41.3790, 2.1398)


@functools.cache
def _trips():
    return json.loads((GRAPH / "trips.json").read_text(encoding="utf-8"))["trips"]


@functools.cache
def _stations():
    return json.loads((GRAPH / "stations.json").read_text(encoding="utf-8"))["stations"]


def _dist_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    x = math.radians(lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2))
    y = math.radians(lat2 - lat1)
    return math.hypot(x, y) * 6_371_000


def _find_station(
    name: str,
    lat: float,
    lon: float,
    *,
    max_km: float = 2.0,
    stations: list[dict] | None = None,
) -> dict:
    want = normalize(name)
    pool = _stations() if stations is None else stations
    candidates = [
        (_dist_m(lat, lon, s["lat"], s["lon"]), s)
        for s in pool
        if normalize(s["name"]) == want
    ]
    nearby = [(d, s) for d, s in candidates if d <= max_km * 1000]
    if not nearby:
        raise AssertionError(
            f"station {name!r} near ({lat}, {lon}) not found within {max_km} km "
            f"(name matches: {[(s['id'], round(d)) for d, s in candidates]})"
        )
    nearby.sort(key=lambda pair: pair[0])
    return nearby[0][1]


def _serves(trip, station_id):
    return any(s["station"] == station_id for s in trip["stops"])


def test_find_station_matches_name_and_coords():
    sample = [
        {"id": "far", "name": "Praha hl.n.", "lat": 50.0614, "lon": 14.4353},
        {"id": "near", "name": "Praha hl.n.", "lat": 50.0831, "lon": 14.4360},
        {"id": "accent", "name": "München Hbf", "lat": 48.1402, "lon": 11.5583},
    ]
    assert _find_station("Praha hl.n.", 50.083, 14.436, stations=sample)["id"] == "near"
    assert _find_station("Munchen Hbf", 48.140, 11.558, stations=sample)["id"] == "accent"
    with pytest.raises(AssertionError, match="not found"):
        _find_station("Praha hl.n.", 48.0, 11.0, stations=sample)


@_needs_data
@pytest.mark.parametrize(
    ("a_spec", "b_spec"),
    [(WIEN, BUDAPEST_KELETI), (VILLACH, VENEZIA_SL), (BERLIN, PRAHA)],
    ids=["wien-budapest", "villach-venezia", "berlin-praha"],
)
def test_direct_international_trip_exists(a_spec, b_spec):
    a = _find_station(*a_spec)["id"]
    b = _find_station(*b_spec)["id"]
    assert any(_serves(t, a) and _serves(t, b) for t in _trips())


@_needs_data
def test_foreign_station_countries_are_geographic():
    assert _find_station(*PRAHA)["country"] == "CZ"
    assert _find_station(*VENEZIA_SL)["country"] == "IT"
    assert _find_station(*BUDAPEST_KELETI)["country"] == "HU"
    assert _find_station(*WARSZAWA)["country"] == "PL"
    assert _find_station(*WIEN)["country"] == "AT"
    assert _find_station(*BERLIN)["country"] == "DE"


@_needs_data
def test_exonym_targets_exist():
    # Present in the production dataset but not in the committed sample build
    # (Trenitalia zip absent locally; sample predates full CP coverage).
    # Both verified against the live /api/stations on 2026-07-16.
    live_only = {"firenze", "lisboa"}
    names = [normalize(s["name"]) for s in _stations()]
    for native in sorted(set(EXONYMS.values()) - live_only):
        assert any(native in n for n in names), f"exonym target {native!r} matches no station"


@_needs_data
def test_berlin_praha_direct_reach():
    berlin = _find_station(*BERLIN)["id"]
    praha = _find_station(*PRAHA)["id"]
    reach_path = OUT / f"reach_{berlin}.json"
    if not reach_path.exists():
        pytest.skip("no Berlin reach file")
    reach = json.loads(reach_path.read_text(encoding="utf-8"))
    dest = next(d for d in reach["destinations"] if d["id"] == praha)
    # journeys are ascending in train count; EC Berlin->Praha is direct, ~4h15
    assert dest["journeys"][0]["trains"] == 1
    assert dest["journeys"][0]["duration_min"] < 300


@_needs_data
def test_wien_budapest_direct_reach():
    wien = _find_station(*WIEN)["id"]
    budapest = _find_station(*BUDAPEST_KELETI)["id"]
    reach_path = OUT / f"reach_{wien}.json"
    if not reach_path.exists():
        pytest.skip("no Wien reach file")
    reach = json.loads(reach_path.read_text(encoding="utf-8"))
    dest = next(d for d in reach["destinations"] if d["id"] == budapest)
    # direct railjet Wien->Budapest is ~2h40; pre-fix this showed 2 trains / 219 min
    assert dest["journeys"][0]["trains"] == 1
    assert dest["journeys"][0]["duration_min"] < 200


# --- Renfe feed regression guards (2026-07-10) --------------------------------


@_needs_data
def test_barcelona_merged_and_renamed():
    bcn = _find_station(*BARCELONA_SANTS)
    assert bcn["name"] == "Barcelona-Sants"
    assert bcn["country"] == "ES"
    # No duplicate Barcelona station <500 m
    for s in _stations():
        if s["id"] != bcn["id"] and "barcelona" in s["name"].lower():
            assert _dist_m(bcn["lat"], bcn["lon"], s["lat"], s["lon"]) >= 500, (
                f"duplicate Barcelona <500 m: {s['id']} ({s['name']})"
            )


@_needs_data
def test_madrid_barcelona_direct():
    bcn_id = _find_station(*BARCELONA_SANTS)["id"]
    madrid_ids = {s["id"] for s in _stations() if "madrid" in s["name"].lower()}
    direct = [
        t
        for t in _trips()
        if {s["station"] for s in t["stops"]} & madrid_ids
        and bcn_id in {s["station"] for s in t["stops"]}
    ]
    assert len(direct) >= 10, f"expected >=10 Madrid-Barcelona direct trips, got {len(direct)}"
