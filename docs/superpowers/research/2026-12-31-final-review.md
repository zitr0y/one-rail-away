# Review of the overnight changes (2026-12-31)


Ten verified defects ranked by user impact, followed by a brief note on audited areas that checked out clean.

---

### 1. Shared links and Back/Forward resolve train/FlixBus namesakes to the wrong station
- **Location:** web/src/lib/urlState.ts:53-57, web/src/App.tsx:261, web/src/App.tsx:274
- **Concrete input/state -> wrong result:** Any standalone FlixBus stop (`bus:<id>`, >300 m from the train station) that shares its bare city name with a train station (e.g. `"Ljubljana"` or `"Strasbourg"`):
  1. Visitor has `ose-flixbus=1` saved in `localStorage` and opens a plain **train** link `/?from=Ljubljana&to=Wien+Hbf&trains=1` (no `bus=1`). If the train station has fewer reachable destinations (`n_dest: 50`) than the FlixBus stop (`n_dest: 400`), `findStation()` sorts solely by `has_reach` then `n_dest` and picks `bus:ljubljana` (`only_bus: true`), dropping all train routes and rewriting the URL with `&bus=1`.
  2. Conversely, sharing a **FlixBus** link `/?from=Strasbourg&trains=1&bus=1` from the standalone bus stop (`n_dest: 120`) resolves to the train station `"Strasbourg"` (`n_dest: 900`), opening the train station instead of the bus stop.
- **Smallest fix:** Pass `trip.bus` into `findOrigin`/`findStation`; when `trip.bus` is `false`, filter out `s.only_bus` stations (a non-bus URL never refers to a bus-only stop); when `trip.bus` is `true`, prefer `s.only_bus` before `n_dest` when resolving the bus-side endpoint.
- **Confidence:** High

---

### 2. Picking a multi-train destination from "To" search while FlixBus is on shows a slower bus instead of bumping the stop filter
- **Location:** web/src/App.tsx:318-332, web/src/lib/geojson.ts:14-33, web/src/lib/planner.ts:134-141
- **Concrete input/state -> wrong result:** FlixBus switch ON, Stops = `Nonstop` (`maxTrains = 1`), Time limit = `6 h` (`maxMinutes = 360`). Destination `D` has a 2-train trip in 4 h (`240 min`) and a direct FlixBus in 5 h (`300 min`).
  - `destOptions()` calls `journeysWithin(d, 360)`, which returns the 2-train trip (`d.journeys` is non-empty, so `d.bus` is ignored) and lists `D` under **"One stop (1 change)"** without `"by bus"`.
  - Clicking `D` calls `selectDest()`, which checks `if (d && !bestTrip(d, maxTrains, eff))`. Because no 1-train trip fits, `bestTrip(d, 1, 360)` falls back to `d.bus` (truthy!), so `!bestTrip(...)` is `false`. `maxTrains` stays `1`, and the app displays the slower 5 h FlixBus with no Train/Bus toggle (`byTrain` is null at `maxTrains = 1`).
