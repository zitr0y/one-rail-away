import tomllib
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, model_validator


class FeedConfig(BaseModel):
    url: str  # may contain {timetable_year}, filled in at fetch time
    country: str
    license: str
    route_allow: list[str]  # regexes matched against route short/long name
    # Optional GTFS route_type allowlist (e.g. ["3"] for buses).
    route_types: list[str] | None = None
    # The Italian national access point publishes the Trenitalia timetable as
    # NeTEx L1 gzipped XML; all other current feeds are GTFS zip archives.
    format: Literal["gtfs", "netex"] = "gtfs"
    # Optional trip-level filter: regexes matched against trips.txt
    # trip_short_name. When set, a trip is kept only if its route passes
    # route_allow AND its trip_short_name matches one of these, and the
    # trip_short_name becomes the train display label. Needed for feeds whose
    # route names carry no train category (OEBB: corridor codes like "A10-1",
    # with the real category "RJ 658" living in trip_short_name).
    trip_allow: list[str] | None = None
    # Optional stop-id-level trip filter: regexes matched against the stop_ids a
    # trip serves; a trip is kept only if at least one of its stop ids matches.
    # Needed for feeds where the commercial brand lives only in per-brand stop
    # ids (SNCF combined export: "StopPoint:OCETGV INOUI-87686006" vs
    # "StopPoint:OCETrain TER-...", with no brand in route or trip fields).
    stop_id_allow: list[str] | None = None
    # Optional stop-id brand table: regex pattern -> brand word. When set, the
    # patterns act as the stop-id trip filter (same semantics as stop_id_allow)
    # AND each kept trip is relabeled "<brand> <trip_headsign>". Needed for the
    # SNCF combined export: the commercial brand lives only in per-brand stop
    # ids and the train number only in trip_headsign (route_short_name is an
    # opaque line code like "802A").
    stop_id_brand: dict[str, str] | None = None
    # Leave out stops without boarding and alighting (SNCB: "Mouscron-Frontière"). Not for
    # every feed: through.py joins some trains at such border points.
    skip_closed_stops: bool = False
    uic_regex: str | None = None  # extracts UIC code from stop_id

    @model_validator(mode="after")
    def _single_stop_id_filter(self) -> "FeedConfig":
        if self.stop_id_allow and self.stop_id_brand:
            raise ValueError("set stop_id_allow or stop_id_brand, not both")
        return self


class LocalConfig(FeedConfig):
    """The local trains of a country (pipeline/local_trains.py)."""

    url: str = ""  # empty: they are in the zip of `feed`
    license: str = ""
    feed: str = ""
    label: str = ""  # goes before the train's name: "TER " for "K16"

    @model_validator(mode="after")
    def _one_source(self) -> "LocalConfig":
        if bool(self.url) == bool(self.feed):
            raise ValueError("set url or feed, not both")
        return self


def load_feeds(path: Path) -> dict[str, FeedConfig]:
    raw = tomllib.loads(path.read_text(encoding="utf-8"))
    return {name: FeedConfig(**cfg) for name, cfg in raw.get("feeds", {}).items()}


def load_local(path: Path) -> dict[str, LocalConfig]:
    raw = tomllib.loads(path.read_text(encoding="utf-8"))
    return {name: LocalConfig(**cfg) for name, cfg in raw.get("local", {}).items()}
