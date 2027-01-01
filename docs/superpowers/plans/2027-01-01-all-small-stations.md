# All small stations: compute a start when it is picked

Status: tested on the PC 2027-01-01, **works**. Design below waits for Aaron's OK.

## What the test showed

Today every start is calculated in advance (about 75 minutes, 6 GB of files). The test keeps one weekday's timetable in
memory as plain number arrays and searches with a small C program (range RAPTOR, 150 lines; code in
`../research/2027-01-01-on-demand-prototype/`).

| One weekday, main network plus | trains | stations | memory for the timetable | slowest start | typical start |
|---|---|---|---|---|---|
| German regional trains | 36,130 | 8,700 | 3.1 MB | 42 ms | 1 ms |
| and all S-Bahn | 51,632 | 10,164 | 4.7 MB | 65 ms | 4 ms |

- The whole process used 50 MB. Measured on the PC while it was busy; the server is not measured.
- Compared with today's search for 300 random starts on the same day: 271,611 results the same, 18,664 (6%) faster because
  today only hourly departures are tried, none slower, none missing. All 259,503 journeys were replayed against the
  timetable without an error.
- The answer for Berlin with all 10,164 stations is at most 160 KB compressed.
- Local trains of all other countries we load (without renfe and trenitalia, not counted) have about 0.84 million stop
  times a day, a bit more than Germany's 0.73 million. So all of them should fit too (estimate: under 100 MB for a week).

## Design

- **Pipeline:** feeds keep all passenger trains on rails instead of only long-distance ones. `ose compute` no longer writes
  reach files, only one timetable file (sampled week, flat arrays), the station list, cities and coverage.
- **Server:** loads that file at start; `/api/reach/{station}` searches the seven days, merges them and answers in the
  format of today, so the website keeps working. Results are kept in a small cache. C program built in the Docker image.
- **Website:** small stations become normal ones: real times, trips between two of them, in every country. The
  Long-distance / Regional switches become real searches (`?kinds=`) instead of filters. `feeders` code goes away.
- **Gain:** refresh in minutes, a few MB instead of 6 GB per data set, new countries cost almost nothing.

**Risks:** it replaces the heart of the site, so both ways run side by side and are compared before the switch. Station
merging must cope with about 25,000 stations instead of 3,300 (many same-name stops near borders and in cities).

## Tasks

1. (done) Same-day comparison with today's search for 300 starts, no unexplained difference.
2. Timetable file from the pipeline, with today's stations only. Server answers from it behind a switch; compare all starts.
3. Measure on the server (time, memory, several visitors at once). Switch over. **Aaron sees the same site, only faster refreshes.**
4. Add local trains country by country, Germany first; check merged stations each time; map still calm when zoomed out.
5. Real Long-distance / Regional searches; remove `feeders` and the old calculation.
