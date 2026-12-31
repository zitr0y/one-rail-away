from datetime import date
from urllib.parse import parse_qs, urlsplit

from server.booking import HOMEPAGE, booking_target, is_allowed_redirect

IDS = {"x:berlin": "7630", "x:munich": "7480"}
TODAY = date(2026, 9, 23)


def test_matched_pair_builds_results_url():
    url, matched = booking_target("x:berlin", "x:munich", "2026-09-29", IDS, TODAY, "")
    assert matched is True
    parts = urlsplit(url)
    assert f"{parts.scheme}://{parts.netloc}{parts.path}" == "https://www.thetrainline.com/book/results"
    q = parse_qs(parts.query)
    assert q["journeySearchType"] == ["single"]
    assert q["origin"] == ["urn:trainline:generic:loc:7630"]
    assert q["destination"] == ["urn:trainline:generic:loc:7480"]
    assert q["outwardDate"] == ["2026-09-29T06:00:00"]
    assert q["outwardDateType"] == ["departAfter"]
    assert q["selectedTab"] == ["train"]
    assert q["passengers[]"] == ["1996-01-01"]


def test_today_is_allowed():
    _, matched = booking_target("x:berlin", "x:munich", "2026-09-23", IDS, TODAY, "")
    assert matched is True


def test_unmatched_station_falls_back_to_homepage():
    result = booking_target("x:berlin", "x:nowhere", "2026-09-29", IDS, TODAY, "")
    assert result == (HOMEPAGE, False)


def test_yesterday_is_allowed_for_timezone_slack():
    _, matched = booking_target("x:berlin", "x:munich", "2026-09-22", IDS, TODAY, "")
    assert matched is True


def test_past_date_falls_back_to_homepage():
    assert booking_target("x:berlin", "x:munich", "2026-09-21", IDS, TODAY, "") == (HOMEPAGE, False)


def test_malformed_date_falls_back_to_homepage():
    assert booking_target("x:berlin", "x:munich", "29.09.2026", IDS, TODAY, "") == (HOMEPAGE, False)


def test_prefix_wraps_and_encodes_target():
    url, _ = booking_target("x:berlin", "x:nowhere", "2026-09-29", IDS, TODAY,
                            "https://prf.hn/click/camref:ABC/destination:")
    assert url == "https://prf.hn/click/camref:ABC/destination:https%3A%2F%2Fwww.thetrainline.com%2F"


def test_same_origin_and_destination_falls_back_to_homepage():
    assert booking_target("x:berlin", "x:berlin", "2026-09-29", IDS, TODAY, "") == (HOMEPAGE, False)


def test_omio_homepage_and_travelpayouts_links():
    assert booking_target("x:berlin", "x:munich", "2026-09-29", IDS, TODAY, "", partner="omio") == (
        "https://www.omio.com/", False,
    )
    wrapped, matched = booking_target(
        "x:berlin", "x:munich", "2026-09-29", IDS, TODAY,
        "https://tp.media/r?marker=123&trs=456&p=2078&u=", partner="omio",
    )
    assert matched is False
    assert wrapped == "https://tp.media/r?marker=123&trs=456&p=2078&u=https%3A%2F%2Fwww.omio.com%2F"
    short, matched = booking_target(
        "x:berlin", "x:munich", "2026-09-29", IDS, TODAY,
        "https://omio.tp.st/AbCdEf", partner="omio",
    )
    assert (short, matched) == ("https://omio.tp.st/AbCdEf", False)


def test_raileurope_and_unknown_partner_fallback():
    assert booking_target("x:berlin", "x:munich", "2026-09-29", IDS, TODAY, "",
                          partner="rail-europe") == ("https://www.raileurope.com/", False)
    url, matched = booking_target("x:berlin", "x:munich", "2026-09-29", IDS, TODAY, "",
                                  partner="unknown-partner")
    assert matched is True
    assert url.startswith("https://www.thetrainline.com/book/results?")


def test_disallowed_redirect_hosts_are_rejected():
    bad = [
        "https://evil.example/?u=",
        "http://www.omio.com/",
        "//evil.example/",
        "https://www.omio.com@evil.example/",
        "https://www.omio.com.evil.example/",
        "https://tp.media/r\r\nX-Inject: 1",
        "javascript:alert(1)",
    ]
    for candidate in bad:
        assert is_allowed_redirect(candidate) is False
        assert booking_target("x:berlin", "x:munich", "2026-09-29", IDS, TODAY,
                              candidate, partner="omio") == ("https://www.omio.com/", False)
