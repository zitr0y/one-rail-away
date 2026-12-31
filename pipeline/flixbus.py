"""Optional FlixBus layer (design A: buses only, up to 2 buses).

Reads FlixBus routes (`route_type=3`, names starting with `FlixBus`) from the
existing `flix.zip` GTFS feed, matches stops within 300 m and matching city name
onto existing train stations, keeps all other stops as standalone `bus:<id>`
stations, records simple walking links (<= 1000 m) between standalone bus stops
and nearby train stations, and writes pre-gzipped `bus_stations.json` and
`bus_reach_<id>.json` files into `out_dir`.

Train files are never modified; any missing or broken bus feed is logged and
skipped so the train build can never fail because of buses.
"""

import json
import logging
import os
import re
import tempfile
import unicodedata
from concurrent.futures import ProcessPoolExecutor
from datetime import UTC, date, datetime
from pathlib import Path

from pipeline.artifacts import write_json_with_gzip
from pipeline.build import _rare_direct_trips, validate
from pipeline.cities import ResolvedTransfer
from pipeline.compute import _aggregate_reach, station_display_offsets
from pipeline.config import FeedConfig
from pipeline.geo import ASSET, assign_countries, load_countries
from pipeline.gtfs import (
    RawStop,
    calendar_absent_from_week,
    calendar_active_services,
    calendar_window,
    load_calendar,
    load_feed_days,
)
from pipeline.merge import _dist_m
from pipeline.models import ReachFile, Station, StopTime, Trip
from pipeline.sampling import service_week_dates

logger = logging.getLogger(__name__)

BUS_MAX_LEGS = 2
BUS_TRAIN_MATCH_M = 300.0
BUS_WALK_TRAIN_M = 1000.0
BUS_WALK_BUS_M = 300.0
COASTAL_COUNTRY_FALLBACK_M = 50_000.0
WALK_SPEED_M_PER_MIN = 80.0

FLIXBUS_CFG = FeedConfig(
    url="",
    country="",
    license="ODbL 1.0 (Flix open data)",
    route_allow=[r"^FlixBus\b"],
    route_types=["3"],
)

_FOLD = str.maketrans({"ł": "l", "ø": "o", "đ": "d", "æ": "ae", "œ": "oe", "ß": "ss"})

# Common English/German/French exonyms -> native ASCII-folded city name, used
# solely to confirm a <=300 m bus stop shares its city with a train station.
_CITY_EXONYMS = {
    "antwerp": "antwerpen",
    "athens": "athina",
    "barcelone": "barcelona",
    "basle": "basel",
    "belgrade": "beograd",
    "berne": "bern",
    "breslau": "wroclaw",
    "brussels": "bruxelles",
    "brunswick": "braunschweig",
    "bucharest": "bucuresti",
    "coblenz": "koblenz",
    "cologne": "koln",
    "copenhagen": "kobenhavn",
    "cracow": "krakow",
    "danzig": "gdansk",
    "duesseldorf": "dusseldorf",
    "florence": "firenze",
    "geneva": "geneve",
    "genoa": "genova",
    "gothenburg": "goteborg",
    "hanover": "hannover",
    "kiev": "kyjiw",
    "koeln": "koln",
    "kyiv": "kyjiw",
    "lisbon": "lisboa",
    "lucerne": "luzern",
    "lyons": "lyon",
    "marseilles": "marseille",
    "mayence": "mainz",
    "milan": "milano",
    "muenchen": "munchen",
    "munich": "munchen",
    "naples": "napoli",
    "nuernberg": "nurnberg",
    "nuremberg": "nurnberg",
    "padua": "padova",
    "posen": "poznan",
    "prague": "praha",
    "ratisbon": "regensburg",
    "rome": "roma",
    "saragossa": "zaragoza",
    "seville": "sevilla",
    "stettin": "szczecin",
    "the hague": "den haag",
    "turin": "torino",
    "venice": "venezia",
    "vienna": "wien",
    "warsaw": "warszawa",
    "wuerzburg": "wurzburg",
    "zuerich": "zurich",
}


def _fold_name(name: str) -> str:
    decomposed = unicodedata.normalize("NFKD", name.lower().translate(_FOLD))
    return "".join(c for c in decomposed if not unicodedata.combining(c))


def _city_token(name: str) -> str:
    s = _fold_name(name)
    for sep in ("(", ",", "-", "/"):
        s = s.split(sep)[0].strip()
    if s in _CITY_EXONYMS:
        s = _CITY_EXONYMS[s]
    words = re.findall(r"[a-z0-9]+", s)
    if not words:
        return ""
    return _CITY_EXONYMS.get(words[0], words[0])


