import json

import pytest

from pipeline.compute import compute_all
from pipeline.config import LocalConfig
from pipeline.local_trains import _display_name, read_local_trains
from tests.fixtures import _zip, read_reach

DATES = ["2027-01-04", "2027-01-05", "2027-01-06"]  # Monday to Wednesday
CALENDAR = (
    "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n"
    "all,1,1,1,1,1,1,1,20270101,20271231\nmon,1,0,0,0,0,0,0,20270101,20271231\n"
)
MAIN = [{"id": "big", "name": "Mainz Hbf", "lat": 50.001, "lon": 8.258, "country": "DE",
         "n_routes": 9}]


def _feed(stops: dict, trains: dict) -> bytes:
    """stops: id -> (name, lat, lon). trains: id -> (route, service, [(stop, "HH:MM"), ...])."""
    routes = sorted({t[0] for t in trains.values()})
    return _zip({
        "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\n"
                      "1,A,http://x,Europe/Berlin\n",
        "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,parent_station\n" + "".join(
            f"{i},{n},{lat},{lon},\n" for i, (n, lat, lon) in stops.items()),
        "routes.txt": "route_id,agency_id,route_short_name,route_long_name,route_type\n" + "".join(
            f"{r},1,{r},,2\n" for r in routes),
        "trips.txt": "route_id,service_id,trip_id\n" + "".join(
            f"{r},{s},{i}\n" for i, (r, s, _) in trains.items()),
        "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" + "".join(
            f"{i},{t}:00,{t}:00,{stop},{n}\n"
            for i, (_, _, calls) in trains.items() for n, (stop, t) in enumerate(calls)),
        "calendar.txt": CALENDAR,
    })


def _config(country, **more):
    return LocalConfig(url="http://x", country=country, route_allow=["."], **more)


@pytest.fixture
def raw(tmp_path):
    (tmp_path / "de.zip").write_bytes(_feed(
        {"a": ("Mainz Hauptbahnhof", 50.0012, 8.2582), "b": ("Budenheim Bahnhof", 50.02, 8.17),
         "c": ("Strasbourg (Bhf DE)", 48.5851, 7.7341)},
        {"1": ("RB75", "all", [("a", "08:00"), ("b", "08:09")]),
         "2": ("RB75", "mon", [("b", "09:00"), ("a", "09:09")]),
         "3": ("RE6", "all", [("a", "10:00"), ("c", "12:00")]),
         "bad": ("RB75", "all", [("a", "08:00"), ("b", "07:00")])}))
    (tmp_path / "fr.zip").write_bytes(_feed(
        {"x": ("Strasbourg", 48.585, 7.734), "y": ("Roeschwoog", 48.83, 8.03)},
        {"1": ("A9", "all", [("x", "13:00"), ("y", "13:20")])}))
    return tmp_path


def test_matches_stations_and_names_new_ones_by_their_own_country(raw):
    local = read_local_trains(
        raw, {"de": _config("DE"), "fr": _config("FR", label="TER ")}, MAIN, {}, DATES)
    assert [(s["name"], s["country"]) for s in local.stations] == [
        ("Budenheim", "DE"), ("Strasbourg", "FR"), ("Roeschwoog", "FR")]
    monday, tuesday = (local.by_date[d] for d in DATES[:2])
    assert sorted(t.name for t in tuesday) == ["RB 75", "RE 6", "TER A9"]
    assert len(monday) == 4 and tuesday[0].stops == (0, 1)  # from the main station
    assert local.validity["2027-01-04"]["de"] == {"covered": True}
    assert local.stations[0]["n_trains"] == 1 and local.stations[0]["has_reach"]


def test_known_stops_win_over_distance(raw):
    stations = [*MAIN, {**MAIN[0], "id": "other", "name": "Other", "lat": 50.5}]
    local = read_local_trains(raw, {"de": _config("DE")}, stations, {"de": {"a": "other"}}, DATES)
    assert local.by_date["2027-01-05"][0].stops[0] == 1


def test_takes_a_train_from_the_country_where_it_mostly_runs(tmp_path):
    stops = {"g": ("Kehl", 48.576, 7.813), "s": ("Strasbourg", 48.585, 7.735),
             "m": ("Mulhouse", 47.742, 7.343)}
    train = {"1": ("RE1", "all", [("g", "08:00"), ("s", "08:12"), ("m", "09:00")])}
    for name in ("de", "fr"):
        (tmp_path / f"{name}.zip").write_bytes(_feed(stops, train))
    both = read_local_trains(
        tmp_path, {"de": _config("DE"), "fr": _config("FR")}, MAIN, {}, DATES)
    assert [t.feed for t in both.by_date["2027-01-05"]] == ["fr"]
    alone = read_local_trains(tmp_path, {"de": _config("DE")}, MAIN, {}, DATES)
    assert [t.feed for t in alone.by_date["2027-01-05"]] == ["de"]


def test_an_unreadable_feed_is_left_out(raw, capsys):
    (raw / "fr.zip").write_bytes(b"no zip")
    local = read_local_trains(raw, {"fr": _config("FR"), "de": _config("DE")}, MAIN, {}, DATES)
    assert {t.feed for t in local.by_date["2027-01-05"]} == {"de"}
    assert "WARNING local trains: fr" in capsys.readouterr().out


def test_journeys_change_between_long_distance_and_local_trains(raw, monkeypatch):
    monkeypatch.chdir(raw)
    graph = raw / "graph"
    graph.mkdir()
    far = {"id": "far", "name": "Far", "lat": 52.0, "lon": 9.0, "country": "DE"}
    main = {k: v for k, v in MAIN[0].items() if k != "n_routes"}
    (graph / "stations.json").write_text(
        json.dumps({"sample_date": DATES[1], "sample_dates": DATES, "stations": [main, far]}))
    ice = {"trip_id": "i", "train": "ICE 1", "feeds": ["db"], "stops": [
        {"station": "far", "arr": 420, "dep": 420}, {"station": "big", "arr": 460, "dep": 460}]}
    (graph / "trips.json").write_text(json.dumps(
        {"trips_by_date": {d: [ice] for d in DATES}, "trips": [ice]}))
    (raw / "feeds.toml").write_text(
        '[local.de]\nurl = "x"\ncountry = "DE"\nlicense = ""\nroute_allow = ["."]\n')
    compute_all(graph, raw / "out", feeds_path=raw / "feeds.toml", local_raw=raw)

    main_list = json.loads((raw / "out" / "stations.json").read_text())
    small = json.loads((raw / "out" / "small_stations.json").read_text())
    assert small["version"] == main_list["version"]
    budenheim = small["stations"][0]
    assert (budenheim["name"], budenheim["bookable"]) == ("Budenheim", False)
    assert [s["n_dest"] for s in main_list["stations"]] == [0, 1]  # long-distance trains only
    reach = {d["id"]: d["journeys"][-1] for d in read_reach(raw / "out", "far")["destinations"]}
    assert [leg["train"] for leg in reach[budenheim["id"]]["legs"]] == ["ICE 1", "RB 75"]


@pytest.mark.parametrize(("name", "shown"), [
    ("S+U Jungfernheide Bhf (Berlin)", "Jungfernheide (Berlin)"), ("Iglmühle Bahnhst", "Iglmühle"),
    ("Bad Kleinen Gl. 1", "Bad Kleinen Gl. 1"), ("Annapark Bahnhof (Bus)", "Annapark"),
])
def test_display_name(name, shown):
    assert _display_name(name) == shown
