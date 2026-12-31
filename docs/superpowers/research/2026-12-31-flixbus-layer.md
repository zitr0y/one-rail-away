# FlixBus Optional Layer — Measurements, Decision & Web Contract

**Date:** 2026-12-31 | **Legend:** `[M]` measured on `build2/data/graph` + `flix.zip`, `[E]` extrapolated to 2-core VPS

## 1. Feed & network measurements (`flix.zip`)

- **Source:** `flix.zip` already fetched by `feeds.toml`; `route_type=3` and `^FlixBus\b` selects **1,297 routes** (vs 3 FlixTrain routes, `route_type=2`), loaded in **2.9 s `[M]`**.
- **Stops & trips `[M]`:** **1,931** week-active stops (**2,207** incl. absent-from-week → **2,201** canonical bus nodes: **325** joined onto train stations within 300 m + matching city name, **1,876** standalone `bus:<stop_id>`). **3,558 trips/day** mean (**24,909/week**, 2,915–4,001/day, 6.9 stops/trip) + **725** rare direct extra trips. **162** bus↔train walks (`≤1000 m`), **57** bus↔bus footpaths (`≤300 m`).

## 2. Benchmark (20 quantile-stratified origins, 7 days, niced)

VPS hard limits: peak RAM **< 2.2 GB**, weekly refresh **< 90 min** (~65 min today), one data set **< 6 GB** (3.2 GB today). Workstation baseline extrapolated to 14.0 min on 2 cores vs ~45–55 min VPS compute (~3–4× VPS CPU factor).

| Design | Origins | 20-orig time `[M]` | 2-core ws / VPS `[E]` | Avg dests | Peak RSS (1w / 2w) | Added disk (JSON+gz) `[E]` | Total data set | Fits? |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Baseline (trains ≤3) | 2,464 | 13.66 s | 14.0 m / ~65 m total | 550 | ~0.6 / ~1.4 GB | — (3.2 GB today) | 3.2 GB | Baseline |
| **A. Bus-only (≤2 buses)** | 2,201 | **2.55 s** | **+2.3 m / +7–10 m** | **296** | **448 MB / ~0.9 GB** | **+0.85–0.98 GB** | **~4.1–4.2 GB** | **Yes** |
| B. Mixed train+bus (≤3) | 4,343 | 42.92 s | +77.7 m / +220+ m | 956 | 1.17 / ~2.3 GB | +7.72 GB | ~10.9 GB | **No** |
| C. Direct buses (≤1 bus) | 2,201 | 0.17 s | +0.2 m / +1 m | 34 | ~400 MB / ~0.8 GB | +0.09 GB | ~3.3 GB | Yes |

## 3. Decision: Design A (buses only, up to 2 buses)

- **B rejected:** blows past every limit — +7.7 GB disk (10.9 GB > 6 GB), +78–220 min time, and ~2.3 GB 2-worker RAM.
- **A chosen over C:** reaches **8.8× more destinations** per origin (296 vs 34) while keeping weekly refresh ~72–75 min (< 90 min), one data set ~4.1–4.2 GB (< 6 GB), and peak RAM unchanged (~1.4 GB, because bus compute runs sequentially after train compute with train trips unloaded).
- **Isolation:** `pipeline/flixbus.py` runs after all train files are written; any missing or corrupt `flix.zip` is logged and skipped without altering train output or failing the build.

## 4. File format & API for the web worker

All new endpoints use `_artifact_response` (pre-gzipped `.json.gz`, `ETag`/`304`, `Cache-Control: public, max-age=21600`, `404` when absent). Existing endpoints and train files are unchanged.

- **`GET /api/bus/stations`** (`data/out/bus_stations.json` + `.gz`, ~200 KB JSON / ~50 KB gz):
  ```json
  {
    "sample_date": "2027-01-05",
    "sample_dates": ["2027-01-04", "..."],
    "stations": [{"id": "bus:<uuid>", "name": "...", "lat": 50.1, "lon": 8.6, "country": "DE", "has_reach": true, "n_dest": 240, "n_routes": 18, "is_capital": false}],
    "shared_ids": ["x:db_fern:..."],
    "walks": [{"bus_id": "bus:<uuid>", "train_id": "x:db_fern:...", "minutes": 4}]
  }
  ```
  - `stations`: standalone bus-only stations (never duplicates train stations in `/api/stations`).
  - `shared_ids`: existing train station IDs that joined a co-located bus stop (`≤300 m` + city match) and therefore also have `/api/bus/reach/{id}`.
  - `walks`: simple walking links (`≤1000 m`, `max(3, round(dist_m / 80))` min) from standalone bus stops to their nearest train station (e.g. Hamburg ZOB ↔ Hamburg Hbf, 4 min).
- **`GET /api/bus/reach/{station_id}`** (`data/out/bus_reach_{station_id}.json` + `.gz`):
  - Exact `ReachFile` schema (`origin`, `computed_at`, `sample_date`, `destinations[]`), with up to 2 vehicle legs (`trains` ∈ {1, 2}) and `histogram_by_trains` tiers `"1"`/`"2"`.
  - Every bus vehicle leg carries **`"mode": "bus"`** (`Train` legs omit `mode`); bus-to-bus walking transfers (`≤300 m`) use the existing `{"type": "transfer", "mode": "walk", "minutes": ..., "from_id": ..., "to_id": ...}` leg shape.
- **Web usage when toggle is ON:** lazy-fetch `/api/bus/stations` (ignore 404 to hide/disable toggle); add `stations` to map/search; for a selected origin `id`, fetch `/api/bus/reach/{id}` if `id` is in `shared_ids` or `bus:*` (or via its `walks` entry for nearby train stations, adding `walk.minutes`), and render bus legs with the bus style/mascot when `leg.mode === "bus"`.
