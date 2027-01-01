# How it works

State: 2027-01-01. Numbers are measured, unless marked as an estimate.

    national timetable files ──ose fetch──▶ data/raw
      ──ose build──▶ data/graph   (stations merged across countries, main trains, cut trains joined)
      ──ose compute──▶ data/out   (timetable.bin, station lists, cities, network, coverage, FlixBus)
      ──server/router.c──▶ journeys from one station, computed when somebody picks it
      ──web/──▶ map, planner, booking links

## Pipeline (`pipeline/`)

- **One sample week.** Each file contributes one service week near the sample date (`sampling.py`). So times are typical,
  not checked for the chosen date. "How often" is an estimate from that week. Direct trains that run only on other
  dates are kept in an extra "day", so their destinations stay on the map.
- **Stations** are merged by UIC number, distance plus similar name, then `station_aliases.toml` (`merge.py`).
- **Trains cut at borders:** two countries' files often each hold half of a train. `through.py` joins them by number or
  by place and minute, and drops double listings.
- **Broken trains** (impossible times) are dropped with a warning instead of stopping the build. Recoverable problems go
  to `build_issues.json`.
- **Local trains** (`[local.*]` in `feeds.toml`, `local_trains.py`) skip the graph, because a week of them as Python
  objects would not fit the server. Their stops are matched to known stations, the rest become new small stations.
- **FlixBus** still uses the old way: every start calculated in advance in Python (`raptor.py`, `flixbus.py`), one file each.

`data/out/`:

| File | Content |
|---|---|
| `stations.json`, `small_stations.json` | 3,273 main and 17,813 small stations. A station's **number** is its position in the first list, continued in the second |
| `timetable.bin` | 66 MB: JSON header and flat number arrays for the week (`timetable.py`) |
| `cities.json`, `network.json`, `coverage.json` | city groups and walks, tracks of the start map, grey veil |
| `bus_stations.json`, `bus_reach_*.json` | FlixBus |
| `meta.json`, `trainline_ids.json`, `build_issues.json` | dates, ids for the booking link, things to look at |

## Search (`server/router.c`, `server/router.py`)

- Range RAPTOR: at most 3 trains, 10 minutes to change, walks between stations of one city from `cities.toml`. It tries
  every departure of the week and keeps the fastest trip with 1, 2 and 3 trains.
- `?kinds=all|long|regional` is a real search, not a filter on the result.
- **Speed on the server:** typical start 0.03 s, Berlin 0.6 s.
- **Memory:** about 150 MB. glibc kept freed blocks at first (850 MB), `mallopt` in `router.py` fixes that.
- **Remembered:** the 100 busiest starts are prepared when the server starts (about 40 s), up to 80 MB of answers are
  kept. Departure counts are kept for the last 20 starts only.
- **Overload:** 8 searches per visitor and 24 in total at once, then 503 with `Retry-After: 5`. Remembered starts always
  work. Test: 60 requests at once, 36 refused, Berlin still answered in 1.6 s.
- `librouter.so` is compiled on first use (needs `cc`) or in the Docker image. Not named `router.so`: Python would load
  it instead of `router.py`.

**Versions must match.** `MAGIC` in `timetable.py` and `router.py` is the file format: change both together and publish
server and data together. Every answer carries the data version; the web app reloads once if its station list is older.

## API (`server/app.py`)

| Address | Answer |
|---|---|
| `/api/stations`, `/api/stations/small` | station lists |
| `/api/stations/search?q=` | search in the main stations, with foreign names ("Vienna") |
| `/api/journeys/{id}?kinds=` | best journeys to everywhere, compact form explained in `web/src/lib/journeys.ts` |
| `/api/journeys/{from}/{to}` | how often they run, loaded when a journey is opened |
| `/api/bus/stations`, `/api/bus/reach/{id}` | FlixBus |
| `/api/network`, `/api/coverage`, `/api/cities`, `/api/meta`, `/api/config` | map tracks, veil, city groups, data dates, booking settings |
| `/api/book?from=&to=&date=` | redirect to the ticket seller, writes a `BOOK` log line |

Station ids change with every refresh. Shared links, config and tests therefore use station **names**.

## Map (`web/src`)

- **Start map:** cartoon tracks between hand-picked cities (`[map] hubs` in `cities.toml`). The logo train wanders on the
  biggest connected network and keeps its place when data or theme change.
- **Zoomed out:** few stations, few names. From zoom 7 (`CLOSE_ZOOM`) every station and line shows, without a switch.
- **Lines** share a way and branch like a tree (`bundle.ts`, largest bend 15 degrees). Close up they run through every
  stop, calculated only around the screen (`closeLines.ts`).
- **Dots:** circles; the one main station of a city is a square. Names are ours, beside the dot, never from the base map.
  A tap up to 22 px away still picks the nearest station.
- **Trip planner:** a separate mode (`trip.ts`, `TripList.tsx`). Each picked place becomes the next stop.
- **First view:** 0.7 MB. Tracks appear after 2.5 s on a simulated slow phone (before: 2.6 MB, 7.6 s). Small stations
  and the veil load afterwards.

Values to tune are marked `TUNING POINT` in the code.

## Tried and rejected, don't repeat

| Idea | Why not |
|---|---|
| Real railway tracks (July and December 2026) | jagged, busy, sometimes the wrong rails |
| Smooth main lines on the start map | ugly and disjoint on a phone |
| Every start calculated in advance | over an hour and 4.6 GB, no room for local trains |
| Switch for small stations | zooming in does it without a button |
| Trip planner inside the normal search | crowded and confusing |
| Station hall as a symbol for main stations | looked bad, many cities have several |
| Stop sign for changes | didn't fit, now two arrows |

## Taste rules (Aaron)

Calm map, few names, few switches. New features get their own mode. Only one set of lines at a time. FlixBus things are
FlixBus green. For changes in look: show before and after pictures first.
