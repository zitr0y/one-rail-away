"""Minimal reader for the Trenitalia Italian-profile NeTEx L1 publication.

This deliberately supports only the elements emitted by the registration-free
Trenitalia National Access Point asset: StopPlace/ScheduledStopPoint,
ServiceJourneyPattern, ServiceJourney and UIC operating-day bitmaps.  It is
not a general NeTEx-to-GTFS converter.

Performance note (backlog AT): the gzipped XML publication is parsed and every
static lookup table (lines, operating periods, day-type assignments, places,
patterns, per-journey stop lists) is built exactly ONCE per feed
(`_parse_feed_once`), regardless of how many sample dates are requested --
only the per-`ServiceJourney` day-bitmap check (`_runs`) varies by date.
`load_feed_days` derives each requested date's `(stops, trips)` from that
shared, day-independent parse. As with `pipeline.gtfs`, every `Trip`/
`StopTime` handed to a caller is a FRESH instance built from cached
primitives -- never shared across dates (see `pipeline.gtfs`'s module
docstring for why that matters: `build.py` sets `trip.feeds` per date).

Timezone: journey times are assumed to be on `pipeline.gtfs.REF_TZ`'s clock
(CET/CEST) -- true for Trenitalia (Europe/Rome), which is the only NeTEx feed.
If a non-CET NeTEx feed ever lands, normalize here like `_agency_shift_min`
does for GTFS.
"""

import gzip
import re
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from copy import copy
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import NamedTuple

from pipeline.config import FeedConfig
from pipeline.gtfs import RawStop, _minutes
from pipeline.models import StopTime, Trip

NS = {"n": "http://www.netex.org.uk/netex"}

# Upstream defect verified 2026-07-14: the NAP publishes Napoli Afragola as
# (10.1, 40.1), transposing neither Italy nor any plausible station location.
# The replacement is the geotagged station location recorded by Wikimedia/OSM.
COORDINATE_FIXES = {
    "IT::ScheduledStopPoint:otherTRENITALIA:830009988": (40.931758, 14.331131),
}


def _text(element: ET.Element | None, name: str) -> str:
    if element is None:
        return ""
    child = element.find(f"n:{name}", NS)
    return (child.text or "").strip() if child is not None else ""


def _ref(element: ET.Element | None, name: str) -> str:
    if element is None:
        return ""
    child = element.find(f".//n:{name}", NS)
    return child.get("ref", "") if child is not None else ""


def _coordinates(location: ET.Element | None) -> tuple[float | None, float | None]:
    """(lat, lon), or (None, None) when missing or the (0, 0) placeholder (as in gtfs.py)."""
    lat, lon = float(_text(location, "Latitude") or 0), float(_text(location, "Longitude") or 0)
    return (lat, lon) if lat or lon else (None, None)


def feed_validity_window(path: Path) -> tuple[str, str] | None:
    """Return the min/max UIC operating-period dates in this publication."""
    bounds: list[str] = []
    fields = {f"{{{NS['n']}}}{name}" for name in ("FromDate", "ToDate", "ValidDayBits")}
    with gzip.open(path, "rb") as source:
        for _event, element in ET.iterparse(source):
            if element.tag in fields:
                continue  # read below, when its period ends
            if element.tag == f"{{{NS['n']}}}UicOperatingPeriod":
                start = _text(element, "FromDate")[:10]
                # ToDate is optional: the bitmap has one bit per day from FromDate on.
                days = max(len(_text(element, "ValidDayBits")) - 1, 0)
                if start:
                    last = date.fromisoformat(start) + timedelta(days=days)
                    bounds.extend((start, _text(element, "ToDate")[:10] or last.isoformat()))
            element.clear()  # streaming: the whole tree takes 1.6 GB
    if not bounds:
        return None
    normalized = [value.replace("-", "") for value in bounds]
    return min(normalized), max(normalized)


class _Assignment(NamedTuple):
    period: str  # OperatingPeriodRef id, or ""
    day: str  # single ISO date, or ""
    available: bool


@dataclass
class _ParsedJourney:
    trip_id: str
    train: str  # final display label, "<line short name> <journey name>"
    daytypes: list[str]  # DayTypeRef ids; a journey runs iff any resolves to a "1" bit
    stops: list[tuple[str, int, int]]  # (stop_id, arr_minutes, dep_minutes), passing-time order


