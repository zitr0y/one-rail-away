import contextlib
import json
from datetime import UTC, date, datetime
from pathlib import Path

from fastapi.testclient import TestClient

from pipeline.build import build
from pipeline.compute import compute_all
from pipeline.flixbus import (
    build_train_walks,
    city_matches,
    compute_buses,
    match_bus_stops,
)
from pipeline.gtfs import RawStop
from pipeline.models import Station
from server.app import create_app
from tests.fixtures import CAL, _zip, make_fixture_feeds
from tests.test_build import _write_feeds_toml, empty_overrides

SAMPLE = date(2026, 7, 14)

# Synthetic flix.zip containing:
# - FlixTrain FLX10 (route_type=2): must be ignored by bus layer
# - FlixBus FakeRail (route_type=2): must be ignored by route_types=["3"]
# - OtherBus 99 (route_type=3): must be ignored by route_allow=["^FlixBus\b"]
# - FlixBus 1 (route_type=3): b_alpha (110m from Alpha Hbf, city match -> merges onto 1111111)
#                             -> b_mid (standalone)
# - FlixBus 2 (route_type=3): b_mid -> b_gamma (450m from Gamma Hbf -> standalone + walk)
# - FlixBus 3 (route_type=3): b_gamma -> b_far (15km away -> 3rd bus from Alpha, unreachable!)
# - FlixBus 4 (route_type=3): b_beta_other (100m from Beta Hbf, wrong city -> standalone + walk)
#                             -> b_stand2 (80m from b_mid -> bus-bus footpath transfer)
FLIX_BUS_WORLD = {
    "agency.txt": (
        "agency_id,agency_name,agency_url,agency_timezone\n"
        "FLIXBUS,FlixBus,https://flixbus.example,Europe/Berlin\n"
    ),
    "stops.txt": (
        "stop_id,stop_name,stop_lat,stop_lon\n"
        "b_alpha,Alpha (Central Bus Station),50.001,8.0\n"
        "b_alpha_bay2,Alpha Bus Bay 2,50.0012,8.0\n"
        "b_beta_other,Unrelated Village,50.0008,9.0\n"
        "b_gamma,Gamma central bus station,50.004,10.0\n"
        "b_mid,Midtown Bus Hub,50.5,9.5\n"
        "b_stand2,Midtown Bus Stand 2,50.5007,9.5\n"
        "b_far,Faraway Coast,51.2,11.5\n"
    ),
    "routes.txt": (
        "route_id,agency_id,route_short_name,route_type\n"
        "R_TRAIN,FLIXBUS,FlixTrain FLX10,2\n"
        "R_FAKE,FLIXBUS,FlixBus FakeRail,2\n"
        "R_OTHER,FLIXBUS,OtherBus 99,3\n"
        "R_B1,FLIXBUS,FlixBus 1,3\n"
        "R_B2,FLIXBUS,FlixBus 2,3\n"
        "R_B3,FLIXBUS,FlixBus 3,3\n"
        "R_B4,FLIXBUS,FlixBus 4,3\n"
    ),
    "trips.txt": (
        "route_id,service_id,trip_id\n"
        "R_TRAIN,S1,T_TRAIN\n"
        "R_FAKE,S1,T_FAKE\n"
        "R_OTHER,S1,T_OTHER\n"
        "R_B1,S1,TB1\n"
        "R_B2,S1,TB2\n"
        "R_B3,S1,TB3\n"
        "R_B4,S1,TB4\n"
    ),
    "stop_times.txt": (
        "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"
        "T_TRAIN,07:00:00,07:00:00,b_alpha,1\n"
        "T_TRAIN,08:00:00,08:00:00,b_far,2\n"
        "T_FAKE,07:00:00,07:00:00,b_alpha,1\n"
        "T_FAKE,08:00:00,08:00:00,b_far,2\n"
        "T_OTHER,07:00:00,07:00:00,b_alpha,1\n"
        "T_OTHER,08:00:00,08:00:00,b_far,2\n"
        "TB1,08:00:00,08:00:00,b_alpha,1\n"
        "TB1,08:02:00,08:05:00,b_alpha_bay2,2\n"
        "TB1,10:00:00,10:00:00,b_mid,3\n"
        "TB2,10:30:00,10:30:00,b_mid,1\n"
        "TB2,12:00:00,12:00:00,b_gamma,2\n"
        "TB3,12:30:00,12:30:00,b_gamma,1\n"
        "TB3,14:00:00,14:00:00,b_far,2\n"
        "TB4,09:00:00,09:00:00,b_beta_other,1\n"
        "TB4,10:05:00,10:05:00,b_stand2,2\n"
    ),
    "calendar.txt": CAL,
}


