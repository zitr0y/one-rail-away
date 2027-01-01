# Trip planner: several journeys in one view

Status: **built and live 2027-01-01.**

**Second version, same day** (Aaron: first one too crowded, mixed into the normal search). A separate mode, started by
"Plan a trip with several stops" under the filters. In it every picked place becomes the next stop at once, only
"Next stop from ..." is asked, the filters are folded up, and each journey has one Book link. "Close trip" leaves it.

Changed against the design:
- The link holds one `leg=From_To_trains_nights` per journey plus `start=`; the journey being picked stays in `from`/`to`.
- Every journey has a − button. First or last: the trip gets shorter. In the middle: its stop is skipped and the stops
  around it are connected; if nothing goes there, the stop stays and a message says so.
- Two switches beside FlixBus (Aaron): Long-distance and Regional (`lib/trainkinds.ts`). They filter the journeys we have;
  a journey that is hidden is not replaced by a slower one of the other kind, and regional data is mostly German.

## Design

**Goal.** Plan a whole trip (Berlin → Paris → Lille → Bruxelles), see it on one map, and book every journey.

**How it works: no separate mode.** Pick a journey as today. A new button **"+ Add next stop"** keeps it and makes its
destination the new start, so the map shows where you can go from there. Repeat. Without that button the site stays as it is.

**The trip list** (in the panel; on phones in the bottom sheet):

    My trip · 3 journeys · 9 h 21 min on trains
    Mon 11 Jan  Berlin → Paris       7 h 45 · nonstop   [Book]
                2 nights in Paris    [-] [+]
    Wed 13 Jan  Paris → Lille        1 h 02 · nonstop   [Book]
                1 night in Lille     [-] [+]
    Thu 14 Jan  Lille → Bruxelles    34 min · nonstop   [Book]
    [+ Add next stop]   [Share]   [Start over]

- One start date for the trip, one night per stop by default (0 = travel on the same day). All dates follow from that.
- Tap a journey: its details open as today. The last one can be removed; changing one in the middle comes later.
- **Map:** all journeys of the trip stay visible as strong lines with numbered stops; the places reachable next are
  drawn below them. The little train rides the whole trip.
- **Stops are cities, not stations.** You arrive at Paris Est but leave for Lille from Gare du Nord, so the next start
  is all of Paris. The list names the real stations.
- **Saving:** the trip is in the link (`?trip=Berlin~Paris~Lille~Bruxelles&nights=2~1&start=2027-01-11`), so it can be
  shared and bookmarked. No account, nothing stored on the server.

**Booking.** Each journey gets its own button with the right stations and date, as today. One basket for the whole trip
isn't possible with these links. FlixBus journeys open the FlixBus site without date or place, as today.

**Limits to say on the page**
- Journeys come from a sample week, so times are typical, not checked for the chosen date. The ticket site decides.
- The buttons sell normal tickets. With an Interrail pass you may need seat reservations instead; we have no data on
  which trains need one. First version: one sentence and a link, not a feature.

**Not in the first version:** choosing the order automatically, prices, pass calculations, hotels, changing the order by dragging.

## Tasks

1. `lib/trip.ts` + tests: the trip (stops, journeys, nights, dates), adding and removing, reading and writing the link.
2. App: "+ Add next stop", next start is the whole city, Back button and old links keep working.
3. Trip list with dates, nights and booking buttons, for PC and phone.
4. Map: all journeys visible, numbered stops, the train rides the whole trip.
5. Check at phone size: the example trip, a trip with a bus, a small station, a shared link. Then deploy.