@dataclass
class _ParsedFeed:
    places: dict[str, RawStop]
    periods: dict[str, tuple[date, str]]
    assignments: dict[str, list[_Assignment]]  # by DayTypeRef id
    journeys: list[_ParsedJourney]  # document order; already line/stop-count filtered


def _applies(
    periods: dict[str, tuple[date, str]], assignment: _Assignment, sample_date: date
) -> bool:
    if assignment.day:
        return assignment.day == sample_date.isoformat()
    period = periods.get(assignment.period)
    if period is None:
        return False
    start, bits = period
    offset = (sample_date - start).days
    return 0 <= offset < len(bits) and bits[offset] == "1"


def _runs(parsed: _ParsedFeed, daytype: str, sample_date: date) -> bool:
    """Any assignment covers the date and none marks it unavailable."""
    available = [
        a.available
        for a in parsed.assignments.get(daytype, [])
        if _applies(parsed.periods, a, sample_date)
    ]
    return bool(available) and all(available)


_LOOKUPS = ("Line", "UicOperatingPeriod", "DayTypeAssignment", "StopPlace",
            "ScheduledStopPoint", "ServiceJourneyPattern")


def _stream(path: Path, *names: str) -> Iterator[ET.Element]:
    """Every element with one of these names, in document order. All others are freed
    while reading: the whole tree takes 1.8 GB, the server caps the build at 2.5 GB."""
    wanted = {f"{{{NS['n']}}}{name}" for name in names}
    depth = 0  # inside this many wanted elements
    with gzip.open(path, "rb") as source:
        for event, element in ET.iterparse(source, events=("start", "end")):
            if event == "start":
                depth += element.tag in wanted
                continue
            depth -= element.tag in wanted
            if depth == 0:
                if element.tag in wanted:
                    yield element
                element.clear()


