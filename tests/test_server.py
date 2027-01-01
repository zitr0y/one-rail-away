import contextlib
import json
import os
import shutil
from datetime import date

import pytest
from fastapi.testclient import TestClient

from pipeline.artifacts import write_json_with_gzip
from pipeline.build import build
from pipeline.compute import compute_all
from server.app import create_app
from server.router import Busy, Router
from tests.fixtures import make_fixture_feeds
from tests.test_build import _write_feeds_toml, empty_overrides


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("world")
    raw = tmp / "raw"
    cfgs = make_fixture_feeds(raw)
    countries_toml, names_toml = empty_overrides(tmp)
    feeds_toml = _write_feeds_toml(tmp, cfgs)
    build(
        raw,
        tmp / "graph",
        feeds_toml,
        None,
        date(2026, 7, 14),
        station_names_path=names_toml,
        station_countries_path=countries_toml,
    )
    out_dir = tmp / "out"
    with contextlib.chdir(tmp):  # compute_all defaults must not read the repo's live data
        compute_all(tmp / "graph", out_dir, feeds_path=feeds_toml)
    test_client = TestClient(create_app(out_dir))
    test_client.data_dir = out_dir  # stashed for tests that need the on-disk files
    return test_client


def test_stations_endpoint(client):
    stations = client.get("/api/stations").json()["stations"]
    assert {s["id"] for s in stations} == {"1111111", "2222222", "3333333", "4444444"}
    alpha = next(s for s in stations if s["id"] == "1111111")
    assert "n_dest" in alpha
    assert "is_capital" in alpha


def test_journeys_name_stations_by_their_position_in_the_station_list(client):
    listed = client.get("/api/stations").json()
    answer = client.get("/api/journeys/1111111").json()
    assert answer["version"] == listed["version"]
    assert listed["stations"][answer["origin"]]["id"] == "1111111"
    reached = {listed["stations"][row[0]]["id"] for row in answer["to"]}
    assert reached == {"2222222", "3333333", "4444444"}
    assert client.get("/api/journeys/9999999").status_code == 404


def test_journey_details(client):
    details = client.get("/api/journeys/1111111/2222222").json()
    assert details["direct_per_day"] == 2  # IC 100 and IC 101
    assert details["frequency"]["direct_trips"] >= 2
    assert set(details["histogram_by_trains"]) >= {"1"}
    assert client.get("/api/journeys/1111111/9999999").status_code == 404


def test_small_stations_and_a_busy_server(client, monkeypatch):
    assert client.get("/api/stations/small").json()["stations"] == []
    assert client.get("/api/journeys/1111111?kinds=buses").status_code == 422
    assert client.get("/api/journeys/1111111?kinds=regional").json()["to"] == []

    def busy(*args, **kwargs):
        raise Busy
    monkeypatch.setattr(Router, "answer", busy)
    refused = client.get("/api/journeys/2222222")
    assert (refused.status_code, refused.headers["retry-after"]) == (503, "5")


def test_journeys_follow_the_switch_to_a_new_data_set(client, tmp_path):
    for slot in ("a", "b"):
        shutil.copytree(client.data_dir, tmp_path / slot)
    timetable = (tmp_path / "b" / "timetable.bin").read_bytes()
    old = client.get("/api/journeys/1111111").json()["version"]
    new = old[:-2] + ("1Z" if old[-2] != "1" else "2Z")
    (tmp_path / "b" / "timetable.bin").write_bytes(timetable.replace(old.encode(), new.encode()))
    (tmp_path / "out").symlink_to("a")
    both = TestClient(create_app(tmp_path / "out"))
    first = both.get("/api/journeys/1111111")
    (tmp_path / "next").symlink_to("b")
    (tmp_path / "next").replace(tmp_path / "out")
    second = both.get("/api/journeys/1111111", headers={"If-None-Match": first.headers["etag"]})
    assert (first.json()["version"], second.json()["version"]) == (old, new)


