# Backlog: open items only

The one list of what is open. Shipped or rejected items are **deleted** (git keeps them). Letters are stable ids, the
highest used so far is BP. What was tried and rejected: [`../architecture.md`](../architecture.md). Data gaps and source
verdicts: [`../data-sources.md`](../data-sources.md), [`new-feed-recipe.md`](new-feed-recipe.md).

# Feedback from testers

Aaron forwards it, newest first: date, who or what device, what they said, what we do about it (fix / later / no, and why).

| Date | From | Feedback | Decision |
|---|---|---|---|
| | | nothing yet | |

# Next, in this order

1. **Great Britain** (BJ): waits for access, requested by Aaron on 2027-01-01.
2. **Station pages, robots.txt, sitemap, link preview picture** (BK): short design first.
3. **Known gaps per country in the About window** (BL).
4. **AI agents can use the site** (BM): check partner terms first.
5. **Omio partner link** (BD): Aaron signs up.

## BJ. Great Britain

- Preferred: Network Rail's own schedule (CIF/JSON, licence page points to the Open Government Licence), through the Rail
  Data Marketplace (raildata.org.uk, "NWR Schedule"). Needs a small converter and station coordinates from the open NaPTAN list.
- The ready-made GTFS (planarnetwork/gb-transit) comes from Rail Delivery Group data under a signed contract with an
  agreed use. Not without asking.
- Size not measured. All local trains of 13 countries fit, so the full network may fit too.

## BK. Station pages and being found

One light page per station ("Direct trains from Berlin Hbf") with a link to the map, renewed with the weekly data. Addresses
must survive refreshes, station ids don't (AM). `robots.txt` and `sitemap.xml` return the homepage today. The link
preview is only the small icon; offered to Aaron, not answered yet.

## BL. Known gaps in the About window

Italy's regional trains (NeTEx, not read yet), Spanish Cercanías, probably Paris RER and Transilien, Great Britain, and
the operators missing in covered countries. Also worth closing: Italo publishes NeTEx, see BC.

## BM. AI agents

Aaron, 2027-01-01: an MCP server and/or skill over the journey search, answering with our booking links, plus `llms.txt`
and a plain API description. First check that the partner programme allows links given out by agents and how they must be marked.

## BN. Known flaws, trains

- Times come from one sample week, not from the chosen date.
- A local train cut at a border by two countries' files shows as a change.
- Four trains a day are listed twice with slightly different times (RJX 160/167, EC 45/47, from oebb and zsr).
- Night trains whose halves lie on different days are not joined (EC 459 Basel-Praha).
- Two halts at Marchegg lost their connections to Switzerland when Slovakia came in.

## BO. Known flaws, stations and page

- 13 small station names exist twice. Some names are abbreviated ("Hallstatt Bahnhst").
- "Close trip" has no question and no undo.
- Never tried on a real iPhone.

## BP. FlixBus on the new search

Buses still use the old Python calculation and hundreds of files. Moving them to `router.c` would remove `raptor.py` and
most of `compute.py`.

# Older items

# Feedback backlog — OPEN items only

Living backlog of user-testing feedback and deferred work. Convention: shipped or
rejected items are **deleted** (git history keeps them), never tombstoned. Each item
needs brainstorming with the user before implementation unless marked otherwise.
Feed research verdicts (Norway, Czechia, Hungary, Belgium, Ouigo España, …) live in
the verdict table of [`new-feed-recipe.md`](new-feed-recipe.md).

Letters are stable ids; the highest used so far is BI.

## D. Branding: small tuning

Not judged by Aaron yet: dark-theme colours (`themeTokens("dark")` in `web/src/lib/colors.ts`), speed of the train on a
chosen trip (`TRAVERSE_MS` in `web/src/lib/ride.ts`). Road names from zoom 12 are not faded.

## K. Alternative / supplementary data sources

Candidates:
- **Direkt Bahn Guru** (direct-connection dataset derived from DB) — cross-check /
  gap-filler for direct connections.
- **Back On Track** night-train data — tag/add night trains.
Research first (licensing, format, freshness), then per-source brainstorm.

## N. Trainline booking handoff — results-page deep link (shipped 2026-09-23)