- **Smallest fix:** In `selectDest()`, check train availability against `d.journeys` first: if `d.journeys` has trips within `eff` (matching `journeysWithin`'s train-first rule) and none has `trains <= maxTrains`, bump `maxTrains` to their minimum train count instead of letting `d.bus` suppress the bump.
- **Confidence:** High

---

### 3. Narrowing stops or travel time on a FlixBus trip silently strips `&bus=1` from the URL
- **Location:** web/src/App.tsx:381-389
- **Concrete input/state -> wrong result:** Origin = `Berlin Hbf` (train station), Destination = `Prague Florenc` (`only_bus: true`, 1 bus = 4 h 30 min), URL = `?from=Berlin+Hbf&to=Prague+Florenc&trains=1&bus=1`. User lowers the time slider to `4 h` (`maxMinutes = 240`), or switches to `Nonstop` on a 2-bus trip.
  - `trip = bestTrip(dest, maxTrains, filterMinutes, byBus)` becomes `null`, so `isBusTrip = Boolean(origin?.only_bus || trip?.d.mode === "bus")` flips to `false`.
  - The URL effect runs `replaceState`, rewriting the URL to `?from=Berlin+Hbf&to=Prague+Florenc&trains=1&hours=4` (dropping `&bus=1`). Sharing or reloading that URL without `ose-flixbus` in `localStorage` (or turning FlixBus off and pressing Back) fails to load the bus layer and reports *"No train trip found"*.
- **Smallest fix:** Compute `isBusTrip` as `Boolean(origin?.only_bus || destination?.only_bus || byBus || trip?.d.mode === "bus" || (dest && dest.journeys.length === 0))`.
- **Confidence:** High

---

### 4. Slow `feeders` or `bus_stations` load can clobber an in-flight user origin selection on `/`
- **Location:** web/src/App.tsx:165-171, web/src/App.tsx:292-303
- **Concrete input/state -> wrong result:** Visitor has `ose-small-stations=1` or `ose-flixbus=1` remembered in `localStorage` and opens `/`. `/api/stations` resolves quickly while `/api/feeders` (or `/api/bus/stations`) is still in flight (`dataReady === false`, `restored.current === false`).
  1. User picks `Berlin Hbf`; `loadReach` resolves, sets `restoring = false`, and the URL effect pushes `?from=Berlin+Hbf&trains=1`.
  2. User then picks `München Hbf` (request now in flight; URL still `?from=Berlin+Hbf&trains=1`).
  3. `/api/feeders` finishes, flipping `dataReady` to `true`. Because `restored.current` is still `false` and `readTrip(window.location.search, ...).from` is now `"Berlin Hbf"` (written in step 1), `restoreFromUrl()` fires, calls `loadReach("Berlin Hbf", ...)`, cancels the in-flight `München Hbf` load via `reachGuard`, and snaps the user back to `Berlin Hbf`.
- **Smallest fix:** Set `restored.current = true` inside user-initiated selection actions (`selectOrigin`, `selectCityOrigin`) so late-arriving secondary layers never trigger the initial URL restore after the user has already picked an origin.
- **Confidence:** High

---

### 5. `_name_variants` splits unconditionally on `/`, falsely merging distinct nearby stations sharing a city prefix
- **Location:** pipeline/merge.py:158-166, pipeline/merge.py:175-182, pipeline/feeders.py:61
- **Concrete input/state -> wrong result:** `for part in dict.fromkeys(name, *name.split("/"))` turns any `"<City>/<Qualifier> <Rest>"` name into a standalone `"<city>"` variant.
  - `"Frankfurt/M Flughafen Fernbf"` -> variants include `"frankfurt"`.
  - `"Frankfurt/DE Flughafen Regiobf"` (real ÖBB spelling in `station_aliases.toml:220`) -> variants include `"frankfurt"`.
  - `_similar("Frankfurt/M Flughafen Fernbf", "Frankfurt/DE Flughafen Regiobf")` returns `True` (and so do `"Frankfurt Hbf"` vs `"Frankfurt/DE Flughafen Regiobf"`, `"Basel/SBB"` vs `"Basel/Bad Bf"`, `"Wien Hbf"` vs `"Wien/Meidling"`). Any such pair within 250 m is wrongly merged into one station in both `merge_stations` (cross-feed) and `feeders._Places.find` (same-feed German regional stops).
- **Smallest fix:** Only treat `A/B` as whole-name bilingual alternatives when `/` splits the full name without trailing words (e.g. `"Bolzano/Bozen"`), or expand the slash-joined token in place while keeping surrounding words (`"Frankfurt/DE Flughafen Regiobf"` -> `"frankfurt", "flughafen", "regiobf"`, `"Linz/Donau Hbf"` -> `"linz"`).
- **Confidence:** High

---

### 6. `through._ec_candidates` joins differently numbered `db_fern` EC trains and leaks onto SBB/ÖBB endpoints on pass 2
- **Location:** pipeline/through.py:52-71
- **Concrete input/state -> wrong result:**
  1. Two unrelated `db_fern` trains `EC 170` (terminating at a hub at 14:00) and `EC 396` (departing that hub at 14:04) satisfy `"db_fern" in t.feeds`, prefix in `("EC", "ECE")`, `0 <= gap <= 5`, no station revisit, and uniqueness. `_ec_candidates` does not compare train numbers when both carry digits, so `join_through_services` merges them into a single bogus direct train `EC 170`.
  2. If pass 1 joins an `sbb` `EC 88` (`Zürich HB -> St. Margrethen`) with a `db_fern` `EC 88` (`St. Margrethen -> Lindau`), the combined trip has `feeds = "sbb", "db_fern"`. In pass 2, `"db_fern" in t.feeds` is `True`, exposing the SBB `Zürich HB` terminus to the `db_fern`-only rule that the module docstring explicitly warns mis-joined trains at Zürich HB.
- **Smallest fix:** Require matching digits whenever both `a.train` and `b.train` contain a number (`na = re.findall(r"\d+", a.train); nb = re.findall(r"\d+", b.train); if na and nb and na != nb: continue`), and restrict `_ec_candidates` to `t.feeds == "db_fern"` (or track per-endpoint feed).
- **Confidence:** High

---

### 7. `compute_buses` freezes GC and leaks the FlixBus timetable globals into `write_feeders`
- **Location:** pipeline/flixbus.py:436-444, pipeline/cli.py:85-86
- **Concrete input/state -> wrong result:** During `ose compute` with `workers > 1` (default on multi-CPU hosts), `compute_buses()` binds `_worker_trips_by_date`, `_worker_extra_trips`, `_worker_footpaths`, and `_worker_display_offsets` as module globals and calls `gc.freeze()` before forking. Unlike `compute.compute_all()` (pipeline/compute.py:426-427), it never calls `gc.unfreeze()` or clears those globals afterward. Immediately after `compute_all()` returns, `cli.py:86` runs `write_feeders()` in the same process (parsing `db_regional`), while the entire FlixBus trip set and all frozen objects remain pinned in RAM on the 2.5 GB-capped server.
- **Smallest fix:** Wrap the `ProcessPoolExecutor` block in `flixbus.py` (and `compute.py:421-427`) in `try ... finally: gc.unfreeze()` and clear the `_worker_*` module globals.
- **Confidence:** High

---

### 8. Client `norm()` omits stroke-letter folding added to the server, breaking To search and German small-station search
- **Location:** web/src/lib/planner.ts:9-12 (seam with server/app.py:147-153)
- **Concrete input/state -> wrong result:** `server/app.py` was updated to fold `ł -> l`, `ø -> o`, `đ -> d`, `æ -> ae`, `œ -> oe`, `ß -> ss` so ASCII queries find `"København H"`, `"Wrocław Główny"`, `"Łódź"`, `"Białystok"`, etc. Client-side `norm()` still only strips NFD combining marks.
  - Typing `"kobenhavn"`, `"wroclaw"`, `"lodz"`, or `"bialystok"` works in **From** (server `/api/stations/search`), but typing the exact same string in **To** returns *"No station found"*.
  - With Small stations enabled, typing `"weissenfels"` or `"grosskorbetha"` in **From** or **To** fails to match German regional stations spelled with `ß` (`smallOptions` uses `norm()`).
- **Smallest fix:** Apply the same `ł/ø/đ/æ/œ/ß` replacement in `planner.ts:norm()` before `.normalize("NFD")`.
- **Confidence:** High

---

### 9. `booking_prefix()` applies `TRAINLINE_LINK_PREFIX` when `BOOKING_PARTNER` is Omio or Rail Europe
- **Location:** server/booking.py:59-64
- **Concrete input/state -> wrong result:** Environment has `BOOKING_PARTNER=omio` and a leftover `TRAINLINE_LINK_PREFIX=https://prf.hn/click/camref:ABC/destination:` (`BOOKING_LINK_PREFIX` unset). `/api/config` returns `{"affiliate_links": true, "booking_partner": "Omio"}` (UI shows *"Search on Omio"*), while `/api/book` wraps `https://www.omio.com/` in Trainline's Partnerize redirect (`https://prf.hn/click/camref:ABC/destination:https%3A%2F%2Fwww.omio.com%2F`).
- **Smallest fix:** In `booking_prefix()`, only fall back to `TRAINLINE_LINK_PREFIX` when `booking_partner() == DEFAULT_PARTNER`.
- **Confidence:** High

---

### 10. December timetable changeover mismatch between `ose fetch` and `ose build`
- **Location:** pipeline/fetch.py:22-27, pipeline/fetch.py:63-65, pipeline/cli.py:25
- **Concrete input/state -> wrong result:** Running `ose all` on any day from Tuesday Dec 8 through Saturday Dec 12, 2026 (second Saturday of December is `2026-12-12`):
  - `fetch_all()` substitutes `timetable_year(date.today())` = `2026`, downloading the expiring 2026 ÖBB and SBB feeds (ending `2026-12-12`).
  - `ose build` defaults `--date` to `next_tuesday(date.today())` = `2026-12-15`, anchoring all other feeds to `2026-12-14..2026-12-20`. ÖBB and SBB are flagged `expired_feed` and sampled on `2026-12-06..2026-12-12`, leaving zero overlapping service dates between AT/CH and the rest of Europe for that build. (Scheduled Monday cron runs on Dec 7 and Dec 14 avoid the full-week split, though Dec 7 still drops Sunday Dec 13 from AT/CH.)
- **Smallest fix:** Use `timetable_year(next_tuesday(date.today()))` in `fetch_all()` (or pass the build anchor date through from `cli.py`), relying on `fetch_all()`'s existing failure isolation to keep the old zip if an operator hasn't published the new year yet.
- **Confidence:** Medium

---

## Checked and fine

- **scripts/run-trains-pipeline.sh:** The 80% shrink guard handles missing/empty `$active` safely under `set -euo pipefail`, counts only `reach_*.json`, and respects `ALLOW_SHRINK=1`.
- **server/app.py:** Input lengths/ranges are bounded, `/api/reach` and `/api/bus/reach` allowlist against on-disk ids, `_NormalizeAcceptEncoding` handles `gzip;q=0` / `GZIP`, and `Cache-Control: public, no-cache` + ETag/304 properly forces revalidation across weekly refreshes.
- **server/booking.py:** `is_allowed_redirect()` rejects non-HTTPS schemes, userinfo, ports, backslashes, whitespace/CRLF, and non-allowlisted hosts.
- **pipeline/build.py / pipeline/netex.py:** Missing, unreadable, and expired feeds are isolated cleanly without aborting the build, and NeTEx streaming preserves subtrees via shallow `copy()` before `element.clear()`.
- **web/src/components/Map.tsx:** Heavy geometry (`overview`, `overviewGeometry`, `busOverview`, `journeyGeometry`) and station indexing are memoized off filter ticks so dragging the time slider or toggling stops does not recompute Bézier curves or station lists.