def test_meta_and_503(client, tmp_path):
    assert client.get("/api/meta").json()["sample_date"] == "2026-07-14"
    empty = TestClient(create_app(tmp_path))
    assert empty.get("/api/meta").status_code == 503


def test_coverage_endpoint(client):
    r = client.get("/api/coverage")
    assert r.status_code == 200
    fc = r.json()
    assert fc["type"] == "FeatureCollection"
    # fixture likely produces only the dark tier; don't hardcode 2
    assert len(fc["features"]) > 0
    for feature in fc["features"]:
        assert "tier" in feature["properties"]


def test_coverage_gzip_compression(client):
    r = client.get("/api/coverage", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.headers.get("content-encoding") == "gzip"


def test_coverage_404_when_absent(tmp_path):
    empty = TestClient(create_app(tmp_path))
    assert empty.get("/api/coverage").status_code == 404


def test_cities_endpoint_and_404_when_absent(tmp_path):
    cities = {"Paris": ["paris-nord", "paris-lyon"]}
    write_json_with_gzip(tmp_path / "cities.json", json.dumps(cities))
    client = TestClient(create_app(tmp_path))
    assert client.get("/api/cities").json() == cities

    empty_dir = tmp_path / "empty"
    empty_dir.mkdir()
    empty = TestClient(create_app(empty_dir))
    assert empty.get("/api/cities").status_code == 404


# --- AV: pre-gzipped static artifacts + HTTP caching -----------------------

ARTIFACT_ENDPOINTS = {
    "/api/coverage": "coverage.json",
    "/api/cities": "cities.json",
    "/api/meta": "meta.json",
}


@pytest.mark.parametrize("url, filename", list(ARTIFACT_ENDPOINTS.items()))
def test_artifact_body_is_byte_identical_to_disk(client, url, filename):
    on_disk = (client.data_dir / filename).read_bytes()
    # httpx (TestClient) transparently decodes gzip, so .content is always
    # the decompressed body regardless of which representation was served.
    assert client.get(url).content == on_disk
    assert client.get(url, headers={"Accept-Encoding": "identity"}).content == on_disk


@pytest.mark.parametrize("url", [*ARTIFACT_ENDPOINTS, "/api/journeys/1111111"])
def test_content_encoding_reflects_accept_encoding(client, url):
    r = client.get(url, headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.headers.get("content-encoding") == "gzip"

    r = client.get(url, headers={"Accept-Encoding": "identity"})
    assert r.status_code == 200
    assert "content-encoding" not in r.headers


@pytest.mark.parametrize("url", [*ARTIFACT_ENDPOINTS, "/api/journeys/1111111"])
def test_cache_control_header_present(client, url):
    r = client.get(url)
    assert r.headers.get("cache-control") == "public, no-cache"


@pytest.mark.parametrize("url", [*ARTIFACT_ENDPOINTS, "/api/journeys/1111111"])
def test_conditional_request_returns_304(client, url):
    first = client.get(url)
    assert first.status_code == 200
    etag = first.headers["etag"]

    second = client.get(url, headers={"If-None-Match": etag})
    assert second.status_code == 304
    assert second.content == b""

    if "last-modified" in first.headers:
        third = client.get(url, headers={"If-Modified-Since": first.headers["last-modified"]})
        assert third.status_code == 304


def test_missing_gzip_sibling_is_a_loud_500_not_a_silent_fallback(tmp_path):
    """Deploys wipe data/out and rebuild fresh, so the pipeline always writes
    the .json and .json.gz pair together; a present .json with no .gz means
    something is broken and must be surfaced, not papered over by quietly
    serving the plain file to a gzip-accepting client."""
    (tmp_path / "coverage.json").write_text('{"type": "FeatureCollection", "features": []}')
    client = TestClient(create_app(tmp_path))

    assert client.get("/api/coverage", headers={"Accept-Encoding": "gzip"}).status_code == 500
    # A client that doesn't accept gzip is unaffected -- no gzip was ever needed.
    assert client.get("/api/coverage", headers={"Accept-Encoding": "identity"}).status_code == 200


def test_stale_gzip_sibling_is_a_loud_500(tmp_path):
    path = tmp_path / "coverage.json"
    write_json_with_gzip(path, '{"type": "FeatureCollection", "features": []}')
    # Simulate a stale .gz (older than the plain file it should mirror).
    os.utime(tmp_path / "coverage.json.gz", (path.stat().st_mtime - 10, path.stat().st_mtime - 10))
    path.write_text('{"type": "FeatureCollection", "features": [1]}')

    client = TestClient(create_app(tmp_path))
    assert client.get("/api/coverage", headers={"Accept-Encoding": "gzip"}).status_code == 500
    assert client.get("/api/coverage", headers={"Accept-Encoding": "identity"}).status_code == 200


def test_stations_and_search_notice_a_new_station_list(tmp_path):
    def write(names, mtime):
        write_json_with_gzip(tmp_path / "stations.json", json.dumps({"stations": [
            {"id": n, "name": n, "lat": 0, "lon": 0, "country": "AA", "has_reach": n != "Beta"}
            for n in names]}))
        os.utime(tmp_path / "stations.json", (mtime, mtime))

    client = TestClient(create_app(tmp_path))

    def search(q):
        found = client.get("/api/stations/search", params={"q": q}).json()["stations"]
        return [s["id"] for s in found]

    write(["Alpha", "Beta"], 1000)
    assert [s["id"] for s in client.get("/api/stations").json()["stations"]] == ["Alpha", "Beta"]
    assert (search("alp"), search("bet"), search("gam")) == (["Alpha"], [], [])
    write(["Alpha", "Beta", "Gamma"], 2000)
    assert search("gam") == ["Gamma"]


@pytest.fixture
def ids_file(client):
    """The /api/book tests' mapping file, removed afterwards: `client` is module-scoped."""
    path = client.data_dir / "trainline_ids.json"
    yield path
    path.unlink(missing_ok=True)


def test_book_redirects_matched_pair_to_results(client, capsys, ids_file):
    stations = client.get("/api/stations").json()["stations"]
    a, b = stations[0]["id"], stations[1]["id"]
    ids_file.write_text(json.dumps({a: "7630", b: "7480"}))
    resp = client.get("/api/book", params={"from": a, "to": b, "date": "2099-01-05"},
                      follow_redirects=False)
    assert resp.status_code == 302
    assert "urn%3Atrainline%3Ageneric%3Aloc%3A7630" in resp.headers["location"]
    assert "outwardDate=2099-01-05T06%3A00%3A00" in resp.headers["location"]
    assert f"BOOK from={a!r} to={b!r} date='2099-01-05' matched=true" in capsys.readouterr().out


def test_book_log_escapes_newlines(client, capsys):
    client.get("/api/book", params={"from": "a\nBOOK forged", "to": "b", "date": "x"},
               follow_redirects=False)
    out = capsys.readouterr().out
    assert "\nBOOK forged" not in out
    assert "from='a\\nBOOK forged'" in out


def test_book_unmatched_goes_to_homepage(client, ids_file):
    ids_file.write_text("{}")
    resp = client.get("/api/book", params={"from": "a", "to": "b", "date": "2099-01-05"},
                      follow_redirects=False)
    assert resp.status_code == 302
    assert resp.headers["location"] == "https://www.thetrainline.com/"


def test_book_without_mapping_file_goes_to_homepage(client, ids_file):
    ids_file.unlink(missing_ok=True)
    resp = client.get("/api/book", params={"from": "a", "to": "b", "date": "2099-01-05"},
                      follow_redirects=False)
    assert resp.headers["location"] == "https://www.thetrainline.com/"


def test_book_applies_link_prefix(client, monkeypatch, ids_file):
    monkeypatch.setenv("TRAINLINE_LINK_PREFIX", "https://prf.hn/click/camref:ABC/destination:")
    ids_file.write_text("{}")
    resp = client.get("/api/book", params={"from": "a", "to": "b", "date": "2099-01-05"},
                      follow_redirects=False)
    assert resp.headers["location"].startswith("https://prf.hn/click/camref:ABC/destination:https%3A")


def test_config_reports_affiliate_links_off(client, monkeypatch):
    monkeypatch.delenv("TRAINLINE_LINK_PREFIX", raising=False)
    resp = client.get("/api/config")
    assert resp.json() == {"affiliate_links": False}
    assert resp.headers["cache-control"] == "no-cache"


def test_config_reports_affiliate_links_on(client, monkeypatch):
    monkeypatch.setenv("TRAINLINE_LINK_PREFIX", "https://prf.hn/click/camref:ABC/destination:")
    assert client.get("/api/config").json() == {"affiliate_links": True}


def test_book_and_config_switch_to_omio(client, monkeypatch):
    monkeypatch.setenv("BOOKING_PARTNER", "omio")
    monkeypatch.delenv("BOOKING_LINK_PREFIX", raising=False)
    monkeypatch.delenv("TRAINLINE_LINK_PREFIX", raising=False)

    resp = client.get("/api/book", params={"from": "a", "to": "b", "date": "2099-01-05"},
                      follow_redirects=False)
    assert resp.status_code == 302
    assert resp.headers["location"] == "https://www.omio.com/"
    assert client.get("/api/config").json() == {"affiliate_links": False, "booking_partner": "Omio"}

    monkeypatch.setenv("BOOKING_LINK_PREFIX", "https://tp.media/r?marker=1&trs=2&p=2078&u=")
    resp = client.get("/api/book", params={"from": "a", "to": "b", "date": "2099-01-05"},
                      follow_redirects=False)
    assert resp.headers["location"] == (
        "https://tp.media/r?marker=1&trs=2&p=2078&u=https%3A%2F%2Fwww.omio.com%2F"
    )
    assert client.get("/api/config").json() == {"affiliate_links": True, "booking_partner": "Omio"}


def test_book_rejects_disallowed_prefix_host(client, monkeypatch):
    monkeypatch.setenv("BOOKING_PARTNER", "omio")
    monkeypatch.setenv("BOOKING_LINK_PREFIX", "https://evil.example/?u=")
    resp = client.get("/api/book", params={"from": "a", "to": "b", "date": "2099-01-05"},
                      follow_redirects=False)
    assert resp.status_code == 302
    assert resp.headers["location"] == "https://www.omio.com/"
    assert client.get("/api/config").json() == {"affiliate_links": False, "booking_partner": "Omio"}


def test_overlong_input_is_rejected(client):
    long = "a" * 300
    assert client.get(f"/api/journeys/{long}").status_code == 404
    assert client.get("/api/book", params={"from": long}).status_code == 422
    assert client.get("/api/stations/search", params={"q": long}).status_code == 422


@pytest.mark.parametrize(("accept", "encoding"), [
    ("gzip;q=0", None), ("br, gzip; q=0.0, *", None), ("GZIP", "gzip"), ("gzip;q=0.5", "gzip"),
])
@pytest.mark.parametrize("url", ["/api/journeys/1111111", "/api/coverage"])
def test_accept_encoding_variants(client, url, accept, encoding):
    response = client.get(url, headers={"Accept-Encoding": accept})
    assert response.status_code == 200
    assert response.headers.get("content-encoding") == encoding


def test_trainline_prefix_is_not_used_for_another_partner(client, monkeypatch):
    monkeypatch.setenv("BOOKING_PARTNER", "omio")
    monkeypatch.setenv("TRAINLINE_LINK_PREFIX", "https://prf.hn/click/camref:ABC/destination:")
    monkeypatch.delenv("BOOKING_LINK_PREFIX", raising=False)
    assert client.get("/api/config").json()["affiliate_links"] is False
    r = client.get("/api/book?from=x&to=y&date=2099-01-01", follow_redirects=False)
    assert r.headers["location"] == "https://www.omio.com/"
