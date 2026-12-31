# onestopeurope Read-Only Audit

## 1. `extra_trips` routes all out-of-week services across the entire year as one synthetic day, fabricating impossible cross-date journeys and overwriting real daily routes
- **Location**: [`pipeline/build.py:338-348`](pipeline/build.py#L338-L348), [`pipeline/build.py:387`](pipeline/build.py#L387), [`pipeline/compute.py:194-209`](pipeline/compute.py#L194-L209)
- **Concrete input/state -> wrong result**: Every `service_id` not active during the sampled week (winter, summer, Easter, Christmas, construction reroutes across all feeds) is pooled into one flat `extra_trips` list, passed through `join_through_services()` (which also produced the ~11M ambiguous pairs noted in [`pipeline/through.py:24-25`](pipeline/through.py#L24-L25)), never checked by `validate(stations, all_trips)`, and routed with full 3-train RAPTOR (`compute_reachability(extra_trips, ...)`). If a January-only train `A -> X` and an August-only train `X -> B` have compatible clock times, RAPTOR fabricates a 2-train journey across months. Worse, [`pipeline/compute.py:203-209`](pipeline/compute.py#L203-L209) minimizes `duration_min` across all `evidence[dest].values()` including `"extra"`, so a fabricated cross-season combo or one-off holiday train that is faster overwrites the real daily journey shown for a `year_round` destination.
- **Smallest fix**: Skip `join_through_services` on `extra_trips`, pass `extra_trips` to `validate()`, run `compute_reachability(extra_trips, ..., max_trains=1)`, and only insert `extra_evidence[dest]` when `dest not in evidence`.
- **Confidence**: High

## 2. `histogram_by_trains` uses global `sample_dates` instead of `covered_dates`, injecting 7+ phantom zero-service columns into every route's heat strip when any single feed has a shifted window
- **Location**: [`pipeline/compute.py:249`](pipeline/compute.py#L249) (with [`pipeline/cli.py:66`](pipeline/cli.py#L66))
- **Concrete input/state -> wrong result**: `cli.py` sets `sample_dates` to the union of every feed's individual `service_week_dates`. If any single feed (e.g., CP's rolling weekly export or a stale feed) resolves to a different week than the rest, `sample_dates` contains 8–14 dates. While `frequency` correctly uses `covered_dates` ([`pipeline/compute.py:216-241`](pipeline/compute.py#L216-L241)), line 249 passes `sample_dates` to `_tiered_histogram`. Every pure `db_fern`/SNCF/ÖBB/etc. route gets 7 real days plus 7 `[0] * 24` phantom zero days for dates its feed was never sampled, rendering a broken 14-column half-empty heat strip in the UI.
- **Smallest fix**: Pass `covered_dates` instead of `sample_dates` to `_tiered_histogram(histograms.get(dest, {}), covered_dates)` at [`pipeline/compute.py:249`](pipeline/compute.py#L249).
- **Confidence**: High

## 3. Trains departing 00:00–04:59 local time are invisible to `compute_reachability` but counted in `direct_per_day`, `frequency`, and `histogram_by_trains`
- **Location**: [`pipeline/raptor.py:364-370`](pipeline/raptor.py#L364-L370) vs [`pipeline/raptor.py:92-144`](pipeline/raptor.py#L92-L144) and [`pipeline/compute.py:173-189`](pipeline/compute.py#L173-L189)
- **Concrete input/state -> wrong result**: `compute_reachability` starts its departure-floor loop at `5 * 60 - origin_off` (05:00 local), whereas `compute_departure_evidence` scans every departure from `origin`. For a direct early/night train `O -> D` departing at 04:30 (`dep=270`) alongside a daytime 2-train route at 08:00, `compute_reachability` omits the direct train (`journeys` has only `[Journey(trains=2, ...)]`), while `compute_departure_evidence` counts it (`direct_per_day=1`, `histogram_by_trains["1"]` has 1 train at hour 4) — producing a self-contradictory reach file. If the 00:00–04:59 train is the only service to `D`, `D` disappears from `O`'s map completely.
- **Smallest fix**: Start the floor loop at midnight local time: `range(-origin_off, 24 * 60 - origin_off, 60)` (floor deduplication skips hours with no departures at zero extra cost).
- **Confidence**: High

## 4. NeTEx overnight trains compute `dep` 24 hours before `arr` when `DepartureTime` is omitted (and abort `validate()` when `ArrivalTime` is omitted on Day 1)
- **Location**: [`pipeline/netex.py:181-191`](pipeline/netex.py#L181-L191) (unflagged by [`pipeline/build.py:122-126`](pipeline/build.py#L122-L126))
- **Concrete input/state -> wrong result**: `netex.py` applies `arrival_day_offset` to `arrival or departure` and `departure_day_offset` to `departure or arrival` independently. At the final stop of every overnight Trenitalia train (e.g., `<ArrivalTime>00:15:00</ArrivalTime><ArrivalDayOffset>1</ArrivalDayOffset>` with no `DepartureTime`/`DepartureDayOffset`, as in [`tests/test_gtfs.py:166`](tests/test_gtfs.py#L166)), `netex.py` produces `StopTime(arr=1455, dep=15)` — `dep` is 24 hours before `arr`. If an intermediate Day-1 stop omits `DepartureTime`, RAPTOR boards at `15` (00:15 Day 0) and corrupts durations by 1440 min; if a Day-1 stop omits `ArrivalTime` (`DepartureTime=00:15:00`, `DepartureDayOffset=1`), `arr=15 < prev.dep` causes `validate()` to abort the entire build.
- **Smallest fix**: Compute `arr = _minutes(arrival) + arrival_day_offset if arrival else None` and `dep = _minutes(departure) + departure_day_offset if departure else None`, then fall back `arr = dep` / `dep = arr` using the offset-adjusted values, and check `s.dep < s.arr` in `validate()`.
- **Confidence**: High

## 5. Public search `normalize()` omits stroke-letter folding (`ł`, `ø`, `æ`, `œ`, `đ`, `ß`), breaking ASCII queries for Polish, Danish, and German stations
- **Location**: [`server/app.py:146-148`](server/app.py#L146-L148) (contrast [`pipeline/merge.py:92-98`](pipeline/merge.py#L92-L98) and [`pipeline/trainline.py:33-36`](pipeline/trainline.py#L33-L36))
- **Concrete input/state -> wrong result**: NFKD does not decompose `ł`, `ø`, `æ`, `œ`, `đ`, or `ß`. Only `København` and `Łódź` were patched in `EXONYMS`; every other station with those letters is unsearchable from an ASCII keyboard: `GET /api/stations/search?q=bialystok` returns `[]` for `Białystok` (`normalize("Białystok") == "białystok"`), and similarly for `Kołobrzeg`, `Włocławek`, `Piła Główna`, `Słupsk`, `Helsingør`, `Næstved`, `Sønderborg`, `Gießen`.
- **Smallest fix**: Translate `{"ł": "l", "ø": "o", "đ": "d", "æ": "ae", "œ": "oe", "ß": "ss"}` (case-insensitively) before NFKD in `server/app.py:normalize()` and update the two non-ASCII `EXONYMS` values (`"københavn" -> "kobenhavn"`, `"łodz" -> "lodz"`).
- **Confidence**: High

## 6. `fetch_all` overwrites the last known-good feed zip in place without archive validation, destroying local fallback data on HTTP 200 error pages or truncated downloads
- **Location**: [`pipeline/fetch.py:37-43`](pipeline/fetch.py#L37-L43) (contrast [`pipeline/fetch.py:69-73`](pipeline/fetch.py#L69-L73))
- **Concrete input/state -> wrong result**: Unlike `fetch_trainline_stations` (which writes `.tmp` and calls `replace`), `fetch_all` writes `resp.content` directly to `raw_dir / f"{name}.zip"` without verifying zip/gzip validity. If an upstream server returns HTTP 200 with an HTML maintenance page, empty body, or truncated stream, `fetch_all` overwrites the previously valid archive, marks `"ok": true` in `fetch_meta.json`, and causes `ose build` (`cli.py:64` / `build.py:244-248`) to crash with `BadZipFile`/`BadGzipFile`/`ParseError` — breaking even `run-trains-pipeline.sh build` (skip-download recovery) until upstream recovers.
- **Smallest fix**: Write to `raw_dir / f"{name}.zip.tmp"`, validate (`zipfile.ZipFile` for `gtfs`, `gzip.open` + XML header/parse for `netex`), and atomically `tmp.replace(...)`; on validation failure, unlink `.tmp`, preserve the existing `.zip`, and set `results[name] = False`.
- **Confidence**: High

## 7. `calendar_absent_from_week` loads cancelled (`exception_type=2`), all-zero, and expired services into `extra_trips`
- **Location**: [`pipeline/gtfs.py:206-215`](pipeline/gtfs.py#L206-L215), [`pipeline/gtfs.py:240-252`](pipeline/gtfs.py#L240-L252)
- **Concrete input/state -> wrong result**: `_parse_calendar` adds every `service_id` from `calendar_dates.txt` to `cal.exception_ids` regardless of whether `exception_type` is `"1"` (added) or `"2"` (removed), and `calendar_absent_from_week` unions `cal.exception_ids` with every `calendar.txt` row regardless of weekday flags (`0,0,0,0,0,0,0`) or date range (`end_date < sample_dates[0]`). A service whose only entry is `CANCELLED,20260714,2` (never active on any day) is returned by `calendar_absent_from_week` as `{'CANCELLED'}`, causing `build.py` to load its cancelled/expired trips into `extra_trips` and expose them on the map.
- **Smallest fix**: Only add to `exception_ids` when `exception_type == "1"` (and date is not in the past relative to the sampled week), and only include `calendar_rows` with `"1" in flags`, `start <= end`, and `end >= min_sample_ymd`.
- **Confidence**: High

## 8. `cities.toml` Lisboa and Porto city unions and intra-city transfers silently fail to match CP's ASCII-only station names
- **Location**: [`cities.toml:49-50`](cities.toml#L49-L50), [`cities.toml:118`](cities.toml#L118), [`cities.toml:121`](cities.toml#L121), [`pipeline/cities.py:57-66`](pipeline/cities.py#L57-L66), [`pipeline/cities.py:138-156`](pipeline/cities.py#L138-L156) (cf. [`feeds.toml:128`](feeds.toml#L128), [`station_aliases.toml:34`](station_aliases.toml#L34), [`pipeline/station_names.toml:19-21`](pipeline/station_names.toml#L19-L21))
- **Concrete input/state -> wrong result**: CP is already active in `feeds.toml` and publishes ASCII-only stop names (`"Lisboa Santa Apolonia"`, `"Porto Campanha"`, `"Porto Sao Bento"`), with only `"Valença"` renamed in `pipeline/station_names.toml`. Because `pipeline/cities.py` matches by exact string equality (`by_name.get(member)`), `"Lisboa Santa Apolónia"`, `"Porto Campanhã"`, and `"Porto São Bento"` never match; Lisboa resolves to `<2` stations and Porto to `0`, silently dropping both city unions and both `train-shuttle` transfer edges on every build.
- **Smallest fix**: Add display-name overrides for those three CP stations in [`pipeline/station_names.toml`](pipeline/station_names.toml) (preserving `cities.toml` verbatim for [`tests/test_cities.py:131`](tests/test_cities.py#L131)), or fall back to `_norm()` matching in `pipeline/cities.py`.
- **Confidence**: High

## 9. `pipeline/netex.py` overwrites multiple `DayTypeAssignment`s for the same `DayTypeRef` and ignores `isAvailable=false`
- **Location**: [`pipeline/netex.py:122-125`](pipeline/netex.py#L122-L125)
- **Concrete input/state -> wrong result**: `daytype_period` is built as a single-valued dict `{DayTypeRef: OperatingPeriodRef}`. When a NeTEx `DayType` has multiple `DayTypeAssignment` elements (e.g., two operating periods across a timetable change, or an operating period followed by a `<Date>` holiday exception lacking `OperatingPeriodRef`, or `<isAvailable>false</isAvailable>`), later entries silently overwrite earlier ones — either dropping all journeys from the earlier period, replacing the `OperatingPeriodRef` with `""` (dropping the journey on all dates), or activating a cancelled assignment.
- **Smallest fix**: Collect a `list` of assignments per `DayTypeRef` (recording `OperatingPeriodRef`, optional `Date`, and `isAvailable != "false"`) and evaluate `_runs` across all assignments for that day type.
- **Confidence**: High

## 10. One malformed coordinate row in Trainline's `stations.csv` wipes out all ~70k booking matches
- **Location**: [`pipeline/trainline.py:47-60`](pipeline/trainline.py#L47-L60)
- **Concrete input/state -> wrong result**: The `try ... except ValueError` block wraps the entire CSV loop instead of the per-row parse. If a single suggestable row in the upstream community-maintained `trainline-eu/stations` CSV has a non-float `latitude`/`longitude` (e.g., `"N/A"` or a truncated trailing row), `load_candidates` returns `[]` and `compute_all` writes `{}` to `trainline_ids.json`, breaking prefilled `/api/book` deep links for all 2,114+ stations across Europe.
- **Smallest fix**: Catch `ValueError` inside the `for row in ...` loop (skipping and logging only the bad row) while keeping header `KeyError` and file-level decode/CSV errors outside.
- **Confidence**: High

## 11. `coverage.json` marks countries as covered from `feeds.toml` even when their feed failed to fetch or loaded no sampled days
- **Location**: [`pipeline/compute.py:438-443`](pipeline/compute.py#L438-L443), [`pipeline/coverage.py:88-90`](pipeline/coverage.py#L88-L90)
- **Concrete input/state -> wrong result**: `covered_from_feeds(feeds_path)` takes every `country` declared in `feeds.toml` without checking whether that feed actually loaded into `trips.json`. If `renfe.zip`, `trenitalia.zip`, `cp.zip`, or `pkp.zip` failed to download (`build.py` skips missing zips), that country has no domestic timetable on the map, yet `coverage.json` still un-greys the entire country as fully covered.
- **Smallest fix**: Intersect `load_feeds(feeds_path)` with the feed names present with `sampled=True` in `trips.json`'s `feed_validity_by_date` (falling back to all `feeds.toml` feeds only when `feed_validity_by_date` is absent).
- **Confidence**: High

## 12. Any blank line in any GTFS CSV crashes `ose build` with `IndexError`
- **Location**: [`pipeline/gtfs.py:132-135`](pipeline/gtfs.py#L132-L135), [`pipeline/gtfs.py:187-191`](pipeline/gtfs.py#L187-L191)
- **Concrete input/state -> wrong result**: `_row_reader` uses raw `csv.reader`, which yields `[]` for any blank line (`\n\n`) in `calendar.txt`, `calendar_dates.txt`, `routes.txt`, `trips.txt`, `stop_times.txt`, or `stops.txt`. Every caller invokes `_require(row, col, ...)` (`row[col[name]]`), immediately raising `IndexError: list index out of range` and aborting `ose build`.
- **Smallest fix**: Skip empty rows in `_rows_from_open_reader`: `yield from (row for row in reader if row)`.
- **Confidence**: High

## 13. `netex.feed_validity_window` crashes `ose build` when `UicOperatingPeriod` omits optional `ToDate`, and `(0,0)` NeTEx stops abort `validate()`
- **Location**: [`pipeline/netex.py:67-74`](pipeline/netex.py#L67-L74), [`pipeline/netex.py:130-150`](pipeline/netex.py#L130-L150), [`pipeline/sampling.py:21`](pipeline/sampling.py#L21)
- **Concrete input/state -> wrong result**: In NeTEx, `ToDate` on `UicOperatingPeriod` is optional (derivable from `FromDate` + `len(ValidDayBits) - 1`; `_parse_feed_once` at line 118 doesn't even read `ToDate`). If any period omits `<ToDate>`, `_text(period, "ToDate")[:10]` appends `""`, `feed_validity_window` returns `("", "20260713")`, and `sampling.service_week_dates` crashes with `ValueError: Invalid isoformat string: '--'`. Additionally, unlike [`pipeline/gtfs.py:553`](pipeline/gtfs.py#L553), `netex.py` keeps `(0.0, 0.0)` coordinates instead of converting them to `None` stubs, causing `validate()` (`build.py:121`) to abort the whole build.
- **Smallest fix**: In `netex.feed_validity_window`, derive end date from `FromDate + timedelta(days=max(len(bits) - 1, 0))` when `ToDate` is empty and ignore empty bounds; in `_parse_feed_once`, treat `(0.0, 0.0)` coordinates as `(None, None)`.
- **Confidence**: High

## 14. Public API input handling: `/api/reach/{station_id}` 500s on long IDs, `/api/book` allows unbounded log flooding and `from == to`, and `Accept-Encoding: gzip;q=0` still serves gzip
- **Location**: [`server/app.py:67`](server/app.py#L67), [`server/app.py:483-488`](server/app.py#L483-L488), [`server/app.py:503-517`](server/app.py#L503-L517), [`server/booking.py:22-27`](server/booking.py#L22-L27)
- **Concrete input/state -> wrong result**:
  - `GET /api/reach/` + `"a" * 300` raises `OSError: [Errno 36] File name too long` inside `path.exists()` -> unhandled `500 Internal Server Error`.
  - `GET /api/book?from=<100KB>&to=<100KB>&date=<100KB>` has no `max_length` and prints all three parameters verbatim to stdout (`docker logs`), allowing trivial log-volume flooding; `GET /api/book?from=X&to=X&date=2026-09-29` sets `matched=True` and redirects to Trainline with identical origin and destination.
  - `Accept-Encoding: gzip;q=0` matches `"gzip" in ...` at line 67 and returns `Content-Encoding: gzip` despite the client explicitly forbidding gzip; `Accept-Encoding: GZIP` misses the case-sensitive check.
- **Smallest fix**: Validate `station_id` length/characters (returning 404 when invalid), add `max_length=128` to `/api/book` (`from`, `to`, `date`) and `/api/stations/search` (`q`), require `origin != destination` in `booking_target`, and parse `Accept-Encoding` case-insensitively while rejecting `q=0`.
- **Confidence**: High

## 15. Tests that cannot fail on code regressions, silently skip on stale IDs, or leak live local data
- **Location**: [`tests/test_gtfs.py:177-182`](tests/test_gtfs.py#L177-L182), [`tests/test_international.py:70-99`](tests/test_international.py#L70-L99), [`pipeline/compute.py:345-353`](pipeline/compute.py#L345-L353), [`pipeline/compute.py:424`](pipeline/compute.py#L424), [`tests/test_server.py:31`](tests/test_server.py#L31)
- **Concrete input/state -> wrong result**:
  - `test_trenitalia_napoli_afragola_upstream_coordinate_is_corrected` ([`tests/test_gtfs.py:177-182`](tests/test_gtfs.py#L177-L182)) only asserts a constant dict equals its literal value without ever calling `load_netex()`; deleting the `COORDINATE_FIXES.get(stop_id)` lookup in [`pipeline/netex.py:144`](pipeline/netex.py#L144) still passes.
  - Beyond backlog AD's known hardcoded IDs, `test_berlin_praha_direct_reach` and `test_wien_budapest_direct_reach` ([`tests/test_international.py:79-99`](tests/test_international.py#L79-L99)) wrap themselves in `@pytest.mark.skipif(not (OUT / f"reach_{BERLIN}.json").exists())` using rotated 2026-07 `x:db_fern:*` IDs, so even with live `data/out` present they silently skip instead of failing; `test_exonym_targets_exist` (`:70-76`) also reads live `data/graph/stations.json` with a stale `live_only = {"firenze", "lisboa"}` override.
  - `compute_all()` hardcodes `Path("data/raw/fetch_meta.json")` (line 424) and defaults `trainline_csv`, `cities_path`, and `capitals_path` to live repo paths; [`tests/test_server.py:31`](tests/test_server.py#L31) and most tests in [`tests/test_compute.py`](tests/test_compute.py) omit those overrides, silently reading live local `data/raw/trainline_stations.csv` (matching fixture coords `(50.0, 8.0)` near Mainz) and live `data/raw/fetch_meta.json` whenever present on disk.
- **Smallest fix**: Test `COORDINATE_FIXES` through `load_netex()` with a synthetic NeTEx XML stop; resolve Berlin/Wien/Praha/Budapest by station name in `test_international.py` (or replace with synthetic fixtures) instead of `skipif` on dead IDs; parameterize `fetch_meta_path` on `compute_all()` and pass `tmp_path` paths in unit tests.
- **Confidence**: High
