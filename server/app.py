import gzip
import json
import re
import unicodedata
from datetime import datetime
from email.utils import parsedate
from pathlib import Path
from threading import Thread
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from starlette.datastructures import Headers
from starlette.responses import FileResponse, RedirectResponse, Response

from server.booking import booking_config, booking_partner, booking_prefix, booking_target
from server.router import ALL_KINDS, LONG_DISTANCE, REGIONAL, Answer, Busy, Router, Timetable

Kinds = Literal["all", "long", "regional"]
KINDS = {"all": ALL_KINDS, "long": LONG_DISTANCE, "regional": REGIONAL}
# The busiest starts are worked out before anybody asks.
PREPARED_STARTS = 100

# Browsers ask every time and get a 304 while the ETag matches: station ids change with
# each weekly refresh, so an old file next to a new one would point at missing stations.
CACHE_CONTROL = "public, no-cache"

# Headers a 304 should carry, mirroring starlette.staticfiles.NotModifiedResponse
# (representation metadata only - no Content-Encoding/Content-Length, there's no body).
_NOT_MODIFIED_HEADERS = (
    "cache-control", "content-location", "date", "etag", "expires", "last-modified", "vary",
)


def _is_not_modified(response_headers, request_headers) -> bool:
    """Mirrors starlette.staticfiles.StaticFiles.is_not_modified: FileResponse
    itself sets ETag/Last-Modified but does not evaluate conditional request
    headers, so this is done by hand for the manually-built FileResponses
    below."""
    if_none_match = request_headers.get("if-none-match")
    if if_none_match:
        etag = response_headers.get("etag")
        return etag in [tag.strip().removeprefix("W/") for tag in if_none_match.split(",")]
    if_modified_since_raw = request_headers.get("if-modified-since")
    last_modified_raw = response_headers.get("last-modified")
    if if_modified_since_raw and last_modified_raw:
        if_modified_since = parsedate(if_modified_since_raw)
        last_modified = parsedate(last_modified_raw)
        if (
            if_modified_since is not None
            and last_modified is not None
            and if_modified_since >= last_modified
        ):
            return True
    return False


def _artifact_response(
    request: Request, path: Path, missing_status: int, missing_detail: str
) -> Response:
    """Serve a pipeline-written JSON artifact plus its pre-gzipped `.json.gz`
    sibling (see pipeline/artifacts.py) with ETag/Last-Modified/Cache-Control,
    honouring If-None-Match / If-Modified-Since with a 304.

    Deploys wipe `data/out` and rebuild it from scratch, so the pipeline
    always writes the plain file and its `.gz` sibling together: a present
    `.json` with a missing or stale `.gz` means something is broken and is
    surfaced loudly (500), never silently served from the plain file.
    Absence of the plain file itself (pipeline never ran / nothing to serve)
    keeps the caller's existing 404/503 status.
    """
    if not path.exists():
        raise HTTPException(status_code=missing_status, detail=missing_detail)

    headers = {"Cache-Control": CACHE_CONTROL, "Vary": "Accept-Encoding"}
    serve_path = path
    if "gzip" in request.headers.get("accept-encoding", ""):
        gz_path = path.with_name(path.name + ".gz")
        gz_stat = gz_path.stat() if gz_path.exists() else None
        if gz_stat is None or gz_stat.st_mtime < path.stat().st_mtime:
            raise HTTPException(
                status_code=500,
                detail=f"pipeline artifact {gz_path.name} missing or stale",
            )
        serve_path = gz_path
        headers["Content-Encoding"] = "gzip"

    response = FileResponse(
        serve_path, media_type="application/json", stat_result=serve_path.stat(), headers=headers,
    )
    if _is_not_modified(response.headers, request.headers):
        return Response(
            status_code=304,
            headers={
                k: v for k, v in response.headers.items() if k.lower() in _NOT_MODIFIED_HEADERS
            },
        )
    return response


_stations_cache: dict[Path, tuple[float, list[dict]]] = {}


