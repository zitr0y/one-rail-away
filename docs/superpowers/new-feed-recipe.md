# New feed recipe — repeatable checklist for adding a national GTFS feed

Distilled from the Renfe integration (2026-07-10, backlog A feed 1 of N).
Each step has a STOP condition — if it triggers, report and wait for human
review before continuing.

## Pre-work: research & verify the source

- [ ] **Identify the feed URL.** HEAD-verify it is live and registration-free
      (or note the registration requirement). Record: URL, file size, license.
- [ ] **Inspect the real zip.** Document (with 2026-XX-XX date):
  - Agency table (how many operators? single or multi?)
  - Route products by `route_short_name` (full row-count table)
  - Stop-id scheme: UIC codes (7-digit) or internal? → decides `uic_regex`
  - `parent_station` hierarchy present?
  - Calendar span (must cover the sample date)
  - Foreign stops carried (which countries, how many?)
  - Name quality (diacritics? all-caps? abbreviations?)

## Step 1: `feeds.toml` entry

- [ ] Choose position by **name-ownership reasoning**: the feed must NOT register
      first for foreign stops it carries (those canonicals belong to the home feed).
      Place it AFTER all feeds whose stations it might duplicate.
- [ ] Write the `[feeds.<name>]` entry with:
  - `url`, `country`, `license` (with attribution note)
  - `route_allow` patterns (anchored `^...$` for exact product names, or `\b` for
    word boundaries — verify against `pipeline/gtfs.py` line 140: patterns are
    matched via `re.search` against both `route_short_name` and `route_long_name`)
  - `uic_regex` if stop ids contain UIC codes; omit if internal ids
  - Evidence comments: product table, calendar span, stop-id scheme, excluded products
- [ ] If the feed uses `stop_id_brand` or `trip_allow`, add those too (see SNCF/OEBB
      entries for precedent).

## Step 2: fetch + build (iterative)

- [ ] If the address changes with every version, add a lookup in `pipeline/fetch.py` (see ŽSR).
- [ ] Download ONLY the new feed's zip to `data/raw/<feedname>.zip` (targeted
      curl). Never `uv run ose fetch` mid-feature — it re-downloads ALL feeds
      and silently moves the baseline data under you.
- [ ] `uv run ose build` — **STOP on SystemExit(1)**.
  - `VALIDATION: unmerged duplicate` → add alias to `station_aliases.toml` with
    evidence comment, re-run.
  - `OVERRIDE STALE` → a `station_countries.toml` or `station_names.toml` key is
    stale; fix or remove it.
  - Repeat until clean.

## Step 3: aliases + overrides

- [ ] For each cross-feed station that doesn't normalize-name-match, add an alias
      in `station_aliases.toml` (format: `"<feed>:<stop_id>" = "<canonical_id>"`).
- [ ] For stations with wrong display names (all-caps, wrong language), add entries
      in `pipeline/station_names.toml`.
- [ ] For border stations with wrong country (50m polygon imprecision), add entries
      in `pipeline/station_countries.toml`.
- [ ] All entries need evidence comments with dates and real station names.

## Step 4: cross-feed join inspection