def city_matches(bus_name: str, train_name: str) -> bool:
    """True when a bus stop and train station share the same city name."""
    bn = _fold_name(bus_name)
    tn = _fold_name(train_name)
    b_tok = _city_token(bus_name)
    t_tok = _city_token(train_name)
    if b_tok and t_tok:
        if b_tok == t_tok:
            return True
        if len(b_tok) >= 3 and b_tok in tn:
            return True
        if len(t_tok) >= 3 and t_tok in bn:
            return True
    for exonym, native in _CITY_EXONYMS.items():
        if bn.startswith(exonym) and native in tn:
            return True
        if tn.startswith(exonym) and native in bn:
            return True
    return False


def match_bus_stops(
    raw_stops: dict[str, RawStop],
    train_stations: list[Station],
) -> tuple[dict[str, str], list[Station]]:
    """Map raw bus stop_ids onto either a co-located train station (<=300 m,
    matching city name) or a fresh standalone `bus:<stop_id>` station."""
    bus_map: dict[str, str] = {}
    bus_only: list[Station] = []
    for sid, st in raw_stops.items():
        if st.lat is None or st.lon is None:
            continue
        best_dist = BUS_TRAIN_MATCH_M + 1.0
        best_train: Station | None = None
        for ts in train_stations:
            if abs(ts.lat - st.lat) > 0.004:
                continue
            dist = _dist_m(st.lat, st.lon, ts.lat, ts.lon)
            if dist <= BUS_TRAIN_MATCH_M and dist < best_dist and city_matches(st.name, ts.name):
                best_dist = dist
                best_train = ts
        if best_train is not None:
            bus_map[sid] = best_train.id
        else:
            cid = f"bus:{sid}"
            bus_map[sid] = cid
            bus_only.append(
                Station(
                    id=cid,
                    name=" ".join(st.name.split()),
                    lat=st.lat,
                    lon=st.lon,
                    country="",
                )
            )
    return bus_map, bus_only


def _assign_bus_countries(bus_stations: list[Station], train_stations: list[Station]) -> None:
    """Assign ISO2 countries to standalone bus stops via Natural Earth polygons,
    falling back to the nearest country-bearing station within 50 km for coastal
    stops outside the 50m polygon."""
    if not bus_stations:
        return
    assign_countries(bus_stations, load_countries(ASSET), [])
    known = [s for s in (*train_stations, *bus_stations) if s.country]
    for st in bus_stations:
        if st.country:
            continue
        best_d = COASTAL_COUNTRY_FALLBACK_M + 1.0
        best_country = ""
        for ref in known:
            if abs(ref.lat - st.lat) > 0.6:
                continue
            d = _dist_m(st.lat, st.lon, ref.lat, ref.lon)
            if d < best_d:
                best_d = d
                best_country = ref.country
        if best_country:
            st.country = best_country


def build_train_walks(
    bus_stations: list[Station],
    train_stations: list[Station],
) -> list[dict[str, object]]:
    """Simple walking links between standalone bus stops and their nearest train
    station within BUS_WALK_TRAIN_M (1 km)."""
    walks: list[dict[str, object]] = []
    for bs in sorted(bus_stations, key=lambda s: s.id):
        best_d = BUS_WALK_TRAIN_M + 1.0
        best_ts: Station | None = None
        for ts in train_stations:
            if abs(ts.lat - bs.lat) > 0.012:
                continue
            d = _dist_m(bs.lat, bs.lon, ts.lat, ts.lon)
            if d <= BUS_WALK_TRAIN_M and d < best_d:
                best_d = d
                best_ts = ts
        if best_ts is not None:
            minutes = max(3, round(best_d / WALK_SPEED_M_PER_MIN))
            walks.append({"bus_id": bs.id, "train_id": best_ts.id, "minutes": minutes})
    return walks


def _bus_footpaths(bus_stations: list[Station]) -> list[ResolvedTransfer]:
    """Walking transfers between distinct bus stops within BUS_WALK_BUS_M (300 m)
    so opposite-side or adjacent-stand transfers work inside bus routing."""
    footpaths: list[ResolvedTransfer] = []
    ordered = sorted(bus_stations, key=lambda s: s.id)
    for i, a in enumerate(ordered):
        for b in ordered[i + 1 :]:
            if abs(a.lat - b.lat) > 0.004:
                continue
            d = _dist_m(a.lat, a.lon, b.lat, b.lon)
            if d <= BUS_WALK_BUS_M:
                # At least 10 min (matching standard transfer_min).
                minutes = max(10, round(d / WALK_SPEED_M_PER_MIN) + 5)
                footpaths.append((a.id, b.id, minutes * 60, "walk"))
    return footpaths


