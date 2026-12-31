# Make the start map look like a rail network

## Design

Comes from comparing us with stations.toekom.st. Their map says "trains" at first sight; ours starts as blue dots
between region names. Ours stays better at the actual question ("how far can I get, and how do I book it?"), so we take
over the look, not the atlas.

**Start map (no station picked), first version:** real railway tracks as a background, high-speed track in a second colour, big stations
as white dots with an outline, city names instead of region names.

**After picking a station:** the tracks disappear completely and our smooth journey lines take over. Never both, because
two sets of lines over each other look messy (Aaron, 2026-12-31).

**Why real tracks work this time:** in July every journey was routed along the tracks, and some took the wrong rails.
A background needs no matching of trains to tracks. The file is made once on the workstation and shipped as a static
file; the server computes nothing. Tracks end at zoom 8, where the base map draws its own.

**Not doing:** schematic map, population figures, accounts, their UK timetable source (non-commercial licence).

## Tasks

1. **Names and dots.** City names win over region and country names, region names only from zoom 7, capital stars no
   longer push their own city's name away. Hubs are white with an outline, small stops stay specks. Zoomed out, a
   station only shows once it has room next to a bigger one (Aaron: fewer stations when zoomed out). On phones From and
   To sit side by side; on a PC they stay stacked.
2. **Track background.** `scripts/rail_tracks.py` turns the cached OSM extracts into `web/public/rail-tracks.json`
   (goal: under 500 KB compressed). Parallel tracks merge into one line; short high-speed scraps count as ordinary track,
   so the colour doesn't break into pieces. Loaded after the stations, hidden while a station is picked.
3. **Station pages for search engines.** One light page per station with direct trains, "Direct trains from Berlin Hbf",
   and a link to the map, made from the data we already have. Plus a real `robots.txt`, `sitemap.xml` (both return the
   homepage today) and a large preview image. Needs its own short design: address format, since station ids change
   between refreshes (backlog AM), and how the pages are renewed with the weekly data.
4. **More countries.** Recheck Belgium (download failed in July) and Czechia (no coordinates in July). The other site
   uses both.
5. **Known gaps per country** in the About window.
6. **Later: line thickness by trains per day.** Needs trains matched to tracks, the problem from July.

## Results

- Task 1 done 2026-12-31.
- Task 2 built, then **replaced** the same day: real tracks looked jagged and busy (Aaron). The start map now draws
  smooth main lines between big stations, the fast ones brighter. `pipeline/network.py` computes them from the timetable
  at every refresh (`network.json`, 2 seconds); the track file and its script are gone.
- Zoomed out only capitals and stations with many routes have names; map files are versioned so phones never keep old ones.
- Names come from our own stations, beside the dot and above everything (Aaron). From zoom 9 they are full station names.
- FlixBus lines, stops, switch and mascot are FlixBus green (Aaron).
- The web server never compressed the site's files, because it didn't trust the proxy: app script 1,300 → 427 KB.
- Found on the way: NS renamed its trains for 2027 ("Intercity" → "IC28"), so the filter dropped almost all Dutch trains.
  Fixed, NL 25 → 147 stations; Eurocity Direct and AVE Euromed added too. The refresh now warns when a country loses
  over 30% of its stations.

- Quieter again after phone feedback: thin lines, white dots only for the biggest hubs from afar, names always right of
  the dot, big cities win where names compete.

## Next, in this order

1. **Belgium and Czechia** (task 4). Both sources rechecked 2026-12-31 and usable now:
   - Belgium: official SNCB file, 7.7 MB, all stops with coordinates, valid to 30 Sep 2027, products IC, EC, NJ.
     `https://api-management-discovery-production.azure-api.net/api/gtfs/feed/nmbssncb/static`
   - Czechia: community conversion of the official timetable (Oběhy project), listed as CC0 by Transitous, 21 MB, all
     stops with coordinates, valid to 11 Dec 2027, products Ex, R, RJ, IC, LE; includes RegioJet and Leo Express.
     `https://motis.obehy.cz/get-feeds/cz-czptt-gtfs.zip`
   - To check when adding: duplicate stations at the borders, and refresh time on the server (limit 90 min).
2. **Great Britain.** Two sources, checked 2026-12-31:
   - Preferred: Network Rail's own schedule feed (CIF/JSON). Its licence page points to the Open Government Licence.
     publicdatafeeds.networkrail.co.uk takes no new users (31 Dec 2026); the Rail Data Marketplace
     (raildata.org.uk) lists the same "NWR Schedule" feed. Needs a free account (Aaron), a small converter, and station coordinates from the open NaPTAN list. Not tried yet.
   - Ready-made GTFS, 26 MB, nightly: planarnetwork/gb-transit `gtfs-national-rail-only.zip`. Derived from Rail Delivery
     Group data under the "RSP Data Licence", a signed contract limited to an agreed "Permitted Use". Not without asking.
   - Either way only long-distance operators, the full network is probably too much for the server (not measured).
3. **Station pages** (task 3), with a short design first.
4. **Known gaps per country** (task 5).
5. Line thickness by trains per day (task 6): dropped, the main lines replaced it.
