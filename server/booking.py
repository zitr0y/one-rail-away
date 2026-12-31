"""Booking partner handoff target (backlog N, S).

Trainline's results-URL format is verified (2026-09-23) but not officially
documented, so every failure path falls back to its homepage. Omio and Rail
Europe open their homepages because bot protection prevented verifying a public
prefilled results URL (2026-12-31). Affiliate links are supplied via env;
redirect targets are restricted to a fixed list of partner hosts.
"""

import os
from datetime import date, timedelta
from urllib.parse import quote, urlencode, urlsplit

DEFAULT_PARTNER = "trainline"
HOMEPAGE = "https://www.thetrainline.com/"
RESULTS = "https://www.thetrainline.com/book/results"

PARTNERS: dict[str, tuple[str, str]] = {
    "trainline": ("Trainline", HOMEPAGE),
    "omio": ("Omio", "https://www.omio.com/"),
    "raileurope": ("Rail Europe", "https://www.raileurope.com/"),
}

ALLOWED_HOSTS: frozenset[str] = frozenset({
    "www.thetrainline.com",
    "www.omio.com",
    "www.raileurope.com",
    "prf.hn",
    "tp.media",
    "tp.st",
    "omio.tp.st",
    "raileurope.tp.st",
    "tp.click",
    "omio.tp.click",
    "raileurope.tp.click",
    "c91.travelpayouts.com",
    "click.linksynergy.com",
})


def is_allowed_redirect(url: str) -> bool:
    """True iff `url` is an HTTPS URL on one of the fixed partner hosts."""
    if not url or "\\" in url or any(ch.isspace() for ch in url):
        return False
    parts = urlsplit(url)
    return parts.scheme == "https" and parts.netloc.lower() in ALLOWED_HOSTS


def resolve_partner(raw: str | None) -> str:
    """Normalize a partner name, falling back to Trainline for unknown values."""
    key = (raw or "").strip().lower().replace("-", "").replace("_", "").replace(" ", "")
    return key if key in PARTNERS else DEFAULT_PARTNER


def booking_partner() -> str:
    return resolve_partner(os.environ.get("BOOKING_PARTNER"))


def booking_prefix() -> str:
    """Configured affiliate prefix/link if on an allowed partner host, else ''."""
    raw = os.environ.get("BOOKING_LINK_PREFIX", "").strip()
    if not raw and booking_partner() == DEFAULT_PARTNER:
        raw = os.environ.get("TRAINLINE_LINK_PREFIX", "").strip()
    return raw if is_allowed_redirect(raw) else ""


def booking_config() -> dict:
    """Public /api/config payload; default Trainline keeps the original shape."""
    partner = booking_partner()
    cfg: dict[str, object] = {"affiliate_links": bool(booking_prefix())}
    if partner != DEFAULT_PARTNER:
        cfg["booking_partner"] = PARTNERS[partner][0]
    return cfg


def booking_target(
    from_id: str,
    to_id: str,
    date_str: str,
    ids: dict[str, str],
    today: date,
    prefix: str,
    partner: str = DEFAULT_PARTNER,
) -> tuple[str, bool]:
    """(url to redirect to, whether it is a prefilled results search)."""
    resolved = resolve_partner(partner)
    _, homepage = PARTNERS[resolved]
    matched = False
    if resolved == "trainline":
        origin, destination = ids.get(from_id), ids.get(to_id)
        try:
            travel = date.fromisoformat(date_str)
        except ValueError:
            travel = None
        # One day of slack: `today` is Berlin's, and a user west of it picking their
        # local today late in the evening is already on Berlin's tomorrow.
        matched = bool(
            origin and destination and origin != destination
            and travel and travel >= today - timedelta(days=1)
        )
        if matched:
            target = RESULTS + "?" + urlencode({
                "journeySearchType": "single",
                "origin": f"urn:trainline:generic:loc:{origin}",
                "destination": f"urn:trainline:generic:loc:{destination}",
                "outwardDate": f"{travel.isoformat()}T06:00:00",
                "outwardDateType": "departAfter",
                "selectedTab": "train",
                # One adult; Trainline asks for a date of birth per passenger.
                "passengers[]": date(today.year - 30, 1, 1).isoformat(),
            })
        else:
            target = homepage
    else:
        target = homepage

    clean_prefix = prefix.strip()
    if clean_prefix and is_allowed_redirect(clean_prefix):
        if clean_prefix.endswith((":", "=")):
            target = clean_prefix + quote(target, safe="")
        else:
            target = clean_prefix
            matched = False

    if not is_allowed_redirect(target):
        return homepage, False
    return target, matched
