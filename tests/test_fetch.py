import gzip
import json
from datetime import date

import httpx
import pytest

from pipeline.config import FeedConfig
from pipeline.fetch import (
    TRAINLINE_STATIONS_URL,
    fetch_all,
    fetch_trainline_stations,
    timetable_year,
)
from pipeline.gtfs import next_tuesday
from tests.fixtures import LANDIA, _zip


def _cfg(url: str) -> FeedConfig:
    return FeedConfig(url=url, country="XX", license="test", route_allow=[])


def test_fetch_isolates_failures(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        if "good" in str(request.url):
            return httpx.Response(200, content=_zip(LANDIA))
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(handler))
    results = fetch_all(
        {"good": _cfg("https://x/good.zip"), "bad": _cfg("https://x/bad.zip")},
        tmp_path,
        client,
    )
    assert results == {"good": True, "bad": False}
    assert (tmp_path / "good.zip").read_bytes().startswith(b"PK")
    assert not (tmp_path / "bad.zip").exists()
    meta = json.loads((tmp_path / "fetch_meta.json").read_text())
    assert meta["good"]["ok"] and not meta["bad"]["ok"]


def test_fetch_looks_up_the_newest_slovak_file(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            assert json.loads(request.content)["filters"] == {"id": ["abc"]}
            return httpx.Response(200, json={
                "items": [{"distributions": [{"downloadUrl": "https://x/v7.zip"}]}]})
        assert str(request.url) == "https://x/v7.zip"
        return httpx.Response(200, content=_zip(LANDIA))

    client = httpx.Client(transport=httpx.MockTransport(handler))
    feed = _cfg("https://data.slovensko.sk/datasety/abc")
    assert fetch_all({"zsr": feed}, tmp_path, client) == {"zsr": True}


def test_fetch_trainline_stations_writes_file(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == TRAINLINE_STATIONS_URL
        return httpx.Response(200, content=b"id;name\n1;A\n")

    client = httpx.Client(transport=httpx.MockTransport(handler))
    assert fetch_trainline_stations(tmp_path, client) is True
    assert (tmp_path / "trainline_stations.csv").read_bytes() == b"id;name\n1;A\n"


def test_fetch_trainline_stations_keeps_previous_on_failure(tmp_path):
    (tmp_path / "trainline_stations.csv").write_bytes(b"old")
    client = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(503)))
    assert fetch_trainline_stations(tmp_path, client) is False
    assert (tmp_path / "trainline_stations.csv").read_bytes() == b"old"


@pytest.mark.parametrize(("day", "year"), [
    (date(2026, 12, 12), 2026),  # second Saturday
    (date(2026, 12, 13), 2027),
    (date(2027, 1, 1), 2027),
    (date(2027, 12, 11), 2027),
    (date(2027, 12, 12), 2028),
    (date(2029, 12, 8), 2029),  # December starting on a Saturday
    (date(2029, 12, 9), 2030),
])
def test_timetable_year_changes_after_second_saturday_of_december(day, year):
    assert timetable_year(day) == year


def test_fetch_fills_timetable_year_in_url(tmp_path):
    seen = []
    client = httpx.Client(transport=httpx.MockTransport(
        lambda request: seen.append(str(request.url)) or httpx.Response(404)
    ))
    fetch_all({"a": _cfg("https://x/{timetable_year}.zip")}, tmp_path, client)
    assert seen == [f"https://x/{timetable_year(next_tuesday(date.today()))}.zip"]


@pytest.mark.parametrize(("fmt", "body"), [
    ("gtfs", b"<html>maintenance</html>"),
    ("gtfs", _zip(LANDIA)[:-40]),
    ("gtfs", _zip({"readme.txt": "moved"})),
    ("netex", b""),
    ("netex", gzip.compress(b"<xml/>" * 100)[:-10]),
])
def test_broken_download_keeps_the_previous_file(tmp_path, fmt, body):
    (tmp_path / "a.zip").write_bytes(b"last good")
    transport = httpx.MockTransport(lambda r: httpx.Response(200, content=body))
    client = httpx.Client(transport=transport)
    cfg = _cfg("https://x/a.zip").model_copy(update={"format": fmt})
    assert fetch_all({"a": cfg}, tmp_path, client) == {"a": False}
    assert (tmp_path / "a.zip").read_bytes() == b"last good"
    assert not (tmp_path / "a.zip.tmp").exists()
