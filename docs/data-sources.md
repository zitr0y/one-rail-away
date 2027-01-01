# Data sources

Everything this project ingests, and everything we wanted but could not get.

- **Timetable config is `feeds.toml`** — that file is the source of truth and carries
  the full per-feed forensics (route filters, stop-id quirks, licence caveats). This
  page is the human index; don't duplicate detail here, link to it.
- Per-feed research verdicts and the process for adding a feed live in
  `docs/superpowers/new-feed-recipe.md`.

## In use — timetable feeds

Fourteen files covering **thirteen countries**. This table is the main network: `route_allow` / `trip_allow` select
long-distance and important regional trains. Local trains are described below it. Metro, tram and ferry stay out.

| Feed | Country | Products kept | Licence |
|---|---|---|---|
| `db_fern` | DE | ICE, EC/ECE, NJ, RJ/RJX, TGV, EST | CC BY 4.0 — *verify commercial terms* |
| `flix` | DE | FlixTrain (FLX10/20/30) | ODbL 1.0 |
| `sncf` | FR | TGV INOUI, OUIGO, Lyria, Intercités (+ de nuit), ICE, IC | ODbL |
| `oebb` | AT | RJX, RJ, ICE, EC, IC, EN, NJ, D | CC BY 4.0 |
| `sbb` | CH | ICE, EC, TGV, RJ, NJ, IC/IR (incl. domestic IC1/IR16) | Open data (opentransportdata.swiss) |
| `ns` | NL | Intercity (IC…, ICD…), Eurocity Direct, ICE, Eurostar, Nightjet | CC0 |
| `rejseplanen` | DK | IC, ICL, ECE, RJ, RE | Open data — *verify reuse terms* |
| `cp` | PT | AP, IC, IR, R | "No licence – No contract" (PT NAP) — *attribution: CP* |
| `trenitalia` | IT | FR, FA, FB, EC, IC, ICN, EN, EXP | "No licence – No contract" (IT NAP) — *attribution: Trenitalia* |
| `renfe` | ES | AVE, AVE INT, ALVIA, AVLO, Intercity, EUROMED, TRENCELTA | Spanish public-sector reuse — *attribution: Renfe* |
| `pkp` | PL | EIP, EIC, IC, TLK, LEO, RJ, EC, EN | CC BY 4.0 / PKP PLK (mkuran.pl) |
| `sncb` | BE | IC | CC BY 4.0 (Belgian Mobility portal) — *attribution: SNCB/NMBS* |
| `czptt` | CZ | Ex, EC, RJ, LE, IC, R, night trains, all operators | CC0 (Oběhy project, listed so by Transitous) |
| `zsr` | SK | EC, RJ, IC, SC, Ex, LE, R, EN; whole routes to Budapest, Praha, Wien, Berlin | CC BY 1.0 (data.slovensko.sk) — *attribution: Železnice Slovenskej republiky* |

**Local trains** come from the same files (`[local.*]` in `feeds.toml`, `pipeline/local_trains.py`): TER, S-Bahn, regional
trains, S-tog, Sprinter and so on, 17,813 more stations. Germany has a file of its own, `db_regional` (GTFS.DE
regional rail, CC BY 4.0). Missing: Trenitalia's regional trains (NeTEx, not read yet), Spanish Cercanías, and probably
the Paris RER and Transilien (not seen in the SNCF file, no other source looked for yet).

The same `flix` zip also carries **FlixBus** (coaches, all of Europe, ODbL 1.0). `pipeline/flixbus.py`
turns it into a separate, optional layer (`bus_stations.json`, `bus_reach_*.json`), on by default with a switch; buses are never mixed with trains in one journey.

`trenitalia` is NeTEx L1 (gzipped XML); every other feed is a GTFS zip.

**Several licences are not settled for commercial use** (`db_fern`, `rejseplanen`,
`cp`, `trenitalia` — see the caveats above). Re-check each before monetizing.

## In use — geodata