2026-09-23: Book now goes through `/api/book`, which redirects to Trainline's
search results for the chosen stations and date, using Trainline's open station
ids. Spec: [`specs/2026-09-23-trainline-results-handoff-design.md`](specs/2026-09-23-trainline-results-handoff-design.md).
The URL format is verified but not officially documented. Affiliate tracking
plugs in via `TRAINLINE_LINK_PREFIX` once Partnerize approves (checklist in
[`research/2026-07-13-trainline-booking-handoff.md`](research/2026-07-13-trainline-booking-handoff.md)).
Live: 2114/2626 stations matched (unmatched: mostly small PL/CZ stops → homepage).
Verified on 8 app routes (Berlin–Wien, München–Zürich, Paris–Milano, Amsterdam–Köln,
Kraków–Praha, København–Hamburg, Wien–Budapest, Bad Gastein–Salzburg). Clicks:
`docker logs aaron-trains-api | grep -c BOOK`. Next seller: see BD.

## O. Reachability previews on hover

Lightweight hover preview for a station: reveal its reachable area or connection
summary before committing it as origin, so exploratory use feels faster. Must stay
visually quiet next to selected journeys and the planner. Constraint from P: no
expensive per-pointer computation.

## P. Speed

Measured and improved on 2027-01-01 (first view, search, memory: [`../architecture.md`](../architecture.md)). Not measured
on a real phone.

## Q. Log unfit / dropped data during build (observability)

Whenever build/merge/filter drops a trip (<2 stops, stub, route_allow), can't merge
a near-duplicate station with a different name (validator blind spot), can't
geo-assign a country, or a feed introduces an unrecognised route category /
stop-id shape, LOG it to a structured persistent place (e.g. `data/out/unfit.json`
or a build report), not transient stderr. Goal: a standing "what today's feeds
threw at us that we didn't model" review list. Relates to AC/AD hardening and AP.

## R. Future-proof for EU mandatory mobility-data APIs

Research which EU instrument actually mandates operator data/APIs (user pointer was
2024/1689, but that's the AI Act — likely the ITS Directive MMTIS delegated
regulation or the MDMS proposal): what's mandated (real-time + booking via national
access points), timelines, whether it unlocks cleaner official feeds. The
single-seller through-ticketing push (whole journey from one seller with
missed-connection guarantees) is an appealing booking-handoff direction (relates N,
S). Relates K, Q.

## S. Booking/seller + rail-data ecosystem research

- **Rail Europe** — evaluate as booking handoff / ticket seller (alternative or
  complement to Trainline, item N) and as a data API (coverage, fares,
  connections). Research partner/affiliate + API terms.
- **Flix as ticket seller**: bus links open only the FlixBus homepage today, without place or date.
- **OpenRailwayMap / OSM rail** — still useful to fill MISSING station locations / cross-check coordinates (relates AP).

## U. City-union follow-ups

Intra-city transfer edges shipped 2026-07-16 (35 curated pairs, 17 cities;
spec `specs/2026-07-16-intra-city-transfers-design.md`). **Confirmed working
mid-journey in user testing 2026-07-16** (Agen → Dunkerque correctly shows
"~55 min metro to Paris Gare du Nord" between the two TGVs). Remaining:

- Same-city origin→destination queries are absurd — split out as AY.
- Nit: a city-union origin pins only ONE member dot visible at low zoom, so sibling
  termini can fade — thread member ids into the map's always-visible set.

## Z. Station naming + city groups sweep

- **Sweep for other ungrouped multi-station cities**: Prague (≥4 stations), Hamburg,
  Frankfurt, Köln, Wien, Milano, … Same C3 mechanism (München + Roma shipped
  2026-07-16; München Ostbahnhof rename shipped with them).

## AF. Seasonal services: currently detect NOTHING — needs a trustworthy replacement

The original GTFS-calendar heuristic flagged 64% of Dortmund's destinations
seasonal (incl. Dortmund→München, 122 trains/week) because DB defines services per
timetable period; it was **dropped entirely** (bb2d23b), so today nothing is
called seasonal. Real seasonal services (some Nightjets, Alpine/summer routes) do
exist. Replacement directions: derive from OBSERVED operating days (union
day-of-week flags × date range + calendar_dates exceptions, flag only when that
union covers a small share of the feed window), and/or a short **curated**
seasonal list outside the feeds (see `docs/data-sources.md` "no source for").
Do NOT resurrect a calendar-span-vs-horizon constant. Feeds into AO's
presentation rework.

## AM. Station ids are not stable across feed refreshes

db_fern ids change with every export. Since 2026-12-31 shared links carry station names, config and tests refer to
stops by name, and browsers revalidate data files, so nothing user-visible depends on ids any more. Left: a renamed
station breaks old links (they fall back to the start page with a message). Stable public ids would need UIC codes (BB).

