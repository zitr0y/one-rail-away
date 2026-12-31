# Feasibility: Small German Stations via Regional Trains (AR)

**Date:** 2026-12-31 | **Legend:** `[M]` measured, `[E]` estimated from `[M]`

**Verdict:** Yes — **not** via full RAPTOR routing (breaks CPU, RAM, and disk by 10–50×), but via **one-hop regional feeders** to existing long-distance hubs, loaded only when the user enables "Small stations".

## 1. Feed measurements (`gtfs.de` `rv_free`)

- **URL & licence:** `https://download.gtfs.de/germany/rv_free/latest.zip`, source DELFI e.V. NeTEx via GTFS.DE, **CC BY 4.0** (same provider/licence as `db_fern`; commercial use OK with attribution `"DELFI e.V. via GTFS.DE, CC BY 4.0 (modified)"`, per `2026-09-23-feed-licences-commercial-use.md`).
- **Size & window `[M]`:** **9.38 MB** zip (46.4 MB unzipped), feed `latest-free-20261226`, rolling 30-day window (`2026-12-26..2027-01-25`), 203 agencies, 898 routes (all `route_type=2`).
- **Trips `[M]`:** **43,304** on one weekday (Tue `2027-01-12`; 612,286 stop_times, 14.1 stops/trip) vs **7,634** across all 11 current European long-distance feeds (**5.7×** Europe, **43×** `db_fern`'s 1,008). Full week (`2027-01-11..17`): **284,583** trips (+21,260 absent-from-week) vs baseline **52,396** (+76,860). Split on Tue: **S-Bahn 16,220 (37.5%)**, **RB 16,025 (37.0%)**, **RE/IRE/MEX/FEX 7,742 (17.9%)**, other 3,317 (7.7%).
- **Stations vs `data/graph/stations.json` (2,608 total, 329 DE) `[M]`:** 24,175 raw `stops.txt` rows (7,625 parents, 16,550 platforms) → **7,488** resolved active stops on Tue (**7,480** after internal `<500 m + _norm` dedup). **347** merge onto baseline stations; **7,133** are new under `merge.py` (**6,448 DE** + **685** cross-border: 399 CZ, 121 AT, 82 CH, …). **56** of the 7,133 sit <500 m from a baseline station under another name (e.g. `Frankfurt Hbf (tief)`, `Bad Kleinen Gl. 1..4`), leaving **7,077** >500 m away (**6,401 DE**).

## 2. RAPTOR benchmark & full-network extrapolation

Timed 1 weekday (`2026-09-29` baseline + `2027-01-12` `rv_free` merged via `<500 m + _norm`) on a quantile-stratified sample of **20 existing origins** (6 DE, 14 non-DE; weighted mean deps 34.1 DE / 29.9 non-DE vs pop 30.9 / 32.0) plus **8 new regional origins**, running both `compute_reachability` and `compute_departure_evidence` in 1 niced process (peak RSS **1,330 MB `[M]`**; MemAvailable stayed >4.8 GB).

| Origin group (1-day weighted mean `[M]`) | Baseline time / JSON / gz | + Full `rv_free` time / JSON / gz | + RE-only time / JSON |
|---|---|---|---|
| Existing DE (6 origins, pop 297) | 0.35 s / 1.17 MB / 57 KB | **8.83 s** (25×) / 6.77 MB / 598 KB | 1.74 s (4.9×) / 3.08 MB |
| Existing non-DE (14 origins, pop 2,172) | 0.18 s / 0.54 MB / 26 KB | **0.92 s** (5.3×) / 1.99 MB / 140 KB | ~0.23 s / ~0.9 MB `[E]` |
| New regional (8 origins, pop 7,129) | — | **2.54 s** / 4.11 MB / 314 KB | ~1.0 s `[E]` (2,228 new) |

**Measured 7-day / 1-day file-size ratio `[M]`:** **1.61×** JSON, **1.56×** gz (checked on 3 baseline origins).
**Server limits:** 2 cores, 7.8 GB RAM (**4 GB** for pipeline), **~20 min** compute today, A/B dual slots (`out-a`/`out-b`), ~5 GB disk budget (backlog AR).

| Option | Origins | 7-day compute (2 cores) `[E]` | Peak pipeline RAM (2 workers) `[E]` | 1-slot disk (JSON+gz) `[E]` | 2 A/B slots `[E]` | Fits server? |
|---|---|---|---|---|---|---|
| **Baseline today** | 2,469 `[M]` | ~20 min `[M]` (raw 28m) | <2 GB | 2.6 GB (0.12 GB gz) | 5.2 GB | Baseline |
| **A. Full routing (`rv_free`)** | 9,598 `[M]` | **~15.6 h** (47×; raw 22h) | **~6–7 GB (OOM)** | **63.1 GB** (4.4 GB gz) | **126 GB** | **No** |
| **B. Full routing (RE-only)** | ~4,700 `[E]` | **~2.5–3.5 h** (~8–10×) | **~2.5–3.5 GB** | **~15–20 GB** (~1.2 GB gz) | **~30–40 GB** | **No** |
| **C. Destinations only (`rv_free`)** | 2,469 `[M]` | **~3.2 h** (9.5×; raw 4.5h) | **~6–7 GB (OOM)** | **11.2 GB** (0.77 GB gz) | **22.4 GB** | **No** |
| **D. 1-hop feeder table** | 2,469 + 5,182 | **~20 min + ~15 s** | **Baseline (+~150 MB)** | **Baseline + 1.6 MB** (0.2 MB gz) | **Baseline + 3 MB** | **Yes** |

**Why full/dest-only RAPTOR explodes (two concrete pipeline bottlenecks):**
1. **Departure evidence O(departures × trips):** `compute_departure_evidence` runs a 3-round scan per departing trip. At Duisburg Hbf `[M]`, departures jump from 148 → 652 and 1-day time jumps **1.03 s → 33.1 s** (**27.1 s** in evidence alone).
2. **Per-worker Pydantic RAM:** Loading 1 day of `rv_free` takes **480 MB RSS `[M]`**. Holding 7 days (284k trips ≈ 4.0M `StopTime` objects, `trips.json` ~450–500 MB `[E]`) inside each of 2 `ProcessPoolExecutor` workers requires **~6–7 GB `[E]`**, OOM-killing inside the 4 GB cap.
3. **Browser & disk bloat:** Full-`rv_free` DE hub reach files swell to **~12 MB JSON / ~1.1 MB gz `[E]`** per click; keeping plain `.json` + `.gz` across 2 A/B slots multiplies disk 2× (`scripts/run-trains-pipeline.sh`). Even serving `.json.gz` only, full `rv_free` still needs **~8.7 GB `[E]`** across A/B slots (above the 5 GB budget).
4. **Cross-country consistency & map clutter (AR, AI):** DK (`RE`) and PT (`R`/`IR`) already expose regional stops and already cause clutter; adding 4,100–6,400 DE regional stops makes density-aware zoom hiding (**AI**) mandatory whenever "Small stations" is enabled.

## 3. Option comparison

- **A. Full routing (`rv_free`):** True door-to-door timetable transfers and small→small journeys, but fails CPU (47×), RAM (OOM), disk (126 GB), and client payload size.
- **B. RE-only full routing (`RE`/`IRE`/`MEX`/`FEX`):** Cuts stop_times by 85% `[M]` (94.7k vs 612k), but still needs ~2.5–3.5 h compute and ~30–40 GB A/B disk, while omitting ~4,900 RB-served towns (the very "small stations" users ask for).
- **C. Regional stations as destinations only:** Keeps reach file count at 2,469, but still puts all 43k daily regional trips in RAPTOR (same OOM, ~3.2 h compute, 22 GB A/B disk, 1 MB+ gz browser downloads) — and users in small towns still cannot pick their hometown as origin.
- **D. One feeder hop to gateway long-distance hubs `[M]`:** Keep LD RAPTOR untouched. Scanning all 43,304 `rv_free` Tue trips once took **1.01 s `[M]`** and found:
  - **5,182 / 6,448 (80.4%)** of new DE stations reach an existing LD station in **1 direct regional train** (**4,142 / 64.2%** excluding S-Bahn); overall across all 7,133 new stops: **5,510 (77.2%)** in 1 hop, **6,776 (95.0%)** in ≤2 hops.
  - Fastest 1-hop feeder duration `[M]`: **median 18 min**, **p90 59 min** (max 217 min).
  - Compact top-3 gateway table (`{hub, min_dur, trips_per_day, train}`) for all 5,510 stops: **845 KB JSON / 96 KB gz `[M]`** (both outbound + inbound ≈ **1.6 MB JSON / ~190 KB gz `[E]`**).
  - **Trade-offs:** Composed duration (`feeder_min + ~15 min transfer buffer + hub_journey`) is approximate (no exact timetable wait for hourly RB lines), uses 1 of the 3 train slots (or displays as `1 regional + N long-distance`), and does not directly route short small→small trips without going via a hub.

## 4. Recommendation & concrete build steps

**Recommend Option D (one-hop feeder layer, non-S-Bahn or DE-filtered `rv_free`) behind the off-by-default "Small stations" toggle.** It delivers ~4,100–5,200 small German towns (13–16× DE's 329 LD stations) as **both origins and destinations** at virtually zero compute (+15 s), RAM (+150 MB streamed), and disk (+3 MB A/B) cost, while avoiding map clutter (backlog **AI**).

1. **Fetch & config (`feeds.toml` / `pipeline/fetch.py`):** Download `rv_free/latest.zip` (~9.4 MB) alongside existing feeds as a `feeder_only = true` source (excluded from `build.py`'s main `trips.json` so LD RAPTOR RAM/CPU stay untouched); credit `"DELFI e.V. via GTFS.DE, CC BY 4.0 (modified)"`.
2. **Feeder extractor (`pipeline/feeders.py`):** Stream `rv_free.zip` one day at a time (no 7-day Pydantic retention), resolve parent stations, filter to `country == "DE"` (drops 685 foreign stops), deduplicate `<500 m` platform siblings (`Gl. 1..4`, `(tief)`), and optionally exclude urban S-Bahn (`^S\s*\d`) to avoid metro clutter. For each new station, record its top 3 fastest/most-frequent direct LD gateway hubs (outbound + inbound: `hub_id`, `min_dur`, `departures_per_day`, `train`, `via_coords` optional) into `data/out/regional_feeders.json` (+ `.gz`) and `data/out/regional_stations.json` (+ `.gz`).
3. **Server (`server/app.py`):** Serve `/api/regional/stations` and `/api/regional/feeders` via `_artifact_response` (pre-gzipped); keep `/api/stations` and default `/api/stations/search` LD-only unless `?include_regional=1` is passed when the user enables the toggle.
4. **Web composition (`web/src/lib/regional.ts`, `Map.tsx`, planner):** Lazy-fetch the ~200 KB gz regional files only when "Small stations" is turned on.
   - **Small origin → Europe:** fetch the 1–3 gateway hubs' existing `/api/reach/{hub_id}` files, prepend the feeder leg + fixed transfer buffer (15 min), pick the fastest gateway per destination, and tag the leg as an estimated regional connection.
   - **Europe → small destination:** append inbound feeder legs from the active reach map's hubs to the small station; hide small dots at low zoom via density-aware declutter (**AI**) and suppress roundabout small→small hub loops (**AS**).
5. **Optional follow-up:** If users miss outer branch-line towns (the remaining ~19.6% DE stops), extend `feeders.py` to 2-hop chains (raises coverage to ~95%) or add exact departure-time matching at the gateway hub using compact departure-minute lists per feeder.
