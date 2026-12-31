# Overnight improvement run (2026-12-31)

**Goal:** fix real bugs, make failures visible, polish the UI and make the project harder to break when data or code changes.
**Branch:** `overnight-2026-12-31`. Aaron allowed deploying to the VPS overnight (nobody uses the site): merge to `main`, push and deploy tested batches.

## Design

- Fix what users hit first: split hub stations, silent failures, links that can't be shared.
- No new dependencies, no restyling of the brand. Product decisions (regional trains, FlixBus, new feeds) stay in the backlog.
- Shared links carry station *names*, not ids, because ids change with every feed refresh (backlog AM).

## Baseline (a8e30ea)

Web: 259 tests pass, build OK. Python: 291 pass, 5 fail (hardcoded ids in `tests/test_international.py`).
Live site: 2567 stations, 137 pairs closer than 400 m, most of them the same station twice.

## Tasks

| # | Task | Files | Status |
|---|------|-------|--------|
| 1 | Merge duplicate hub stations across feeds (AP) | `pipeline/merge.py` | merged |
| 2 | Tests without live ids (AD), CI workflow, stricter publish check (AC) | tests, `.github/`, `scripts/` | merged |
| 3 | Web audit fixes: crashes, silent errors, stale selections, keyboard, mobile sheet | `web/src/App.tsx`, `lib/`, planner, `Map.tsx` | merged |
| 4 | Header train drives across the page on click (W), better favicon, bus mascot SVG | `components/Header.tsx`, assets, `public/` | merged |
| 5 | Regional trains: size and feasibility for small German stations (AR) | research doc only | merged: full routing doesn't fit, one feeder hop does |
| 6 | Map look: small stations hidden by default with a setting, simpler lines between big stations (AI), clearer colours and legend | `Map.tsx`, `lib/dots.ts`, `lib/smoothPaths.ts` | merged |
| 7 | Newcomer pass: intro hint, labels, wording, page description, "timetables as of", data credit (BC) | planner, About, `index.html` | merged |
| 8 | Shareable URLs by station name | `App.tsx`, `lib/urlState.ts` | merged |
| 9 | FlixBus as an optional layer with its own mascot (K, AS) | pipeline, server, web | merged |
| 10 | Booking partners: Omio / Rail Europe instead of Trainline (S) | `server/booking.py`, research doc | merged, waits for Aaron's partner link |
| 11 | Backend audit fixes | `pipeline/`, `server/app.py` | merged |
| 12 | Small German stations through one regional feeder hop, behind the small stations switch (option D of the study) | pipeline, server, web | merged |

Decided by Aaron 2026-12-31: FlixBus goes in; small stations are off by default behind a setting; real-track geometry
stays out (it did not work well), fewer stops per line is the way to calmer lines.
The station circles look cheap, worst when zoomed out with many on screen: task 6 redesigns them.

## Server limits (measured 2026-12-31)

VPS: 2 cores, 3.9 GB RAM (about 2.7 GB free), 62 GB disk (37 GB free), shared with other sites. The weekly pipeline runs in a
container capped at 2.5 GB and takes about 65 minutes; one data set is 3.2 GB and two are kept. Hard limits for every task:

- Pipeline peak memory stays under 2.2 GB, a full refresh under 90 minutes, one data set under 6 GB.
- The API does no heavy work per request. Big computations and test loads run on the workstation, never on the VPS.
- A feature that doesn't fit is built smaller or not shipped.

## Worker rules

- Work only in your own worktree and branch, only in the files your task names. Never push, deploy, merge or contact any server.
- Follow existing style: smallest complete change, plain code, no new dependencies. New logic gets one small test.
- Never put live feed ids in tests or config: feed ids change on every refresh.
- Tests: `uv run pytest -q <files>`; web: `cd web && npm ci && npx vitest run && npm run build`. No screenshots.
- Raw data and graph (read-only, never write there): `/home/aaron/Projects/personal/de-trains-speed-map/data/{raw,graph,out}`.
- Keep checks quick without skipping any: run independent ones (tests, lint, build) side by side in one command, and write
  measuring scripts that finish in about a minute unless a reliable answer needs longer.
- Commit in small steps with conventional messages and no attribution lines. Final report: at most 150 words with what changed, numbers, what stays open.
- Time box: 45 minutes. At the limit commit what works and report.

## Results

- Task 1: local data 2608 -> 2548 stations, cross-feed pairs under 400 m 67 -> 3; all 60 merges read by hand, none wrong.
- Task 3: 15 of 15 audit findings confirmed and fixed; web tests 259 -> 281 (with task 4).
- Fresh feeds, first build: ÖBB and SBB links still pointed at the 2026 timetable (ended mid December), so both were sampled on other
  days than the rest of Europe and had no connections to it. 2027 files checked with our filters: SBB 1480 trains on a Tuesday (2026: 1481),
  ÖBB 496 (2026: 547 on a holiday). The same date gap reordered the feeds in the merge and left about 15 duplicate stations.
  Both go to task 11; no deploy before a clean build.
- Task 6: dots shown at the start view 2040 -> 481, Berlin with one change 1063 -> 304; map settled 1.8 -> 1.7 s.
- White strip under the map in headless screenshots: capture artefact, the canvas itself is drawn to the last row.
- Task 11: all backend findings handled, 369 Python tests; compute worker memory about 1250 -> 605 MB, about a third faster (20 origins, noisy machine).
- Build under the VPS limits (Docker, 2 cores, 2.5 GB, no swap): old code killed at 2455 MB; now 1400 MB and 101 s (Trenitalia file is streamed).
- Compute under the same limits: killed before; now 1104 MB with 2 workers (timetable loaded once, then forked).
- Build with the 2027 timetables: all feeds sample 4-10 January; pairs under 400 m 137 (live) -> 10, one real duplicate left (Neumarkt am Wallersee).
- Task 10: Omio and Rail Europe can be switched on with two settings; both block automated checks, so they open their start page, not a prefilled search.
- First deploy 06:56: web and API live with the old data. Old images are tagged `before-2026-12-31` on the VPS. GitHub push still open (keyring locked).
- Held the first new data set back: DB cuts border EC trains into differently named pieces (no direct München-Zürich train, also before tonight)
  and København H counted as DE. Fixed; the rebuild has 16 direct München-Zürich trains a day.
- Task 12: 3603 small German stations, 142 KB gzipped, 6 s and about 110 MB under the VPS limits.
- 07:13 new data set live (slot `out-b`, previous one in `out-a`): München-Zürich 368 -> 216 min direct, Zürich-Roma found again (426 min).
- Task 9: 2198 bus reach files, 757 MB; bus step peaks at 906 MB with 2 workers under the VPS limits. One data set is now about 3.1 GB.
- 07:23 small stations and FlixBus live. A race in shared links (bus list before station list) was found on the live site and fixed at 07:25.
- Final review (`research/2026-12-31-final-review.md`): 10 findings, all confirmed and fixed, live since 07:42. The stricter merge and join
  rules leave today's data unchanged (2451 stations, same trips).
- Tests: Python 296 -> about 400, web 259 -> 340.
- Full refresh in Docker with the VPS limits: download 118 s, build 124 s. `docker --cpus=2` still shows 16 cores to Python, use
  `--cpuset-cpus`. Compute with trains, buses and small stations: 2063 s, peak
  1194 MB, no kill. The whole refresh took 38 minutes and one data set is 3.0 GB.
