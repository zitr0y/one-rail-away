r"""Hand-verified fixture GTFS world: two feeds (landia, borderia) for pipeline correctness tests.

Stations (UIC): Alpha 1111111, Beta 2222222, Gamma 3333333 (in BOTH feeds — border-station
merge case: landia stop_id "st:3333333", borderia "bs-3333333"), Delta 4444444 (borderia only).

Verified timetable truths (sample date 2026-07-14, a Tuesday; 10-min minimum transfer):
- Alpha->Beta nonstop: best 50 min (IC 101 12:00->12:50); IC 100 (08:00->09:00) also direct;
  direct_per_day = 2.
- Alpha->Gamma nonstop: IC 100 08:00->10:00 = 120 min. The IC 100 -> IC 300 transfer at Beta
  (arr 09:00, dep 09:05) is ILLEGAL (5 min < 10), so no 2-train journey beats the direct.
- Alpha->Delta: only via IC 100 -> TGV 10 (30-min transfer at Gamma, legal, requires the UIC
  merge of Gamma across feeds): 08:00->12:00 = 240 min, 2 trains. Not reachable nonstop.
- Beta->Gamma nonstop: best is IC 100 boarded MID-ROUTE at Beta (09:02->10:00, 58 min), NOT
  IC 300 (09:05->10:05, 60 min); direct_per_day = 2. Do not assert "best Beta->Gamma = 60 min".
  IC 300's purpose in this fixture is the 5-min transfer rejection above.
- RB 1 (Alpha 07:00 -> Beta 08:30) must be filtered out by landia's route_allow (^IC\b, ^TGV\b).
- Nothing reaches Alpha from Delta (no return trips exist).
"""

import gzip
import io
import json
import zipfile
from pathlib import Path

from pipeline.config import FeedConfig
from server.router import Timetable

CAL = (
    "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
    "S1,1,1,1,1,1,1,1,20260101,20261231\n"
)

LANDIA = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nL,Landia,https://l.example,Europe/Berlin\n",
    "stops.txt": (
        "stop_id,stop_name,stop_lat,stop_lon\n"
        "st:1111111,Alpha Hbf,50.0,8.0\n"
        "st:2222222,Beta Hbf,50.0,9.0\n"
        "st:3333333,Gamma Hbf,50.0,10.0\n"
    ),
    "routes.txt": (
        "route_id,agency_id,route_short_name,route_type\n"
        "R100,L,IC 100,2\nR101,L,IC 101,2\nR300,L,IC 300,2\nRB1,L,RB 1,2\n"
    ),
    "trips.txt": (
        "route_id,service_id,trip_id\nR100,S1,T100\nR101,S1,T101\nR300,S1,T300\nRB1,S1,TRB1\n"
    ),
    "stop_times.txt": (
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
        "T100,08:00:00,08:00:00,st:1111111,1\n"
        "T100,09:00:00,09:02:00,st:2222222,2\n"
        "T100,10:00:00,10:00:00,st:3333333,3\n"
        "T101,12:00:00,12:00:00,st:1111111,1\n"
        "T101,12:50:00,12:50:00,st:2222222,2\n"
        "T300,09:05:00,09:05:00,st:2222222,1\n"
        "T300,10:05:00,10:05:00,st:3333333,2\n"
        "TRB1,07:00:00,07:00:00,st:1111111,1\n"
        "TRB1,08:30:00,08:30:00,st:2222222,2\n"
    ),
    "calendar.txt": CAL,
}

BORDERIA = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nB,Borderia,https://b.example,Europe/Paris\n",
    "stops.txt": (
        "stop_id,stop_name,stop_lat,stop_lon\n"
        "bs-3333333,Gamma Central,50.0001,10.0001\n"
        "bs-4444444,Delta Gare,50.0,11.0\n"
    ),
    "routes.txt": "route_id,agency_id,route_short_name,route_type\nRT10,B,TGV 10,2\n",
    "trips.txt": "route_id,service_id,trip_id\nRT10,S1,TT10\n",
    "stop_times.txt": (
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
        "TT10,10:30:00,10:30:00,bs-3333333,1\n"
        "TT10,12:00:00,12:00:00,bs-4444444,2\n"
    ),
    "calendar.txt": CAL,
}


def _zip(files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, content in files.items():
            zf.writestr(name, content)
    return buf.getvalue()


def make_fixture_feeds(dir: Path) -> dict[str, FeedConfig]:
    dir.mkdir(parents=True, exist_ok=True)
    (dir / "landia.zip").write_bytes(_zip(LANDIA))
    (dir / "borderia.zip").write_bytes(_zip(BORDERIA))
    return {
        "landia": FeedConfig(
            url="unused",
            country="LA",
            license="test",
            route_allow=["^IC\\b", "^TGV\\b"],
            uic_regex="(\\d{7})",
        ),
        "borderia": FeedConfig(
            url="unused",
            country="BO",
            license="test",
            route_allow=["^TGV\\b"],
            uic_regex="(\\d{7})",
        ),
    }


def read_reach(out_dir, station_id) -> dict:
    """What the website knows about a start: the compact answer unpacked, with the details."""
    ids = [
        s["id"] for name in ("stations.json", "small_stations.json") if (out_dir / name).exists()
        for s in json.loads((out_dir / name).read_text())["stations"]
    ]
    answer = Timetable(out_dir / "timetable.bin").answer(ids.index(station_id))
    packed = json.loads(gzip.decompress(answer.gzipped))
    legs = [
        {"train": train, "dep": dep, "arr": arr, "from": ids[stops[0]], "to": ids[stops[-1]],
         "via": [ids[i] for i in stops[1:-1]]}
        for train, dep, arr, *stops in packed["legs"]
    ]

    def journey(row):
        minutes, *numbers = row
        parts = []
        for n in numbers:
            if n >= 0:
                parts.append(legs[n])
            else:
                to, walk, mode = packed["walks"][-1 - n]
                parts.append({"type": "transfer", "mode": mode, "minutes": walk,
                              "from_id": parts[-1]["to"], "to_id": ids[to]})
        return {"trains": sum("train" in p for p in parts), "duration_min": minutes, "legs": parts}

    destinations = []
    for station, per_day, limited, *journeys in packed["to"]:
        details = answer.details(station)
        assert details["direct_per_day"] == per_day
        assert (details["frequency"]["availability"] == "limited") == bool(limited)
        if details["histogram_by_trains"] is None:
            del details["histogram_by_trains"]
        destinations.append(
            {"id": ids[station], "journeys": [journey(j) for j in journeys], **details})
    return {"origin": ids[packed["origin"]], "destinations": destinations}
