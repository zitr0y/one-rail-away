# onestopeurope

> nonstopeurope with onestopeurope

Pick a European station. See every station you can reach with at most one, two,
or three trains — colored by travel time — and click through to book.

## Quickstart

    uv sync && (cd web && npm install)
    just dev          # API on :8000, web on :5173 (needs data/out, see below)

## Refresh the data

    just pipeline     # fetch -> build graph -> write the data set the server searches

Runs weekly on the server. Timetable files are declared in `feeds.toml`, station merges in `station_aliases.toml`.
Everything lands in `data/out/`, which is gitignored: **a fresh clone has no data**, so run this first.
Needs about 2 GB of memory and a C compiler (`cc`) for the search.

**Coverage:** 13 countries with long-distance and local trains (Austria, Belgium, Czechia, Denmark, France, Germany,
Italy, Netherlands, Poland, Portugal, Slovakia, Spain, Switzerland), about 21,000 stations, plus FlixBus. Italy has
long-distance trains only. Great Britain is next.

## How it works

- `pipeline/` downloads the national timetables, merges stations across countries and writes one file with a sample week.
- `server/` is a small FastAPI with a C program that searches that week when somebody picks a station.
- `web/` is Vite, React and MapLibre GL (OpenFreeMap tiles).

## Docs

| Question | Read |
|---|---|
| How do the parts work, what was tried and rejected? | [`docs/architecture.md`](docs/architecture.md) |
| Deploy, refresh, roll back | [`docs/operations.md`](docs/operations.md) |
| Which data, which licence, what is missing? | [`docs/data-sources.md`](docs/data-sources.md) |
| Add a country | [`docs/superpowers/new-feed-recipe.md`](docs/superpowers/new-feed-recipe.md) |
| What is open, known flaws, feedback | [`docs/superpowers/feedback-backlog.md`](docs/superpowers/feedback-backlog.md) |
| Why was it built this way? | `docs/superpowers/plans/`, older ones in `specs/` (history, may be outdated) |

## Development

    just test         # Python tests
    (cd web && npm test)
    just lint

VS Code: "Full stack" launch config debugs API + browser together.
