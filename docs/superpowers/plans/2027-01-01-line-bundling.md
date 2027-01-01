# Bundling train lines

Status: **built and live 2027-01-01**, strength 15 (Aaron chose it from pictures).

## Result

- `web/src/lib/bundle.ts` makes every line shape: trains, buses, the chosen trip and its mascot.
- It is built from the full reach file, so the filters never change a shape.
- Changed against the design: a line does run through stations it skips where another train on the same line stops
  there. Running beside them gave thin double lines. A route along other stations may be 12% longer (was 5%).
- Trips that start at another station of the same city are drawn from the picked one.
- Time for the six big stations measured: 6-13 ms zoomed out, 37-75 ms close; with the browser slowed down 4 times
  32-76 ms and 139-323 ms, once per start station. Not measured on a real phone.

## Design

**Problem.** From Paris about 50 nonstop runs leave the city, each with its own line (live data, 2027-01-01). All
of them go to different places, so nothing can be dropped; they can only share their way.

**Tried before.**
- 2026-07-13: one hand-drawn corridor (Paris-Lyon-Marseille). Removed a day later for real tracks, which were rejected too.
- Live now (`corridors` in `smallStations.ts`): a fast train follows the stations of slower trains if that is at most
  5% longer, zoomed out only. It can't help where no slower train shows the way, which is the Paris fan.

**Proposal: lines branch like a tree.** Lines leaving in about the same direction start as one thick line, and each
branches off towards its own place. Width shows how many run together.
- A shared line passes beside stations where its trains don't stop, never through their dots.
- A line may get at most about 15% longer (to be tuned on pictures).
- The colour of a shared part is the one of its nearest place, as now.
- A chosen trip and its train mascot follow the same shape.
- Only the drawing changes; times and data stay. Bus lines use the same code later.

**Open risk:** it may hide which line goes where at a branch, and it must be fast enough on a phone.

## Tasks

1. Prototype outside the app: before/after pictures of Paris, Berlin and Milano, zoomed out and close, with two or three
   strengths. **Stop: Aaron picks one or drops the idea.**
2. Build the chosen one into the map, with tests, and measure the time on a slowed-down browser.
3. Remove `corridors` if the new way replaces it.