| Source | Used for | Licence |
|---|---|---|
| **OpenFreeMap** planet vector tiles (OpenMapTiles schema, OSM data) | Basemap | ODbL (OSM) |
| **Natural Earth II** shaded relief raster (served by OpenFreeMap) | Terrain shading | Public domain |
| **Trainline EU stations** (`github.com/trainline-eu/stations`, `stations.csv`) | Mapping our stations to Trainline ids for the Book button (`trainline_ids.json`) | ODbL 1.0 — attribution in the map credits |

Everything in `data/out/` (`stations.json`, `timetable.bin`, `cities.json`,
`coverage.json` and so on) is **derived by our own pipeline**, not ingested.

## Wanted — not obtained

### Countries on the map with no feed of their own

These have stations only because a neighbour's file carries trains into them. They are under the grey veil. You can start
there, but only the trains in our files are found, so results are incomplete. Stations on 2027-01-01, main / small:

| HU | LU | SI | UA | LT | HR | GB | SE | LI | NO |
|---|---|---|---|---|---|---|---|---|---|
| 26 / 6 | 14 / 22 | 12 / 2 | 12 / 32 | 8 / 0 | 3 / 0 | 1 / 0 | 0 / 41 | 0 / 4 | 0 / 4 |

**Great Britain is the biggest hole**: only London St Pancras, through Eurostar. Access to the official schedule was
requested on 2027-01-01, see the backlog. Hungary's main line to Budapest comes with the Slovak file.

### Operators missing inside countries we *do* cover

A country being "covered" does not mean every train in it is on the map. Several of
our sources carry **only the incumbent**, so open-access competitors are invisible —
a route they serve can look worse than it really is, or vanish entirely.

Verified single-operator sources (checked in the live feeds' `agency.txt` / NeTEx):
`trenitalia` (Trenitalia only), `renfe` (RENFE OPERADORA only), `cp` (CP only).

| Country | We have | Missing | Status |
|---|---|---|---|
| IT | Trenitalia | **Italo (NTV)** — the main high-speed competitor | NeTEx on the Italian access point, dataset 1813935; not integrated |
| ES | Renfe | Ouigo España | on the Spanish access point, download needs a login |
| ES | Renfe | iryo | no public GTFS (checked 2026-07-10) |
| AT | ÖBB | WESTbahn (Vienna–Salzburg) | not researched |
| FR | SNCF | Trenitalia France (Frecciarossa Paris–Lyon–Milan) | not researched |

"Not researched" means exactly that — nobody has checked whether a usable feed exists.
These are the cheapest wins on this page.

Multi-operator sources, for contrast: `pkp` (PKP IC + Leo Express + RegioJet patterns),
`rejseplanen` (26 agencies incl. DSB), `sbb`, `ns`, `db_fern` (+ `flix` for FlixTrain).

### Researched and rejected (with reasons)

Full verdicts in the table at the end of `docs/superpowers/new-feed-recipe.md`.

- **Norway (Entur)** — *blocked, not licence.* The national aggregated GTFS is freely
  available under NLOD (commercial use OK with attribution). But it models
  rail-replacement buses *inside* the rail routes with no trip-level mode marker we
  can filter on, so shipping it would draw bus diversions as train corridors.
  Revisit if Entur exposes a rail-only feed or a usable trip-level marker.
- **Hungary** — researched 2026-07-14 and rejected; see the recipe's verdict table.
- **Ouigo España** — the download needs a login, so it can't be refreshed automatically.
- **iryo** (ES) — publishes no public GTFS. No scraping or proprietary APIs attempted.

### Data we want but have no source for

- **Which services are genuinely seasonal.** We deliberately call *nothing* seasonal
  (backlog **AF**): the previous GTFS-calendar heuristic was so wrong it flagged
  Dortmund–Munich (17 trains/day) as seasonal. Real seasonal services — some
  Nightjets, Alpine and summer-only routes — are a short list that needs to be
  **curated from outside our feeds**. No feed we have expresses this reliably.
---

*Adding a feed? Follow `docs/superpowers/new-feed-recipe.md`, then update this page
and `feeds.toml` together.*