def _build_fixture_graph(tmp_path: Path) -> tuple[Path, Path]:
    raw = tmp_path / "raw"
    cfgs = make_fixture_feeds(raw)
    countries_toml, names_toml = empty_overrides(tmp_path)
    feeds_toml = _write_feeds_toml(tmp_path, cfgs)
    graph = tmp_path / "graph"
    build(
        raw,
        graph,
        feeds_toml,
        None,
        SAMPLE,
        station_names_path=names_toml,
        station_countries_path=countries_toml,
        workers=1,
    )
    return graph, feeds_toml


class _FixedDatetime(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 7, 14, 12, 0, 0, tzinfo=tz or UTC)


def test_city_matches_exonyms_and_rejects_mismatch():
    assert city_matches("Munich central bus station", "München Hbf")
    assert city_matches("Naples (FS Park Stazione Centrale)", "Napoli Centrale")
    assert city_matches("Hanover central bus station", "Hannover Hbf")
    assert city_matches("Alpha (Central Bus Station)", "Alpha Hbf")
    assert not city_matches("Unrelated Village", "Beta Hbf")


def test_match_bus_stops_and_walks():
    trains = [
        Station(id="1111111", name="Alpha Hbf", lat=50.0, lon=8.0, country="DE"),
        Station(id="2222222", name="Beta Hbf", lat=50.0, lon=9.0, country="DE"),
        Station(id="3333333", name="Gamma Hbf", lat=50.0, lon=10.0, country="DE"),
    ]
    raw_stops = {
        "b_alpha": RawStop("b_alpha", "Alpha (Central Bus Station)", 50.001, 8.0),
        "b_beta_other": RawStop("b_beta_other", "Unrelated Village", 50.0008, 9.0),
        "b_gamma": RawStop("b_gamma", "Gamma central bus station", 50.004, 10.0),
        "b_far": RawStop("b_far", "Faraway Coast", 51.2, 11.5),
    }
    bus_map, bus_only = match_bus_stops(raw_stops, trains)
    assert bus_map["b_alpha"] == "1111111"
    assert bus_map["b_beta_other"] == "bus:b_beta_other"
    assert bus_map["b_gamma"] == "bus:b_gamma"
    assert bus_map["b_far"] == "bus:b_far"
    assert {s.id for s in bus_only} == {"bus:b_beta_other", "bus:b_gamma", "bus:b_far"}

    walks = build_train_walks(bus_only, trains)
    walk_by_bus = {w["bus_id"]: w for w in walks}
    assert set(walk_by_bus) == {"bus:b_beta_other", "bus:b_gamma"}
    assert walk_by_bus["bus:b_beta_other"]["train_id"] == "2222222"
    assert walk_by_bus["bus:b_beta_other"]["minutes"] >= 3
    assert walk_by_bus["bus:b_gamma"]["train_id"] == "3333333"
    assert walk_by_bus["bus:b_gamma"]["minutes"] == 6


