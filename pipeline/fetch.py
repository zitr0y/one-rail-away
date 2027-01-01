"""Feed downloader with per-feed failure isolation.

A failure fetching one feed (network error, HTTP error status, etc.) never
aborts the others: it is logged with the feed name and recorded as not-ok
in fetch_meta.json, while remaining feeds continue to be fetched.
"""

import gzip
import json
import logging
import zipfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx

from pipeline.config import FeedConfig
from pipeline.gtfs import next_tuesday

logger = logging.getLogger(__name__)


def timetable_year(day: date) -> int:
    """European timetable year: year Y starts the day after the second Saturday
    of December Y-1."""
    december = date(day.year, 12, 1)
    second_saturday = december + timedelta(days=(5 - december.weekday()) % 7 + 7)
    return day.year + (day > second_saturday)


SLOVAK_DATASET = "https://data.slovensko.sk/datasety/"


def _newest_file(client: httpx.Client, url: str) -> str:
    """The address of a data set's file. The Slovak portal gives each version a new one."""
    if not url.startswith(SLOVAK_DATASET):
        return url
    resp = client.post("https://data.slovensko.sk/datasets/search", json={
        "language": "sk", "page": 1, "pageSize": 1, "requiredFacets": [],
        "filters": {"id": [url.removeprefix(SLOVAK_DATASET)]},
    })
    resp.raise_for_status()
    return resp.json()["items"][0]["distributions"][0]["downloadUrl"]


def _check_archive(path: Path, fmt: str) -> None:
    """Raise when a download is not a complete archive (error page, truncation)."""
    if fmt == "netex":
        with gzip.open(path) as f:
            if not f.read(1):
                raise ValueError("archive is empty")
            while f.read(1 << 20):  # reading to the end verifies length and CRC
                pass
        return
    with zipfile.ZipFile(path) as zf:
        if not any(name.endswith("stop_times.txt") for name in zf.namelist()):
            raise ValueError("archive has no stop_times.txt")


def fetch_all(
    feeds: dict[str, FeedConfig], raw_dir: Path, client: httpx.Client | None = None
) -> dict[str, bool]:
    """Download each feed to raw_dir/<name>.zip; write raw_dir/fetch_meta.json.

    Returns {name: ok} for every feed. One feed failing never prevents the
    others from being attempted, and a failed or broken download keeps the
    previous file.
    """
    raw_dir.mkdir(parents=True, exist_ok=True)
    own_client = client is None
    client = client or httpx.Client(timeout=120, follow_redirects=True)
    results: dict[str, bool] = {}
    meta: dict[str, dict] = {}
    try:
        for name, cfg in feeds.items():
            tmp = raw_dir / f"{name}.zip.tmp"
            stamp = datetime.now(UTC).isoformat()
            try:
                year = timetable_year(next_tuesday(date.today()))  # the day `ose build` samples
                url = _newest_file(client, cfg.url.replace("{timetable_year}", str(year)))
                resp = client.get(url)
                resp.raise_for_status()
                tmp.write_bytes(resp.content)
                _check_archive(tmp, cfg.format)
                tmp.replace(raw_dir / f"{name}.zip")
                results[name] = True
                logger.info("fetched %s (%d bytes)", name, len(resp.content))
            except Exception as exc:  # failure isolation: log, continue
                tmp.unlink(missing_ok=True)
                results[name] = False
                logger.error("failed to fetch feed %s: %s", name, exc)
            meta[name] = {"downloaded_at": stamp, "ok": results[name]}
    finally:
        if own_client:
            client.close()
    (raw_dir / "fetch_meta.json").write_text(json.dumps(meta, indent=2))
    return results


TRAINLINE_STATIONS_URL = (
    "https://raw.githubusercontent.com/trainline-eu/stations/master/stations.csv"
)


def fetch_trainline_stations(raw_dir: Path, client: httpx.Client | None = None) -> bool:
    """Download Trainline's open stations.csv (ODbL) to raw_dir/trainline_stations.csv.

    Used only to map stations to Trainline ids for the booking handoff. On
    failure the previous copy (if any) is kept and the run continues.
    """
    raw_dir.mkdir(parents=True, exist_ok=True)
    own_client = client is None
    client = client or httpx.Client(timeout=120, follow_redirects=True)
    try:
        resp = client.get(TRAINLINE_STATIONS_URL)
        resp.raise_for_status()
        tmp = raw_dir / "trainline_stations.csv.tmp"
        tmp.write_bytes(resp.content)
        tmp.replace(raw_dir / "trainline_stations.csv")
        logger.info("fetched trainline stations (%d bytes)", len(resp.content))
        return True
    except Exception as exc:  # never abort the pipeline over the booking lookup
        logger.error("failed to fetch trainline stations: %s", exc)
        return False
    finally:
        if own_client:
            client.close()