def _cached_stations(data_dir: Path) -> list[dict]:
    """Parsed `stations.json["stations"]`, re-parsed only when the file's
    mtime changes (the per-keystroke search path used to re-read+re-parse it
    on every call)."""
    path = data_dir / "stations.json"
    if not path.exists():
        raise HTTPException(status_code=503, detail="Pipeline has never run - no data available")
    mtime = path.stat().st_mtime
    cached = _stations_cache.get(path)
    if cached is None or cached[0] != mtime:
        stations = json.loads(path.read_text(encoding="utf-8"))["stations"]
        _stations_cache[path] = (mtime, stations)
    return _stations_cache[path][1]


_trainline_ids_cache: dict[Path, tuple[tuple[int, int, int], dict[str, str]]] = {}


def _cached_trainline_ids(data_dir: Path) -> dict[str, str]:
    """`trainline_ids.json` for the live slot; {} if the pipeline hasn't written one."""
    path = data_dir / "trainline_ids.json"
    try:
        stat = path.stat()
    except FileNotFoundError:
        return {}
    key = (stat.st_ino, stat.st_mtime_ns, stat.st_size)
    cached = _trainline_ids_cache.get(path)
    if cached is None or cached[0] != key:
        _trainline_ids_cache[path] = (key, json.loads(path.read_text(encoding="utf-8")))
    return _trainline_ids_cache[path][1]


_positions_cache: dict[Path, tuple[float, dict[str, int]]] = {}


def _station_positions(data_dir: Path) -> dict[str, int]:
    """Station id -> its number in the timetable: main stations first, then the small ones."""
    stations = _cached_stations(data_dir)
    mtime = _stations_cache[data_dir / "stations.json"][0]
    cached = _positions_cache.get(data_dir)
    if cached is None or cached[0] != mtime:
        small = data_dir / "small_stations.json"
        if small.exists():
            stations = [*stations, *json.loads(small.read_text(encoding="utf-8"))["stations"]]
        _positions_cache[data_dir] = (mtime, {s["id"]: i for i, s in enumerate(stations)})
    return _positions_cache[data_dir][1]


# Letters NFKD leaves whole, so "bialystok" finds "Białystok".
_FOLD = str.maketrans({"ł": "l", "ø": "o", "đ": "d", "æ": "ae", "œ": "oe", "ß": "ss"})


def normalize(s: str) -> str:
    decomposed = unicodedata.normalize("NFKD", s.lower().translate(_FOLD))
    return "".join(c for c in decomposed if not unicodedata.combining(c)).lower()