def test_train_output_byte_identical_with_and_without_bus_layer(tmp_path, monkeypatch):
    graph, feeds_toml = _build_fixture_graph(tmp_path)
    monkeypatch.setattr("pipeline.compute.datetime", _FixedDatetime)

    out_absent = tmp_path / "out_absent"
    out_present = tmp_path / "out_present"
    out_broken = tmp_path / "out_broken"
    flix_zip = tmp_path / "flix.zip"
    flix_zip.write_bytes(_zip(FLIX_BUS_WORLD))
    broken_zip = tmp_path / "broken_flix.zip"
    broken_zip.write_bytes(b"not a valid zip file")

    with contextlib.chdir(tmp_path):
        compute_all(
            graph, out_absent, workers=1, feeds_path=feeds_toml, flix_zip=tmp_path / "missing.zip"
        )
        compute_all(
            graph, out_present, workers=1, feeds_path=feeds_toml, flix_zip=flix_zip
        )
        compute_all(
            graph, out_broken, workers=1, feeds_path=feeds_toml, flix_zip=broken_zip
        )

    train_files = sorted(p.name for p in out_absent.iterdir())
    assert train_files
    assert not any(name.startswith("bus_") for name in train_files)
    assert sorted(p.name for p in out_broken.iterdir()) == train_files

    for name in train_files:
        expected = (out_absent / name).read_bytes()
        assert (out_present / name).read_bytes() == expected, f"{name} differed with bus layer"
        assert (out_broken / name).read_bytes() == expected, f"{name} differed with broken bus zip"

    # Bus files exist only in out_present
    assert (out_present / "bus_stations.json").exists()
    assert (out_present / "bus_stations.json.gz").exists()
    assert (out_present / "bus_reach_1111111.json").exists()
    assert (out_present / "bus_reach_1111111.json.gz").exists()


def test_bus_routing_two_bus_cap_mode_field_and_footpath(tmp_path):
    graph, feeds_toml = _build_fixture_graph(tmp_path)
    flix_zip = tmp_path / "flix.zip"
    flix_zip.write_bytes(_zip(FLIX_BUS_WORLD))
    out_dir = tmp_path / "out"

    with contextlib.chdir(tmp_path):
        compute_all(graph, out_dir, workers=1, feeds_path=feeds_toml, flix_zip=flix_zip)

    meta = json.loads((out_dir / "bus_stations.json").read_text())
    assert meta["shared_ids"] == ["1111111"]
    bus_ids = {s["id"] for s in meta["stations"]}
    assert "1111111" not in bus_ids
    assert {"bus:b_mid", "bus:b_stand2", "bus:b_gamma", "bus:b_far", "bus:b_beta_other"} == bus_ids

    # From Alpha (merged onto 1111111):
    # - 1 bus -> bus:b_mid (consecutive b_alpha + b_alpha_bay2 collapsed cleanly)
    # - 2 buses -> bus:b_gamma
    # - 3 buses -> bus:b_far MUST be absent (2-bus cap; FlixTrain/FakeRail/OtherBus excluded)
    alpha_bus = json.loads((out_dir / "bus_reach_1111111.json").read_text())
    dests = {d["id"]: d for d in alpha_bus["destinations"]}
    assert set(dests) == {"bus:b_mid", "bus:b_gamma"}
    assert dests["bus:b_mid"]["journeys"][0]["trains"] == 1
    assert dests["bus:b_mid"]["journeys"][0]["legs"][0]["mode"] == "bus"
    assert dests["bus:b_mid"]["journeys"][0]["legs"][0]["train"] == "FlixBus 1"
    assert dests["bus:b_gamma"]["journeys"][0]["trains"] == 2
    assert all(leg["mode"] == "bus" for leg in dests["bus:b_gamma"]["journeys"][0]["legs"])

    # Bus-bus footpath: b_beta_other -> b_stand2 (10:05) -> 10m walk -> b_mid -> b_gamma (10:30)
    beta_bus = json.loads((out_dir / "bus_reach_bus:b_beta_other.json").read_text())
    beta_dests = {d["id"]: d for d in beta_bus["destinations"]}
    assert "bus:b_gamma" in beta_dests
    legs = beta_dests["bus:b_gamma"]["journeys"][0]["legs"]
    assert any(leg.get("type") == "transfer" and leg["mode"] == "walk" for leg in legs)
    assert all(leg["mode"] == "bus" for leg in legs if leg.get("type") != "transfer")


