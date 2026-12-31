"""Small German stations reduced from a regional feed (pipeline/feeders.py)."""

import json
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from pipeline.config import FeedConfig, load_feeds
from pipeline.feeders import write_feeders
from server.app import create_app

HUB = {"id": "h", "name": "Kassel Hbf", "lat": 51.318, "lon": 9.490,
       "has_reach": True, "n_routes": 9}
STOPS = """stop_id,stop_name,parent_station,stop_lat,stop_lon
hub,Kassel Hauptbahnhof,,51.3181,9.4901
p1,Dorf Bahnhof (Bus),dorf,51.5,9.5
dorf,Dorf Bahnhof (Bus),,51.5,9.5
paris,Paris,,48.85,2.35
"""


def _feed(path: Path) -> FeedConfig:
    trips, times = ["route_id,service_id,trip_id"], [
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type"]
    for n in range(5):  # hourly, 20 to 24 min there (typical: 22), 30 min back
        trips += [f"re,wk,out{n}", f"re,wk,in{n}", f"s,wk,s{n}"]
        times += [
            # rows out of order on purpose
            f"out{n},{8 + n:02}:{20 + n}:00,{8 + n:02}:{20 + n}:00,hub,2,,",
            f"out{n},{8 + n:02}:00:00,{8 + n:02}:00:00,p1,1,,",
            f"in{n},10:00:00,10:00:00,hub,1,,", f"in{n},10:30:00,10:30:00,p1,2,,",
            f"in{n},11:00:00,11:00:00,paris,3,,",  # abroad: never listed
            f"s{n},10:00:00,10:00:00,p1,1,,", f"s{n},10:05:00,10:05:00,hub,2,,",
        ]
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("stops.txt", STOPS)
        zf.writestr("routes.txt", "route_id,route_short_name\nre,RE5\ns,S1\n")
        zf.writestr("trips.txt", "\n".join(trips))
        zf.writestr("stop_times.txt", "\n".join(times))
        zf.writestr(
            "calendar.txt",
            "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,"
            "start_date,end_date\nwk,1,1,1,1,1,0,0,20270111,20270117\n")
    return FeedConfig(url="", country="DE", license="",
                      route_allow=load_feeds(Path("feeds.toml"), "feeder_feeds")
                      ["db_regional"].route_allow)


def _out_dir(tmp_path: Path) -> Path:
    out = tmp_path / "out"
    out.mkdir()
    (out / "stations.json").write_text(json.dumps({"stations": [HUB]}))
    (out / "trainline_ids.json").write_text('{"h": "1"}')
    return out


def test_small_station_gets_typical_ride_both_ways(tmp_path):
    out = _out_dir(tmp_path)
    cfg = _feed(tmp_path / "raw/regional.zip")
    write_feeders(tmp_path / "raw", out, {"regional": cfg})

    data = TestClient(create_app(out)).get("/api/feeders").json()
    assert data["hubs"] == ["h"]  # "Kassel Hauptbahnhof" is the known station, not a new one
    assert data["lines"] == ["RE 5"]  # no S-Bahn
    [dorf] = data["stations"]
    assert dorf["name"] == "Dorf"
    assert (dorf["out"], dorf["in"]) == ([[0, 22, 5, 0]], [[0, 30, 5, 0]])
    assert dorf["bookable"] is False  # no Trainline list here
    assert json.loads((out / "trainline_ids.json").read_text()) == {"h": "1"}


def test_broken_feed_switches_the_layer_off(tmp_path):
    out = _out_dir(tmp_path)
    (tmp_path / "raw").mkdir()
    (tmp_path / "raw/regional.zip").write_text("<html>error</html>")
    (out / "feeders.json").write_text("old run")
    cfg = FeedConfig(url="", country="DE", license="", route_allow=["."])
    write_feeders(tmp_path / "raw", out, {"regional": cfg})
    assert not (out / "feeders.json").exists()
    assert TestClient(create_app(out)).get("/api/feeders").status_code == 404


def test_no_connected_station_writes_no_file(tmp_path):
    out = _out_dir(tmp_path)
    cfg = _feed(tmp_path / "raw/regional.zip")
    (out / "stations.json").write_text(json.dumps({"stations": [{**HUB, "has_reach": False}]}))
    write_feeders(tmp_path / "raw", out, {"regional": cfg})
    assert not (out / "feeders.json").exists()