# Query-name equivalences for search, applied as query expansion (never stored).
# Left: what a user types (English/German exonym, or ae/oe/ue keyboard
# transliteration that NFKD folding cannot produce); right: the normalize()d
# form of a station name actually present in the data. Evidence: verified via
# the `uv run python` snippet importing server.app.normalize over the 1,725
# station 2026-07-13 output. Match counts: a coruna=1, aachen=2, antwerpen=1,
# barcelona=1, basel=2, bern=6, bratislava=2, braunschweig=1, bruxelles=2,
# bucuresti=1, den haag=3, dusseldorf=1, frankfurt=7, gdansk=5, geneve=4,
# girona=1, hannover=2, koblenz=1, koln=3, krakow=3, kobenhavn=2, lleida=1,
# luzern=1, lviv=1, lyon=4, mainz=1, marseille=2, milano=2, munchen=1,
# nurnberg=1, poznan=1, praha=4, regensburg=1, rijeka=1, roma=2,
# s-hertogenbosch=1, sevilla=1, strasbourg=1, szczecin=3, venezia=2,
# vlissingen=2, warszawa=4, wien=7, wroclaw=2, wurzburg=1, zagreb=1,
# zaragoza=1, zurich=5, lodz=6. No entries dropped.
EXONYMS = {
    # --- Cities with groups in cities.toml & major capitals ---

    # Warszawa
    "warsaw": "warszawa",
    "warschau": "warszawa",
    "varsovie": "warszawa",
    "varsavia": "warszawa",
    "varsovia": "warszawa",

    # Praha
    "prague": "praha",
    "prag": "praha",
    "praga": "praha",
    "praag": "praha",

    # Wien
    "vienna": "wien",
    "vienne": "wien",
    "viena": "wien",
    "wenen": "wien",

    # München
    "munich": "munchen",
    "muenchen": "munchen",
    "monaco di baviera": "munchen",

    # Köln
    "cologne": "koln",
    "koeln": "koln",
    "colonia": "koln",
    "keulen": "koln",

    # Bruxelles
    "brussels": "bruxelles",
    "brussel": "bruxelles",
    "bruessel": "bruxelles",
    "bruselas": "bruxelles",

    # København
    "copenhagen": "kobenhavn",
    "kopenhagen": "kobenhavn",
    "copenhague": "kobenhavn",
    "copenaghen": "kobenhavn",

    # Roma
    "rome": "roma",
    "rom": "roma",

    # Milano
    "milan": "milano",
    "mailand": "milano",
    "milaan": "milano",

    # Firenze
    "florence": "firenze",
    "florenz": "firenze",
    "florencia": "firenze",

    # Venezia
    "venice": "venezia",
    "venedig": "venezia",
    "venise": "venezia",
    "venecia": "venezia",
    "venetie": "venezia",

    # Lisboa
    "lisbon": "lisboa",
    "lissabon": "lisboa",
    "lisbonne": "lisboa",
    "lisbona": "lisboa",

    # Paris
    "parigi": "paris",

    # Berlin
    "berlijn": "berlin",

    # Zürich
    "zuerich": "zurich",
    "zurigo": "zurich",

    # Frankfurt
    "francfort": "frankfurt",

    # Hamburg
    "hambourg": "hamburg",
    "hamburgo": "hamburg",
    "amburgo": "hamburg",

    # Den Haag
    "the hague": "den haag",
    "la haye": "den haag",
    "la haya": "den haag",
    "l'aia": "den haag",
    "sgravenhage": "den haag",
    "'s-gravenhage": "den haag",

    # --- Other Capitals ---

    # Bern
    "berne": "bern",
    "berna": "bern",

    # London
    "londres": "london",
    "londra": "london",
    "londen": "london",

    # Kyjiw
    "kyiv": "kyjiw",
    "kiev": "kyjiw",

    # București
    "bucharest": "bucuresti",
    "bukarest": "bucuresti",
    "bucarest": "bucuresti",
    "boekarest": "bucuresti",

    # Luxembourg
    "luxemburg": "luxembourg",
    "lussemburgo": "luxembourg",
    "luxemburgo": "luxembourg",

    # Ljubljana
    "laibach": "ljubljana",
    "lubiana": "ljubljana",

    # Zagreb
    "agram": "zagreb",
    "zagabria": "zagreb",

    # Bratislava
    "pressburg": "bratislava",
    "presburgo": "bratislava",

    # --- Other Cities / Towns ---

    # Nürnberg
    "nuremberg": "nurnberg",
    "nuernberg": "nurnberg",

    # Würzburg
    "wuerzburg": "wurzburg",

    # Düsseldorf
    "duesseldorf": "dusseldorf",

    # Genève
    "geneva": "geneve",
    "genf": "geneve",

    # Barcelona
    "barcelone": "barcelona",

    # Antwerpen
    "antwerp": "antwerpen",

    # Lyon
    "lyons": "lyon",

    # Marseille
    "marseilles": "marseille",

    # Sevilla
    "seville": "sevilla",

    # Aachen
    "aix-la-chapelle": "aachen",

    # Regensburg
    "ratisbon": "regensburg",

    # Braunschweig
    "brunswick": "braunschweig",

    # Hannover
    "hanover": "hannover",

    # Koblenz
    "coblenz": "koblenz",

    # Mainz
    "mayence": "mainz",

    # Strasbourg
    "strassburg": "strasbourg",

    # Basel
    "bale": "basel",

    # Luzern
    "lucerne": "luzern",

    # Gdańsk
    "danzig": "gdansk",

    # Wrocław
    "breslau": "wroclaw",

    # Szczecin
    "stettin": "szczecin",

    # Poznań
    "posen": "poznan",

    # Kraków
    "cracow": "krakow",

    # Łódź

    # Zaragoza
    "saragossa": "zaragoza",

    # Girona
    "gerona": "girona",

    # Lleida
    "lerida": "lleida",

    # A Coruña
    "corunna": "a coruna",

    # 's-Hertogenbosch
    "bois-le-duc": "s-hertogenbosch",

    # Vlissingen
    "flushing": "vlissingen",

    # Lviv
    "lemberg": "lviv",

    # Rijeka
    "fiume": "rijeka",
}