def _remap_bus_trips(trips: list[Trip], bus_map: dict[str, str]) -> list[Trip]:
    """Remap raw FlixBus trips to canonical ids, collapse consecutive identical
    stops (when two bus bays merged onto one train station), validate times, and
    tag every trip with `mode="bus"`."""
    kept: list[Trip] = []
    for t in trips:
        stops: list[StopTime] = []
        for s in t.stops:
            canonical = bus_map.get(s.station)
            if canonical is None:
                continue
            if stops and stops[-1].station == canonical:
                prev = stops[-1]
                stops[-1] = StopTime(station=canonical, arr=prev.arr, dep=max(prev.dep, s.dep))
            else:
                stops.append(StopTime(station=canonical, arr=s.arr, dep=s.dep))
        if len(stops) < 2:
            continue
        candidate = Trip(
            trip_id=t.trip_id,
            train=t.train,
            stops=stops,
            feeds=["flixbus"],
            mode="bus",
        )
        if not validate([], [candidate]):
            kept.append(candidate)
    return kept


def _bus_route_counts(trips_by_date: dict[str, list[Trip]]) -> dict[str, int]:
    routes: dict[str, set[frozenset[str]]] = {}
    for trips in trips_by_date.values():
        for t in trips:
            key = frozenset((t.stops[0].station, t.stops[-1].station))
            for st in t.stops:
                routes.setdefault(st.station, set()).add(key)
    return {sid: len(keys) for sid, keys in routes.items()}


def _write_bus_reach(
    trips_by_date: dict[str, list[Trip]],
    station_id: str,
    out_dir: Path,
    sample_date: str,
    now: str,
    extra_trips: list[Trip],
    footpaths: list[ResolvedTransfer],
    display_offsets: dict[str, int],
) -> int:
    destinations = _aggregate_reach(
        trips_by_date,
        station_id,
        feed_validity_by_date=None,
        extra_trips=extra_trips,
        footpaths=footpaths,
        display_offsets=display_offsets,
        max_trains=BUS_MAX_LEGS,
    )
    if not destinations:
        return 0
    rf = ReachFile(
        origin=station_id,
        computed_at=now,
        sample_date=sample_date,
        destinations=destinations,
    )
    write_json_with_gzip(
        out_dir / f"bus_reach_{station_id}.json",
        rf.model_dump_json(by_alias=True),
    )
    return len(destinations)


_worker_trips_by_date: dict[str, list[Trip]] = {}
_worker_extra_trips: list[Trip] = []
_worker_footpaths: list[ResolvedTransfer] = []
_worker_display_offsets: dict[str, int] = {}


def _bus_worker_init(
    trips_file: str,
    footpaths: list[ResolvedTransfer],
    display_offsets: dict[str, int],
) -> None:
    global _worker_trips_by_date, _worker_extra_trips
    global _worker_footpaths, _worker_display_offsets
    raw = json.loads(Path(trips_file).read_text(encoding="utf-8"))
    _worker_trips_by_date = {
        day: [Trip(**t) for t in trips] for day, trips in raw["trips_by_date"].items()
    }
    _worker_extra_trips = [Trip(**t) for t in raw["extra_trips"]]
    _worker_footpaths = footpaths
    _worker_display_offsets = display_offsets


def _bus_compute_one(args: tuple[str, str, str, str]) -> tuple[str, int]:
    station_id, out_dir_str, sample_date, now = args
    return station_id, _write_bus_reach(
        _worker_trips_by_date,
        station_id,
        Path(out_dir_str),
        sample_date,
        now,
        _worker_extra_trips,
        _worker_footpaths,
        _worker_display_offsets,
    )


