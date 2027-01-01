"""server/router.c against a search that simply tries everything."""

import gzip
import json
import random
import time
from collections import defaultdict

import pytest

from pipeline.timetable import write_timetable
from server.router import (
    ALL_KINDS,
    LOCAL,
    LONG_DISTANCE,
    MAX_SEARCHES,
    MAX_SEARCHES_PER_VISITOR,
    REGIONAL,
    Busy,
    Router,
    Timetable,
)
from tests.fixtures import read_reach

NEVER = 10**9
STATIONS = [f"s{i}" for i in range(9)]
WALKS = [("s1", "s2", 7 * 60, "walk"), ("s5", "s6", 25 * 60, "metro")]


def _random_day(rng) -> list[dict]:
    trips = []
    for n in range(rng.randint(8, 30)):
        now, stops = rng.randint(200, 1500), []
        for station in rng.sample(STATIONS, rng.randint(2, 5)):
            arr = now
            now += rng.randint(0, 6)
            stops.append({"station": station, "arr": arr, "dep": now})
            now += rng.randint(5, 90)
        trips.append({"trip_id": str(n), "train": f"IC {n}", "stops": stops, "feeds": ["x"]})
    return trips


def _write(path, days, extra=()):
    write_timetable(path / "timetable.bin", STATIONS, days, extra, WALKS, {}, {}, "v1")
    (path / "stations.json").write_text(
        '{"stations": [%s]}' % ",".join(f'{{"id": "{s}"}}' for s in STATIONS))


def _clock(text: str) -> int:
    return int(text[:2]) * 60 + int(text[3:])


def _replay(journey: dict, trips: list[dict]) -> None:
    """Every train runs as shown, and every change leaves enough time."""
    by_name = {t["train"]: {s["station"]: s for s in t["stops"]} for t in trips}
    at = first = None
    ready = arrived = 0
    for leg in journey["legs"]:
        if "train" not in leg:
            at, ready = leg["to_id"], arrived + leg["minutes"]
            continue
        calls = by_name[leg["train"]]
        dep, arrived = calls[leg["from"]]["dep"], calls[leg["to"]]["arr"]
        assert (_clock(leg["dep"]), _clock(leg["arr"])) == (dep % 1440, arrived % 1440)
        if first is None:
            first = dep
        else:
            assert leg["from"] == at and dep >= ready
        at, ready = leg["to"], arrived + 10
    assert arrived - first == journey["duration_min"]