def _query_variants(nq: str) -> set[str]:
    """The normalized query plus exonym translations.

    A user mid-word ("vien") must already hit the exonym, so any key the query
    prefixes contributes its translation; a query that starts with a key
    ("barcelona sants") contributes the key replaced by its translation.
    3-char minimum avoids flooding short queries with unrelated variants.
    """
    variants = {nq}
    if len(nq) < 3:
        return variants
    for key, native in EXONYMS.items():
        if key.startswith(nq):
            variants.add(native)
        elif nq.startswith(key):
            variants.add(nq.replace(key, native, 1))
    return variants


_bus_reach_ids_cache: dict[Path, tuple[float, set[str]]] = {}


def _bus_reach_ids_on_disk(data_dir: Path) -> set[str]:
    if not data_dir.is_dir():
        return set()
    return {p.stem.removeprefix("bus_reach_") for p in data_dir.glob("bus_reach_*.json")}


def _cached_bus_reach_ids(data_dir: Path) -> set[str]:
    if not data_dir.is_dir():
        return set()
    mtime = data_dir.stat().st_mtime
    cached = _bus_reach_ids_cache.get(data_dir)
    if cached is None or cached[0] != mtime:
        _bus_reach_ids_cache[data_dir] = (mtime, _bus_reach_ids_on_disk(data_dir))
    return _bus_reach_ids_cache[data_dir][1]