---

# Train-nerd feedback round (dad, 2026-07-15)

Seven items; the path-routing one shipped as smoothed line trees 2026-07-17.

## AQ. Departure-time filter

A scale/slider to restrict shown connections to certain starting times (e.g. only
morning departures). Since journeys are computed when a start is picked, this can be
a real search with a time window in `router.c`, no extra files. UI: fits
the planner panel; consider interaction with the 1/2/3-trains selector and V
(URL params).

# Self-test feedback round (aaron, 2026-07-16)

Three items: heat-strip layout folded into AO, smoothed-paths decision folded
into I, plus:

## AY. Same-city origin→destination journeys are absurd

Paris Gare du Nord → Paris Montparnasse renders as a 4 h 11 min, 3-TGV loop via
Lille Flandres and Massy TGV instead of "take the metro ~25 min" (or being
suppressed entirely). The intra-city transfer edges (U) work fine as
*mid-journey* legs; the failure is when origin and destination are in the same
city union — RAPTOR happily finds a train-only route and never considers the
walk/metro edge as the whole answer. Decide with the user: show the transfer
edge as the journey, or treat same-union queries as degenerate (message instead
of route). Relates U, AS (dominance policy — a 4 h train loop is dominated by a
55 min metro).

# Smaller deferred notes

- **Medina del Campo AV coordinates wrong:** placed 21 m from the classic
  station in our data; really ~3.3 km away (found in the 2026-07-16 U sweep).
  Fix source coords / merge logic; also a platform-duplicate lookalike for AP.
- **meta.json under-reports feeds:** targeted-curl'd feeds never enter
  `fetch_meta.json`, which compute copies. Fix when meta drives any UI.
- **Cross-feed duplicate trains** (ICE 82 Paris–Frankfurt in both SNCF and DB
  feeds) may double-count `direct_per_day` — check when touching compute.

## BB. Use Trainline's open stations dataset more widely

<https://github.com/trainline-eu/stations> (ODbL, maintained, pushed
2026-09-21) has per-station UIC codes plus operator ids (`db_id`, `obb_id`,
`cff_id`, `trenitalia_id`, `renfe_id`, `flixbus_id`, …), vetted coordinates,
names in 18 languages, and parent/city grouping. Candidate uses: stable public
ids from UIC (AM), coordinate cross-check / missing locations (AP, the Praha
duplicate), multilingual search ("Munich", "Vienna"), seeding `cities.toml`,
operator ids for other sellers' deep links (S). ODbL: attribution, and a
published derived database must stay ODbL.

## BC. Licence follow-ups before affiliate links go live

Research (2026-09-23): [`research/2026-09-23-feed-licences-commercial-use.md`](research/2026-09-23-feed-licences-commercial-use.md).
None blocks commercial use, but:
- **Operator:** email CP (institucional@cp.pt) and Trenitalia / Italian NAP to
  confirm "No licence – No contract" allows commercial reuse; submit
  Rejseplanen's data-access form.
- **Neutrality:** results must never be ranked by what Trainline can sell
  (currently fine — affiliate only changes the Book target).
- **Bonus:** Italo publishes NeTEx L1 on the Italian NAP (dataset 1813935) →
  candidate new feed (needs its own spec).

# After the overnight run (2026-12-31)

Details and numbers: [`plans/2026-12-31-overnight-improvements.md`](plans/2026-12-31-overnight-improvements.md).

## BD. Omio / Rail Europe partner link (Aaron)

The switch is built. Steps: [`research/2026-12-31-booking-partners.md`](research/2026-12-31-booking-partners.md). Trade-off:
Omio opens its start page, while Trainline opens the searched trip. A prefilled Omio search needs an address format,
which the partner account may document.

## BF. FlixBus: rough edges

Bus stops have English names only ("Praha" doesn't find "Prague"). The bus to a city's main station is preferred over a
faster one to its bus terminal. After choosing a bus to another stop in the city, only Back returns to the train.

## BG. Map details

A nonstop line can pass through stations where that train doesn't stop (on purpose: lines beside them looked double). A
city origin keeps using the city's first station on Swap. Heat-strip numbers show on hover only.

## BH. Remaining station twins

Neumarkt am Wallersee is listed twice, because the ÖBB feed has two stations with the short name. A few stale entries in
`station_aliases.toml` are reported in `build_issues.json` after each build.

## BI. Rare direct trains hidden by a faster connection

About 50 destinations have an occasional direct train that is not shown, because the web only shows the fastest trip.
