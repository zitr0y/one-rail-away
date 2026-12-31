# Overnight improvement run (2026-12-31)

**Goal:** fix real bugs, make failures visible, polish the UI and make the project harder to break when data or code changes.
**Branch:** `overnight-2026-12-31`. Nothing is pushed or deployed; `main` stays untouched until Aaron reviews.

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
| 1 | Merge duplicate hub stations across feeds (AP) | `pipeline/merge.py`, `pipeline/build.py` | running |
| 2 | Tests without live ids (AD), CI workflow, stricter publish check (AC) | `tests/test_international.py`, `.github/`, `scripts/` | running |
| 3 | Web: visible loading/error/no-result states, cancel stale selections | `web/src/App.tsx`, `lib/api.ts`, planner | after audit |
| 4 | Shareable URLs by station name | `web/src/App.tsx`, new `lib/urlState.ts` | after 3 |
| 5 | Mobile: tappable route line, suggestions above keyboard, Book button (AN, AZ) | planner, `index.css` | after 3 |
| 6 | Data credit + "timetables as of" (BC), page description | `Map.tsx`, About, `index.html` | after 3 |
| 7 | Audit findings (web, backend) | tbd | audit running |

## Worker rules

- Work only in your own worktree and branch, only in the files your task names. Never push, deploy, merge or contact any server.
- Follow existing style: smallest complete change, plain code, no new dependencies. New logic gets one small test.
- Never put live feed ids in tests or config: feed ids change on every refresh.
- Tests: `uv run pytest -q <files>`; web: `cd web && npm ci && npx vitest run && npm run build`. No screenshots.
- Raw data and graph (read-only, never write there): `/home/aaron/Projects/personal/de-trains-speed-map/data/{raw,graph,out}`.
- Commit in small steps with conventional messages and no attribution lines. Final report: at most 150 words with what changed, numbers, what stays open.
- Time box: 45 minutes. At the limit commit what works and report.

## Results