def test_bus_api_404_when_absent_and_precompressed_when_present(tmp_path):
    graph, feeds_toml = _build_fixture_graph(tmp_path)
    out_dir = tmp_path / "out"

    # First without bus files: bus endpoints 404, train endpoints work as before
    with contextlib.chdir(tmp_path):
        compute_all(
            graph, out_dir, workers=1, feeds_path=feeds_toml, flix_zip=tmp_path / "missing.zip"
        )
    client = TestClient(create_app(out_dir))
    assert client.get("/api/stations").status_code == 200
    assert client.get("/api/reach/1111111").status_code == 200
    assert client.get("/api/bus/stations").status_code == 404
    assert client.get("/api/bus/reach/1111111").status_code == 404

    # Now write bus files into a fresh out dir
    out_bus = tmp_path / "out_bus"
    flix_zip = tmp_path / "flix.zip"
    flix_zip.write_bytes(_zip(FLIX_BUS_WORLD))
    with contextlib.chdir(tmp_path):
        compute_all(graph, out_bus, workers=1, feeds_path=feeds_toml, flix_zip=flix_zip)
    bus_client = TestClient(create_app(out_bus))

    for url, fname in [
        ("/api/bus/stations", "bus_stations.json"),
        ("/api/bus/reach/1111111", "bus_reach_1111111.json"),
        ("/api/bus/reach/bus:b_mid", "bus_reach_bus:b_mid.json"),
    ]:
        on_disk = (out_bus / fname).read_bytes()
        gz = bus_client.get(url, headers={"Accept-Encoding": "gzip"})
        assert gz.status_code == 200
        assert gz.headers.get("content-encoding") == "gzip"
        assert gz.headers.get("cache-control") == "public, max-age=21600"
        assert gz.content == on_disk

        plain = bus_client.get(url, headers={"Accept-Encoding": "identity"})
        assert plain.status_code == 200
        assert "content-encoding" not in plain.headers
        assert plain.content == on_disk

        not_mod = bus_client.get(url, headers={"If-None-Match": gz.headers["etag"]})
        assert not_mod.status_code == 304

    assert bus_client.get("/api/bus/reach/does-not-exist").status_code == 404
    assert bus_client.get(f"/api/bus/reach/{'a' * 300}").status_code == 404

    # Missing .gz sibling raises loud 500 for gzip clients
    (out_bus / "bus_stations.json.gz").unlink()
    assert (
        bus_client.get("/api/bus/stations", headers={"Accept-Encoding": "gzip"}).status_code == 500
    )
    assert (
        bus_client.get("/api/bus/stations", headers={"Accept-Encoding": "identity"}).status_code
        == 200
    )


def test_compute_buses_parallel_matches_serial(tmp_path):
    graph, _ = _build_fixture_graph(tmp_path)
    sdata = json.loads((graph / "stations.json").read_text())
    stations = [Station(**s) for s in sdata["stations"]]
    flix_zip = tmp_path / "flix.zip"
    flix_zip.write_bytes(_zip(FLIX_BUS_WORLD))

    out1, out2 = tmp_path / "w1", tmp_path / "w2"
    now = "2026-07-14T12:00:00Z"
    assert compute_buses(flix_zip, stations, sdata["sample_date"], out1, workers=1, now=now)
    assert compute_buses(flix_zip, stations, sdata["sample_date"], out2, workers=2, now=now)

    files1 = sorted(p.name for p in out1.iterdir())
    assert sorted(p.name for p in out2.iterdir()) == files1
    for name in files1:
        assert (out1 / name).read_bytes() == (out2 / name).read_bytes()