def _compute_buses_inner(
    flix_zip: Path,
    train_stations: list[Station],
    sample_date_str: str,
    out_dir: Path,
    workers: int | None,
    now: str,
) -> bool:
    sample_date = date.fromisoformat(sample_date_str)
    cal = load_calendar(flix_zip)
    window = calendar_window(cal)
    bus_days = service_week_dates(sample_date, window)
    if window is not None:
        bus_days = [
            day for day in bus_days if window[0] <= day.strftime("%Y%m%d") <= window[1]
        ]
    if not bus_days:
        logger.warning("flixbus: no covered sample dates in %s, skipping bus layer", flix_zip)
        return False

    day_service_ids = {day.isoformat(): calendar_active_services(cal, day) for day in bus_days}
    absent = calendar_absent_from_week(cal, bus_days)
    if absent:
        day_service_ids["_absent"] = absent

    loaded = load_feed_days(flix_zip, FLIXBUS_CFG, day_service_ids)
    extra_stops, extra_raw_trips = loaded.pop("_absent", ([], []))

    raw_stops: dict[str, RawStop] = {}
    for stops, _trips in loaded.values():
        for st in stops:
            raw_stops.setdefault(st.stop_id, st)
    for st in extra_stops:
        raw_stops.setdefault(st.stop_id, st)

    if not raw_stops:
        logger.warning("flixbus: 0 bus stops in %s, skipping bus layer", flix_zip)
        return False

    bus_map, bus_only_all = match_bus_stops(raw_stops, train_stations)
    trips_by_date = {
        day: _remap_bus_trips(trips, bus_map) for day, (_stops, trips) in loaded.items()
    }
    all_week_trips = [t for trips in trips_by_date.values() for t in trips]
    extra_trips = _rare_direct_trips(_remap_bus_trips(extra_raw_trips, bus_map), all_week_trips)

    active_ids = {
        s.station
        for trips in (*trips_by_date.values(), extra_trips)
        for t in trips
        for s in t.stops
    }
    if not active_ids:
        logger.warning("flixbus: 0 valid bus trips in %s, skipping bus layer", flix_zip)
        return False

    bus_only = [s for s in bus_only_all if s.id in active_ids]
    _assign_bus_countries(bus_only, train_stations)

    train_by_id = {s.id: s for s in train_stations}
    active_bus_stations = [
        *[train_by_id[sid] for sid in sorted(active_ids) if sid in train_by_id],
        *bus_only,
    ]
    footpaths = _bus_footpaths(active_bus_stations)
    display_offsets = station_display_offsets(active_bus_stations)
    origins = sorted(active_ids)

    out_dir.mkdir(parents=True, exist_ok=True)
    workers = workers or os.process_cpu_count() or 1
    results: dict[str, int] = {}
    if workers == 1:
        for sid in origins:
            results[sid] = _write_bus_reach(
                trips_by_date,
                sid,
                out_dir,
                sample_date_str,
                now,
                extra_trips,
                footpaths,
                display_offsets,
            )
    else:
        with tempfile.TemporaryDirectory(prefix="ose-bus-") as tmp:
            trips_file = Path(tmp) / "bus_trips.json"
            trips_file.write_text(
                json.dumps(
                    {
                        "trips_by_date": {
                            day: [t.model_dump() for t in trips]
                            for day, trips in trips_by_date.items()
                        },
                        "extra_trips": [t.model_dump() for t in extra_trips],
                    }
                ),
                encoding="utf-8",
            )
            with ProcessPoolExecutor(
                max_workers=workers,
                initializer=_bus_worker_init,
                initargs=(str(trips_file), footpaths, display_offsets),
            ) as pool:
                tasks = [(sid, str(out_dir), sample_date_str, now) for sid in origins]
                for sid, n in pool.map(_bus_compute_one, tasks, chunksize=8):
                    results[sid] = n

    n_routes = _bus_route_counts(trips_by_date)
    written: set[str] = set()
    written_ids: set[str] = set()
    for sid, n in results.items():
        if n:
            written.add(f"bus_reach_{sid}.json")
            written_ids.add(sid)

    for st in bus_only:
        n = results.get(st.id, 0)
        st.n_dest = n
        st.n_routes = n_routes.get(st.id, 0)
        st.has_reach = bool(n)

    pruned = 0
    for path in out_dir.glob("bus_reach_*.json"):
        if path.name not in written:
            path.unlink()
            gz_path = path.with_name(path.name + ".gz")
            if gz_path.exists():
                gz_path.unlink()
            pruned += 1

    shared_ids = sorted(sid for sid in written_ids if sid in train_by_id)
    walks = build_train_walks(bus_only, train_stations)
    write_json_with_gzip(
        out_dir / "bus_stations.json",
        json.dumps(
            {
                "sample_date": sample_date_str,
                "sample_dates": [day.isoformat() for day in bus_days],
                "stations": [s.model_dump() for s in bus_only],
                "shared_ids": shared_ids,
                "walks": walks,
            },
            ensure_ascii=False,
        ),
    )
    print(
        f"flixbus: wrote {len(written)} bus reach files ({len(bus_only)} bus-only stations, "
        f"{len(shared_ids)} shared with train, {len(walks)} train walks), pruned {pruned} stale"
    )
    return True


def compute_buses(
    flix_zip: Path,
    train_stations: list[Station],
    sample_date_str: str,
    out_dir: Path,
    *,
    workers: int | None = None,
    now: str | None = None,
) -> bool:
    """Build and compute the optional FlixBus layer into `out_dir`.

    Returns True when bus files were written, False when skipped or failed.
    Never raises: a missing or broken bus feed must never fail the train build.
    """
    if not flix_zip.exists():
        logger.info("flixbus: %s not found, skipping optional bus layer", flix_zip)
        return False
    ts = now or datetime.now(UTC).isoformat().replace("+00:00", "Z")
    try:
        return _compute_buses_inner(
            flix_zip, train_stations, sample_date_str, out_dir, workers, ts
        )
    except Exception as exc:
        logger.error("flixbus: failed (%r); keeping train output intact", exc)
        return False