def _try_everything(trips: list[dict], origin: str) -> dict[str, list[int]]:
    """Station -> fewest minutes with at most 1, 2 and 3 trains, never back through `origin`."""
    walks = defaultdict(list)
    for a, b, seconds, _mode in WALKS:
        walks[a].append((b, seconds // 60))
        walks[b].append((a, seconds // 60))
    best: dict[str, list[int]] = {}

    def ride(at: str, ready: int, trains: int, left: int | None) -> None:
        for trip in trips:
            for i, call in enumerate(trip["stops"]):
                if call["station"] != at or call["dep"] < ready:
                    continue
                start = call["dep"] if left is None else left
                for stop in trip["stops"][i + 1:]:
                    station, arr = stop["station"], stop["arr"]
                    if station == origin:
                        continue
                    minutes = best.setdefault(station, [NEVER] * 3)
                    for k in range(trains, 3):
                        minutes[k] = min(minutes[k], arr - start)
                    if trains < 2:
                        ride(station, arr + 10, trains + 1, start)
                        for end, walk in walks[station]:
                            ride(end, arr + walk, trains + 1, start)

    ride(origin, 0, 0, None)
    return best


def test_finds_the_fastest_journeys_of_random_timetables(tmp_path):
    rng = random.Random(7)
    for _ in range(40):
        trips = _random_day(rng)
        _write(tmp_path, {"2027-01-05": trips})
        for origin in STATIONS:
            found = {}
            for d in read_reach(tmp_path, origin)["destinations"]:
                by_trains = {j["trains"]: j["duration_min"] for j in d["journeys"]}
                found[d["id"]] = [
                    min((m for n, m in by_trains.items() if n <= k), default=NEVER)
                    for k in (1, 2, 3)]
                for journey in d["journeys"]:
                    _replay(journey, trips)
            assert found == _try_everything(trips, origin)


def test_takes_the_best_of_all_days_and_says_when_a_journey_is_not_daily(tmp_path):
    def trip(train, dep, arr):
        return {"trip_id": train, "train": train, "feeds": ["x"], "stops": [
            {"station": "s0", "arr": dep, "dep": dep}, {"station": "s1", "arr": arr, "dep": arr}]}
    slow, fast, rare = trip("RE 1", 600, 700), trip("ICE 2", 700, 760), trip("ICE 3", 500, 540)
    days = {"2027-01-04": [slow], "2027-01-05": [slow, fast], "2027-01-06": []}
    _write(tmp_path, days, extra=[rare])
    [to_s1] = read_reach(tmp_path, "s0")["destinations"]
    assert [j["legs"][0]["train"] for j in to_s1["journeys"]] == ["ICE 2"]
    assert to_s1["frequency"]["availability"] == "limited"
    assert to_s1["frequency"]["direct_trips"] == 3


def test_shows_the_first_daytime_train_among_equally_fast_ones(tmp_path):
    def trip(dep):
        return {"trip_id": str(dep), "train": f"IC {dep}", "feeds": [], "stops": [
            {"station": "s0", "arr": dep, "dep": dep},
            {"station": "s1", "arr": dep + 60, "dep": dep + 60}]}
    _write(tmp_path, {"2027-01-04": [trip(60), trip(420), trip(1300)]})
    [to_s1] = read_reach(tmp_path, "s0")["destinations"]
    assert to_s1["journeys"][0]["legs"][0]["dep"] == "07:00"


def test_counts_stations_and_survives_an_empty_timetable(tmp_path):
    _write(tmp_path, {"2027-01-04": []})
    empty = Timetable(tmp_path / "timetable.bin")
    assert empty.count_reached(0) == 0
    assert read_reach(tmp_path, "s0")["destinations"] == []


def _line(train, dep, arr, a="s0", b="s1"):
    return {"trip_id": train, "train": train, "feeds": [], "stops": [
        {"station": a, "arr": dep, "dep": dep}, {"station": b, "arr": arr, "dep": arr}]}


def test_searches_only_with_the_kinds_of_trains_asked_for(tmp_path):
    _write(tmp_path, {"2027-01-04": [_line("ICE 1", 600, 630), _line("RE 2", 600, 660)]})
    t = Timetable(tmp_path / "timetable.bin")

    def minutes(kinds):
        to = json.loads(gzip.decompress(t.answer(0, kinds=kinds).gzipped))["to"]
        return to[0][3][0] if to else None

    assert [minutes(k) for k in (ALL_KINDS, LONG_DISTANCE, REGIONAL, LOCAL)] == [30, 30, 60, None]


def test_refuses_too_many_searches_at_once_but_not_remembered_ones(tmp_path):
    _write(tmp_path, {"2027-01-04": [
        _line("ICE 1", 600, 630), _line("ICE 2", 700, 730, "s1", "s2")]})
    router = Router(tmp_path)
    timetable = router.timetable()
    router.answer(timetable, 0, visitor="a")
    router._packer.shutdown(wait=True)  # now it is remembered
    router._searching["a"] = MAX_SEARCHES_PER_VISITOR
    router.answer(timetable, 0, visitor="a")
    with pytest.raises(Busy):
        router.answer(timetable, 1, visitor="a")
    router._searching["b"] = MAX_SEARCHES - MAX_SEARCHES_PER_VISITOR
    with pytest.raises(Busy):
        router.answer(timetable, 1, visitor="c")


def test_works_out_busy_starts_ahead_and_keeps_within_its_memory(tmp_path):
    _write(tmp_path, {"2027-01-04": [
        _line("ICE 1", 600, 630), _line("ICE 2", 700, 730, "s1", "s2")]})
    router = Router(tmp_path, on_new_timetable=lambda: [0, 1])
    router.timetable()
    for _ in range(200):
        if len(router._answers) == 2:
            break
        time.sleep(0.02)
    assert [origin for origin, _ in router._answers] == [0, 1]
    one = next(iter(router._answers.values())).size()
    small = Router(tmp_path, remembered_bytes=int(one * 1.5))
    for origin in (0, 1):
        small._keep((origin, ALL_KINDS), small.timetable().answer(origin))
    assert [origin for origin, _ in small._answers] == [1]
    assert small._size <= one * 1.5


def test_details_are_the_same_before_and_after_packing(tmp_path):
    _write(tmp_path, {"2027-01-04": [_line("ICE 1", 600, 630)], "2027-01-05": []})
    answer = Timetable(tmp_path / "timetable.bin").answer(0)
    before = answer.details(1)
    answer.pack()
    assert answer.details(1) == before
    assert before["frequency"]["direct_trips"] == 1


def test_only_the_last_starts_keep_their_counts_and_others_get_them_again(tmp_path, monkeypatch):
    monkeypatch.setattr("server.router.KEEP_COUNTS", 1)
    _write(tmp_path, {"2027-01-04": [
        _line("ICE 1", 600, 630), _line("ICE 2", 700, 730, "s1", "s2")]})
    router = Router(tmp_path)
    timetable = router.timetable()
    for origin in (0, 1):
        router._keep((origin, ALL_KINDS), timetable.answer(origin))
    first, second = router._answers.values()
    assert (first.has_counts(), second.has_counts()) == (False, True)
    assert router._size == first.size() + second.size()
    assert router.answer(timetable, 0) is first
    details = router.answer(timetable, 0, counts=True).details(1)
    assert details["frequency"]["direct_trips"] == 1