- [ ] Verify the existing through-join count is unchanged.
- [ ] List all new-feed-touching through-joins; eyeball for legitimacy.
- [ ] Document any duplicate full-length trains found in both feeds (deferred issue,
      not this cycle's to fix).

## Step 5: local trains

- [ ] Add a `[local.<name>]` entry with `feed = "<feed>"` and the products the main entry leaves out (no tram, metro, bus).
      Take the product names from the file itself, not from memory.
- [ ] Local trains are read by `ose compute`, not by `ose build`. Look for small stations that are the same place as a main
      one, and for doubles at the border (a station goes to the country most of its double listings name).

## Step 6: compute + acceptance checks

- [ ] `uv run ose compute` (seconds for the main trains, minutes with all local trains and FlixBus).
- [ ] **Compare with the live data set:** stations per country before and after; no station lost without a reason;
      for a few hundred starts no journey slower than before. Rare trains outside the sample week explain some.
- [ ] Check direct trains on well-known routes against the operator's site, in both directions.
- [ ] Trains that cross the border must be one train, not a change at the border, and not listed twice.
- [ ] Time and memory: the refresh must stay under 2.5 GB on the server (`docs/operations.md`).
- [ ] Full pytest, web tests and ruff green. Update `docs/data-sources.md`, the README and the credits in the About window.

## Step 7: EXONYMS + search (if needed)

- [ ] If the new feed renames stations that have EXONYMS entries, flip directions
      as needed (see the Barcelona `"barcelone" → "barcelona"` flip for precedent).
- [ ] Add new exonym entries for major cities if applicable.

## Research verdict table (from Renfe cycle, 2026-07-10)

| Country | Feed | Difficulty | Notes |
|---------|------|------------|-------|
| Poland | mkuran.pl community GTFS | DONE | CC BY 4.0, internal PLK stop ids |
| Denmark | Rejseplanen official GTFS | MEDIUM | direct URL open (HEAD 200, 57.5 MB, 2026-07-11); big all-modes zip needs aggressive filtering |
| Portugal | CP | HARD | Rolling 7-10-day calendar |
| Italy | Trenitalia NAP NeTEx L1 | DONE (caveated) | Direct validated gz:xml, registration-free; “No licence – No contract”, attribution required; Italo absent |
| Norway | Entur national aggregated GTFS | UNFIT (verified 2026-07-14) | Official stable anonymous 610 MB GTFS under NLOD 2.0, with coordinates and hierarchy. F1/F4/F5/F6/F7 are narrow rail route labels, but replacement buses are mixed into those routes without a usable trip-level mode (F5 includes bus-terminal stops), so the current pipeline would map buses as trains. Revisit for a rail-only GTFS or documented replacement-bus marker. |
| Czechia | CZPTT as GTFS by the Oběhy project | DONE (2026-12-31) | The official file has no coordinates; this daily conversion has them. |
| Hungary | MÁV | UNFIT (verified 2026-07-14) | MÁV's official GTFS page is a CAPTCHA-protected request form requiring applicant/company identity, address, contact phone and email; it exposes no downloadable archive or explicit reuse licence. The official NAP likewise requires registration for dataset access. Do not ingest until an official, stable registration-free static feed has explicit commercial-reuse terms; then inspect its geometry, calendar and documented long-distance products. |
| Slovakia | ŽSR official GTFS (data.slovensko.sk) | DONE (2027-01-01) | UIC ids, 0.3 MB. Its trains to Budapest bring Hungary's main line too. File address changes per version, looked up in `fetch.py`. |
| Belgium | SNCB-NMBS official GTFS | DONE (2026-12-31) | The download that failed in July works again. |
| Spain | Ouigo España / Spanish NAP GTFS | UNFIT (verified 2026-07-14; registration-gated) | The official NAP record [`Files/Detail/1515`](https://nap.transportes.gob.es/Files/Detail/1515) identifies Ouigo as publisher/data owner and advertises 11 routes, 69 trips, 16 stops, 2026-06-26..2026-12-12 validity, and geometry. It labels the data “Licence and Free of charge” and points to the Ministry open-data licence, which permits commercial reuse with attribution but defers to stricter original-source terms. Its own download controls require login, and anonymous `HEAD` + `GET` requests to the official asset `https://nap.transportes.gob.es/api/Fichero/download/1766` both returned HTTP 401. The ZIP therefore cannot be inspected for route labels, stop ids, coordinates/hierarchy, names, calendar records or foreign stops, and cannot be refreshed by this registration-free pipeline. Do not use a mirror or guessed endpoint and do not add a feed. Revisit only if the official NAP exposes an anonymous HTTP 200 ZIP with compatible source terms; then inspect it and require usable geometry and a demonstrably narrow Ouigo passenger-rail filter. |