def _parse_feed_once(path: Path, cfg: FeedConfig) -> _ParsedFeed:
    """Parse the gzipped XML publication and every static lookup table ONCE.

    Everything here (line selection, operating-period bitmaps, stop places,
    per-journey stop lists) is day-independent -- only whether a given
    journey's day-type bitmap has a "1" bit at a given date's offset varies,
    which `_derive_day` checks per requested date against the cached
    `_ParsedFeed.journeys` (already filtered to line-allowed, >=2-stop
    journeys, in document order).
    """
    root = ET.Element("lookups")
    for element in _stream(path, *_LOOKUPS):
        root.append(copy(element))  # the original is freed
    allow = [re.compile(pattern) for pattern in cfg.route_allow]
    lines = {
        line.get("id", ""): (_text(line, "ShortName"), _text(line, "Name"))
        for line in root.findall(".//n:Line", NS)
    }
    selected_lines = {
        line_id for line_id, (short, long) in lines.items()
        if any(pattern.search(short) or pattern.search(long) for pattern in allow)
    }
    periods: dict[str, tuple[date, str]] = {}
    for period in root.findall(".//n:UicOperatingPeriod", NS):
        start = _text(period, "FromDate")[:10]
        if start:
            periods[period.get("id", "")] = (
                date.fromisoformat(start), _text(period, "ValidDayBits")
            )
    assignments: dict[str, list[_Assignment]] = {}
    for item in root.findall(".//n:DayTypeAssignment", NS):
        assignments.setdefault(_ref(item, "DayTypeRef"), []).append(_Assignment(
            period=_ref(item, "OperatingPeriodRef"),
            day=_text(item, "Date")[:10],
            available=_text(item, "isAvailable") != "false",
        ))

    places: dict[str, RawStop] = {}
    for place in root.findall(".//n:StopPlace", NS):
        lat, lon = _coordinates(place.find("n:Centroid/n:Location", NS))
        places[place.get("id", "")] = RawStop(
            stop_id=place.get("id", ""), name=_text(place, "Name"), lat=lat, lon=lon
        )
    # The inspected Trenitalia export puts the station name and coordinates
    # directly on ScheduledStopPoint and does not emit StopPlaceRef.  Retain
    # StopPlaceRef support for the compact hierarchy used by profile variants.
    scheduled_to_place: dict[str, str] = {}
    for point in root.findall(".//n:ScheduledStopPoint", NS):
        stop_id = point.get("id", "")
        place_id = _ref(point, "StopPlaceRef")
        if place_id:
            scheduled_to_place[stop_id] = place_id
            continue
        lat, lon = COORDINATE_FIXES.get(stop_id) or _coordinates(point.find("n:Location", NS))
        places[stop_id] = RawStop(stop_id=stop_id, name=_text(point, "Name"), lat=lat, lon=lon)
        scheduled_to_place[stop_id] = stop_id
    patterns: dict[str, tuple[str, dict[str, str]]] = {}
    for pattern in root.findall(".//n:ServiceJourneyPattern", NS):
        point_to_stop = {
            point.get("id", ""): scheduled_to_place.get(_ref(point, "ScheduledStopPointRef"), "")
            for point in pattern.findall(".//n:StopPointInJourneyPattern", NS)
        }
        patterns[pattern.get("id", "")] = (_ref(pattern, "LineRef"), point_to_stop)

    journeys: list[_ParsedJourney] = []
    for journey in _stream(path, "ServiceJourney"):
        daytypes = [item.get("ref", "") for item in journey.findall(".//n:DayTypeRef", NS)]
        line_id, point_to_stop = patterns.get(_ref(journey, "ServiceJourneyPatternRef"), ("", {}))
        if line_id not in selected_lines:
            continue
        short, _long = lines[line_id]
        stop_times: list[tuple[str, int, int]] = []
        for passing in journey.findall(".//n:TimetabledPassingTime", NS):
            stop_id = point_to_stop.get(_ref(passing, "StopPointInJourneyPatternRef"), "")
            if not stop_id or stop_id not in places:
                continue
            arrival, departure = _text(passing, "ArrivalTime"), _text(passing, "DepartureTime")
            if not (arrival or departure):
                continue
            arrival_day_offset = int(_text(passing, "ArrivalDayOffset") or "0") * 1440
            departure_day_offset = int(_text(passing, "DepartureDayOffset") or "0") * 1440
            # A missing time copies the other one including its day offset.
            arr = _minutes(arrival) + arrival_day_offset if arrival else None
            dep = _minutes(departure) + departure_day_offset if departure else None
            stop_times.append((
                stop_id, dep if arr is None else arr, arr if dep is None else dep
            ))
        if len(stop_times) < 2:
            continue
        name = _text(journey, "Name")
        journeys.append(_ParsedJourney(
            trip_id=journey.get("id", ""),
            train=f"{short} {name}".strip(),
            daytypes=daytypes,
            stops=stop_times,
        ))
    return _ParsedFeed(
        places=places, periods=periods, assignments=assignments, journeys=journeys
    )


def _derive_day(parsed: _ParsedFeed, sample_date: date) -> tuple[list[RawStop], list[Trip]]:
    """Build one date's (stops, trips) from a shared `_ParsedFeed`. Every
    `StopTime`/`Trip` here is a brand-new instance (see module docstring)."""
    used_stops: dict[str, RawStop] = {}
    trips: list[Trip] = []
    for j in parsed.journeys:
        if not any(_runs(parsed, dt, sample_date) for dt in j.daytypes):
            continue
        stops = [StopTime(station=stop_id, arr=arr, dep=dep) for stop_id, arr, dep in j.stops]
        for stop_id, _arr, _dep in j.stops:
            used_stops[stop_id] = parsed.places[stop_id]
        trips.append(Trip(trip_id=j.trip_id, train=j.train, stops=stops))
    return list(used_stops.values()), trips


def load_feed(path: Path, cfg: FeedConfig, sample_date: date) -> tuple[list[RawStop], list[Trip]]:
    """Read active, allowlisted Trenitalia journeys for ``sample_date``."""
    return _derive_day(_parse_feed_once(path, cfg), sample_date)


def load_feed_days(
    path: Path, cfg: FeedConfig, days: list[date]
) -> dict[str, tuple[list[RawStop], list[Trip]]]:
    """Parse the publication ONCE; derive one `(stops, trips)` result per
    requested date. See module docstring for why this is provably
    byte-identical to calling `load_feed` once per date."""
    parsed = _parse_feed_once(path, cfg)
    return {day.isoformat(): _derive_day(parsed, day) for day in days}