class _NormalizeAcceptEncoding:
    """Reduce Accept-Encoding to "gzip" or nothing for the rare clients that send
    "GZIP" or "gzip;q=0", because the checks further in only look for "gzip"."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            value = Headers(scope=scope).get("accept-encoding", "")
            refused = re.search(r"gzip\s*;\s*q=0(\.0*)?\s*(,|$)", value, re.IGNORECASE)
            if refused or ("gzip" in value.lower() and "gzip" not in value):
                headers = [h for h in scope["headers"] if h[0] != b"accept-encoding"]
                if not refused:
                    headers.append((b"accept-encoding", b"gzip"))
                scope = {**scope, "headers": headers}
        await self.app(scope, receive, send)


def create_app(data_dir: Path, prepared_starts: int = 0) -> FastAPI:
    app = FastAPI(title="onestopeurope")
    router = Router(data_dir, on_new_timetable=lambda: [
        i for i, s in sorted(enumerate(_cached_stations(data_dir)),
                             key=lambda item: -item[1].get("n_routes", 0))[:prepared_starts]
    ])
    if prepared_starts:
        Thread(target=router.timetable, daemon=True).start()  # don't wait for the first visitor
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"])
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)
    app.add_middleware(_NormalizeAcceptEncoding)  # added last, so it runs first

    @app.get("/api/stations")
    def stations(request: Request) -> Response:
        return _artifact_response(
            request, data_dir / "stations.json",
            503, "Pipeline has never run - no data available",
        )

    @app.get("/api/stations/small")
    def small_stations(request: Request) -> Response:
        """The stations with only local trains, numbered on from the last one of /api/stations."""
        return _artifact_response(
            request, data_dir / "small_stations.json", 404, "No small stations")

    @app.get("/api/stations/search")
    def search(q: str = Query(max_length=128), limit: int = Query(10, ge=1, le=50)) -> dict:
        variants = _query_variants(normalize(q))
        scored = []
        for s in _cached_stations(data_dir):
            if not s["has_reach"]:
                continue
            name = normalize(s["name"])
            tier = None
            for v in variants:
                if name.startswith(v):
                    cand = 0
                elif v in name:
                    cand = 1
                else:
                    continue
                tier = cand if tier is None else min(tier, cand)
            if tier is not None:
                # Rank: prefix over substring, then station importance (capitals
                # first, then reach breadth), then shorter name. Importance beats
                # name length so a big hub wins a same-prefix tie over a minor
                # station with a shorter name (Barcelona > Barcelos), and the
                # capital term keeps Roma above the bigger-by-reach Romanshorn.
                key = (tier, 0 if s.get("is_capital") else 1, -s.get("n_dest", 0), len(name))
                scored.append((key, s))
        scored.sort(key=lambda x: x[0])
        return {"stations": [s for _, s in scored[:limit]]}

    def find(station_id: str) -> tuple[Timetable, int]:
        timetable = router.timetable()
        position = _station_positions(data_dir).get(station_id)
        if timetable is None or position is None:
            raise HTTPException(status_code=404, detail=f"No data for station {station_id}")
        return timetable, position

    def computed(
        request: Request, timetable: Timetable, origin: int, kinds: str, counts: bool = False,
    ) -> Answer:
        # The web server in front puts the visitor's address first.
        visitor = request.headers.get("x-forwarded-for", "").partition(",")[0].strip()
        try:
            return router.answer(timetable, origin, KINDS[kinds], visitor, counts)
        except Busy:
            raise HTTPException(
                status_code=503, detail="Too many searches at once", headers={"Retry-After": "5"},
            ) from None

    @app.get("/api/journeys/{station_id}")
    def journeys(request: Request, station_id: str, kinds: Kinds = "all") -> Response:
        """The best journeys to everywhere, in the compact form of web/src/lib/journeys.ts."""
        timetable, origin = find(station_id)
        headers = {
            "Cache-Control": CACHE_CONTROL, "Vary": "Accept-Encoding",
            "ETag": f'"{timetable.version}"',
        }
        unchanged = Response(status_code=304, headers=headers)
        if _is_not_modified(unchanged.headers, request.headers):
            return unchanged
        body = computed(request, timetable, origin, kinds).gzipped
        if "gzip" in request.headers.get("accept-encoding", ""):
            headers["Content-Encoding"] = "gzip"
        else:
            body = gzip.decompress(body)
        return Response(body, media_type="application/json", headers=headers)

    @app.get("/api/journeys/{station_id}/{destination_id}")
    def journey_details(
        request: Request, station_id: str, destination_id: str, kinds: Kinds = "all",
    ) -> dict:
        """How often the journeys to one destination run."""
        timetable, origin = find(station_id)
        _, destination = find(destination_id)
        return computed(request, timetable, origin, kinds, counts=True).details(destination)

    @app.get("/api/meta")
    def meta(request: Request) -> Response:
        return _artifact_response(
            request, data_dir / "meta.json",
            503, "Pipeline has never run - no data available",
        )

    @app.get("/api/coverage")
    def coverage(request: Request) -> Response:
        return _artifact_response(request, data_dir / "coverage.json", 404, "No coverage data")

    @app.get("/api/cities")
    def cities(request: Request) -> Response:
        return _artifact_response(request, data_dir / "cities.json", 404, "No cities data")

    @app.get("/api/network")
    def network(request: Request) -> Response:
        return _artifact_response(request, data_dir / "network.json", 404, "No main lines")

    @app.get("/api/bus/stations")
    def bus_stations(request: Request) -> Response:
        return _artifact_response(
            request, data_dir / "bus_stations.json", 404, "No bus data available",
        )

    @app.get("/api/bus/reach/{station_id}")
    def bus_reach(request: Request, station_id: str) -> Response:
        if station_id not in _cached_bus_reach_ids(data_dir):
            raise HTTPException(status_code=404, detail=f"No bus data for station {station_id}")
        return _artifact_response(
            request, data_dir / f"bus_reach_{station_id}.json",
            404, f"No bus data for station {station_id}",
        )

    @app.get("/api/book")
    def book(
        from_id: str = Query("", alias="from", max_length=128),
        to_id: str = Query("", alias="to", max_length=128),
        date: str = Query("", max_length=128),
    ) -> RedirectResponse:
        today = datetime.now(ZoneInfo("Europe/Berlin")).date()
        url, matched = booking_target(
            from_id, to_id, date, _cached_trainline_ids(data_dir), today,
            booking_prefix(), partner=booking_partner(),
        )
        # Click log (grep BOOK in `docker logs`): the traffic figure affiliate
        # programmes ask for. !r escapes control chars so a query can't forge lines.
        print(f"BOOK from={from_id!r} to={to_id!r} date={date!r} matched={str(matched).lower()}",
              flush=True)
        return RedirectResponse(url, status_code=302)

    @app.get("/api/config")
    def config(response: Response) -> dict:
        # Read per request so an env change needs only a container restart.
        response.headers["Cache-Control"] = "no-cache"
        return booking_config()

    return app


app = create_app(Path("data/out"), PREPARED_STARTS)
