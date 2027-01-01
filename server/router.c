// Journeys from one station, computed when somebody picks it (range RAPTOR).
// Python side: server/router.py. File with the arrays: pipeline/timetable.py.
//
// One Net is the timetable of one day. Trains with the same stops that never
// overtake each other form a pattern; its trips are sorted by time.
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define K 3          // at most three trains
#define INF 32000    // minutes; "not reached"
#define LAST 2880    // times run past midnight, up to the end of the next day

typedef struct {
  int32_t stations, patterns;
  const int32_t *pattern_stop, *stops;       // pattern p: stops[pattern_stop[p] .. pattern_stop[p+1]]
  const int32_t *pattern_trip, *trip_name;   // its trips, and every trip's name
  const int32_t *pattern_time;               // where its times start
  const int32_t *pattern_kind;               // bit number, see router.py
  const int16_t *times;                      // trip by trip: arrival, departure at each stop
  const int32_t *station_call, *call_pattern, *call_pos;  // station s: patterns calling there
  const uint32_t *trip_feeds;                // bit per timetable source
  uint32_t covered;                          // the sources whose timetable includes this day
} Net;

typedef struct {                             // the same for every day
  const int32_t *walk_of, *walk_to, *walk_min, *walk_mode;  // station s: walks to stations nearby
  const int16_t *utc_offset;                 // local minus reference clock, minutes
} Places;

typedef struct { int32_t trip, board, alight, from; } Hop;  // `from`: left the last train here
typedef struct {
  int16_t minutes[K], dep[K], direct;        // best journey with exactly 1, 2, 3 trains
  Hop hop[K][K];
} Found;

static inline int length(const Net *n, int p) { return n->pattern_stop[p + 1] - n->pattern_stop[p]; }
static inline const int16_t *trip_times(const Net *n, int p, int trip) {
  return n->times + n->pattern_time[p] + 2 * (trip - n->pattern_trip[p]) * length(n, p);
}

typedef struct { int16_t dep; int32_t pattern, pos, trip; } Start;
static int later_first(const void *a, const void *b) {
  return ((const Start *)b)->dep - ((const Start *)a)->dep;
}

// `kinds`: a bit per pattern_kind that may be used.
// Fills found[station] and hours[station][trains-1][hour]: the useful departures, each
// counted once, at the fewest trains. Returns 0, or -1 when out of memory.
int search_day(const Net *n, const Places *pl, int origin, int change_min, int max_trains,
               int kinds, Found *found, uint8_t (*hours)[K][24]) {
  const int ns = n->stations, np = n->patterns;
  int n_starts = 0;
  for (int i = n->station_call[origin]; i < n->station_call[origin + 1]; i++) {
    int p = n->call_pattern[i];
    n_starts += n->pattern_trip[p + 1] - n->pattern_trip[p];
  }
  const size_t cells = (size_t)ns * (K + 1);
  int16_t *arrival = malloc(cells * sizeof *arrival), *ready = malloc(cells * sizeof *ready);
  int32_t *ready_from = malloc(cells * sizeof *ready_from);
  Hop *last = malloc(cells * sizeof *last);
  int32_t *marked = malloc(ns * sizeof *marked), *next = malloc(2 * ns * sizeof *next);
  int32_t *first_pos = malloc((np + 1) * sizeof *first_pos), *queue = malloc((np + 1) * sizeof *queue);
  int16_t *counted = malloc(ns * sizeof *counted);
  int32_t *by_train = malloc(ns * sizeof *by_train);
  uint8_t *in_next = calloc(ns, 1);
  Start *starts = malloc((n_starts + 1) * sizeof *starts);
  int failed = !arrival || !ready || !ready_from || !last || !marked || !next || !first_pos
    || !queue || !counted || !by_train || !in_next || !starts;
  if (failed) goto done;

  for (size_t i = 0; i < cells; i++) arrival[i] = ready[i] = INF;
  for (int p = 0; p < np; p++) first_pos[p] = -1;
  for (int s = 0; s < ns; s++) {
    counted[s] = -1;
    by_train[s] = -1;
    found[s].direct = 0;
    for (int k = 0; k < K; k++) found[s].minutes[k] = INF;
  }

  n_starts = 0;
  for (int i = n->station_call[origin]; i < n->station_call[origin + 1]; i++) {
    int p = n->call_pattern[i], pos = n->call_pos[i], len = length(n, p);
    if (pos == len - 1 || !(kinds >> n->pattern_kind[p] & 1)) continue;
    for (int t = n->pattern_trip[p]; t < n->pattern_trip[p + 1]; t++) {
      int dep = trip_times(n, p, t)[2 * pos + 1];
      if (dep >= 0 && dep < LAST) starts[n_starts++] = (Start){dep, p, pos, t};
    }
  }
  qsort(starts, n_starts, sizeof *starts, later_first);

  // Latest departure first: what is already in `arrival` left later, so an earlier
  // departure only matters where it arrives earlier.
  for (int i = 0; i < n_starts;) {
    const int dep = starts[i].dep;
    const int hour = (((dep + pl->utc_offset[origin]) % 1440 + 1440) % 1440) / 60;
    for (; i < n_starts && starts[i].dep == dep; i++) {  // every direct train counts
      const int32_t *stops = n->stops + n->pattern_stop[starts[i].pattern];
      for (int x = starts[i].pos + 1; x < length(n, starts[i].pattern); x++) {
        if (stops[x] == origin || by_train[stops[x]] == i) continue;  // some trains call twice
        by_train[stops[x]] = i;
        found[stops[x]].direct++;
        if (hours[stops[x]][0][hour] < 255) hours[stops[x]][0][hour]++;
        counted[stops[x]] = dep;
      }
    }
    ready[origin] = dep;
    ready_from[origin] = origin;
    marked[0] = origin;
    int n_marked = 1;
    for (int k = 1; k <= max_trains && n_marked; k++) {
      const int16_t *can_board = ready + (size_t)(k - 1) * ns;
      const int32_t *came_from = ready_from + (size_t)(k - 1) * ns;
      int16_t *arr = arrival + (size_t)k * ns;
      int n_queue = 0, n_next = 0;
      for (int m = 0; m < n_marked; m++) {
        for (int c = n->station_call[marked[m]]; c < n->station_call[marked[m] + 1]; c++) {
          int p = n->call_pattern[c], pos = n->call_pos[c];
          if (!(kinds >> n->pattern_kind[p] & 1)) continue;
          if (first_pos[p] < 0) { first_pos[p] = pos; queue[n_queue++] = p; }
          else if (pos < first_pos[p]) first_pos[p] = pos;
        }
      }
      for (int q = 0; q < n_queue; q++) {
        const int p = queue[q], len = length(n, p);
        const int trips = n->pattern_trip[p + 1] - n->pattern_trip[p];
        const int32_t *stops = n->stops + n->pattern_stop[p];
        const int16_t *times = n->times + n->pattern_time[p];
        int trip = trips, board = -1;
        for (int x = first_pos[p]; x < len; x++) {
          const int s = stops[x];
          if (trip < trips && s != origin) {
            const int a = times[2 * (trip * len + x)];
            if (a < arr[s]) {
              for (int j = k; j <= K; j++) {
                int16_t *cell = arrival + (size_t)j * ns + s;
                if (a < *cell) *cell = a;
              }
              last[(size_t)k * ns + s] =
                (Hop){n->pattern_trip[p] + trip, board, x, came_from[stops[board]]};
              if (!in_next[s]) { in_next[s] = 1; next[n_next++] = s; }
            }
          }
          if (can_board[s] < INF) {  // the earliest train still caught here
            int t = trip;
            while (t > 0 && times[2 * ((t - 1) * len + x) + 1] >= can_board[s]) t--;
            if (t < trip) { trip = t; board = x; }
          }
        }
        first_pos[p] = -1;
      }
      for (int m = 0; m < n_next; m++) {
        const int s = next[m], minutes = arr[s] - dep;
        in_next[s] = 0;
        if (counted[s] != dep) {
          counted[s] = dep;
          if (hours[s][k - 1][hour] < 255) hours[s][k - 1][hour]++;
        }
        // Equally fast: show the first one after 5 in the morning.
        Found *f = &found[s];
        if (minutes < f->minutes[k - 1] || (minutes == f->minutes[k - 1] && dep >= 300)) {
          f->minutes[k - 1] = minutes;
          f->dep[k - 1] = dep;
          for (int j = k, at = s; j > 0; j--) {
            f->hop[k - 1][j - 1] = last[(size_t)j * ns + at];
            at = f->hop[k - 1][j - 1].from;
          }
        }
      }
      // Changing takes `change_min`, or the walk to a station nearby.
      int16_t *rdy = ready + (size_t)k * ns;
      int32_t *from = ready_from + (size_t)k * ns;
      int n_reached = n_next;
      for (int m = 0; m < n_next; m++) {
        const int s = next[m];
        if (arr[s] + change_min < rdy[s]) {
          rdy[s] = arr[s] + change_min; from[s] = s; in_next[s] = 1;
        }
      }
      for (int m = 0; m < n_next; m++) {
        for (int w = pl->walk_of[next[m]]; w < pl->walk_of[next[m] + 1]; w++) {
          const int s = pl->walk_to[w], a = arr[next[m]] + pl->walk_min[w];
          if (a >= rdy[s]) continue;
          rdy[s] = a; from[s] = next[m];
          if (!in_next[s]) { in_next[s] = 1; next[n_reached++] = s; }  // may be in there twice
        }
      }
      n_marked = 0;
      for (int m = 0; m < n_reached; m++) {
        if (in_next[next[m]]) { in_next[next[m]] = 0; marked[n_marked++] = next[m]; }
      }
    }
  }
done:
  free(arrival); free(ready); free(ready_from); free(last); free(marked); free(next);
  free(first_pos); free(queue); free(counted); free(by_train); free(in_next); free(starts);
  return failed ? -1 : 0;
}

// How many stations `found` reaches on any of the days.
int count_reached(const Found *const *found, int days, int stations) {
  int n = 0;
  for (int s = 0; s < stations; s++) {
    int reached = 0;
    for (int d = 0; d < days; d++) {
      for (int k = 0; k < K; k++) reached |= found[d][s].minutes[k] < INF;
    }
    n += reached;
  }
  return n;
}

// ---- The answer: the best of all days as compact JSON, read by web/src/lib/journeys.ts ----

typedef struct { char *at, *end; } Out;
static void put(Out *o, const char *format, int value) {
  if (o->end - o->at > 32) o->at += sprintf(o->at, format, value);
  else o->at = o->end;
}
static void put_text(Out *o, const char *text, int size) {
  if (o->end - o->at > size) { memcpy(o->at, text, size); o->at += size; }
  else o->at = o->end;
}
static void put_clock(Out *o, int minutes) {
  minutes = (minutes % 1440 + 1440) % 1440;
  char text[8];
  snprintf(text, sizeof text, "\"%02d:%02d\"", minutes / 60, minutes % 60);
  put_text(o, text, 7);
}

typedef struct { int day, trip, board, alight; } Leg;
typedef struct { int day, k; } Best;

static int pattern_of(const Net *n, int trip) {
  int low = 0, high = n->patterns;
  while (high - low > 1) {
    int mid = (low + high) / 2;
    if (n->pattern_trip[mid] <= trip) low = mid; else high = mid;
  }
  return low;
}

// Writes [[station, trains per day, limited, [minutes, leg, leg..], ..], ..],"legs":[..]. A leg
// number below 0 is a walk: -1 - its position in the walks. Days 0..days-1 are the
// sampled week, `nets[days]` holds rare direct trains of other dates. `covered_days` gets
// a bit for every day that the timetables behind the station's journeys include, `direct`
// the number of direct trains per day and station. Returns the size, -1 when out of memory and -2 when `size` is too small.
long write_answer(const Net *nets, int days, const Places *pl, const Found *const *found,
                  const int32_t *name_at, const char *names, uint32_t *covered_days,
                  int16_t *direct_trains, char *out, long size) {
  const int ns = nets[0].stations;
  Out o = {out, out + size};
  int n_legs = 0, cap = 1 << 12, table = 1 << 17;
  Leg *legs = malloc(cap * sizeof *legs);
  int32_t *slot = malloc(table * sizeof *slot);
  if (!legs || !slot) { free(legs); free(slot); return -1; }
  memset(slot, -1, table * sizeof *slot);
  put_text(&o, "[", 1);
  int first = 1;
  for (int s = 0; s < ns; s++) {
    Best best[K + 1];
    int n_best = 0, fastest = INF, direct_days = 0, direct = 0;
    uint32_t active = 0, covered = 0;
    for (int d = 0; d < days; d++) {
      const Found *f = &found[d][s];
      int reached = 0;
      for (int k = 0; k < K; k++) reached |= f->minutes[k] < INF;
      active |= (uint32_t)reached << d;
      direct += f->direct;
      direct_trains[(size_t)d * ns + s] = f->direct;
      direct_days += f->direct > 0;
    }
    for (int k = 0; k < K; k++) {
      int day = -1, minutes = fastest;
      for (int d = 0; d < days; d++) {
        if (found[d][s].minutes[k] < minutes) { minutes = found[d][s].minutes[k]; day = d; }
      }
      if (day >= 0) { best[n_best++] = (Best){day, k}; fastest = minutes; }
    }
    // A rare direct train is added where the week only offers changes. A faster one
    // would hide the usual journey, so it is left out.
    const Found *rare = &found[days][s];
    if (rare->minutes[0] < INF
        && (!n_best || (best[0].k > 0 && rare->minutes[0] > found[best[0].day][s].minutes[best[0].k]))) {
      memmove(best + 1, best, n_best * sizeof *best);
      best[0] = (Best){days, 0};
      n_best++;
    }
    covered_days[s] = 0;
    if (!n_best) continue;

    // "Limited": not reachable on every day its timetables include.
    for (int d = 0; d < days; d++) {
      int ok = 0;
      for (int b = 0; b < n_best && !ok; b++) {
        const Found *f = &found[best[b].day][s];
        uint32_t feeds = 0;
        for (int j = 0; j <= best[b].k; j++) {
          feeds |= nets[best[b].day].trip_feeds[f->hop[best[b].k][j].trip];
        }
        ok = (feeds & ~nets[d].covered) == 0;
      }
      covered |= (uint32_t)ok << d;
    }
    covered_days[s] = covered;
    double per_day = direct_days ? nearbyint(10.0 * direct / direct_days) / 10 : 0;
    put(&o, first ? "[%d" : ",[%d", s);
    first = 0;
    put(&o, ",%d", (int)nearbyint(per_day));
    put(&o, ",%d", __builtin_popcount(covered) >= 3 && (active & covered) != covered);
    for (int b = 0; b < n_best; b++) {
      const int day = best[b].day, k = best[b].k;
      const Net *n = &nets[day];
      const Found *f = &found[day][s];
      put(&o, ",[%d", f->minutes[k]);
      for (int j = 0; j <= k; j++) {
        const Hop h = f->hop[k][j];
        const int32_t *stops = n->stops + n->pattern_stop[pattern_of(n, h.trip)];
        if (j > 0 && stops[h.board] != h.from) {
          for (int w = pl->walk_of[h.from]; w < pl->walk_of[h.from + 1]; w++) {
            if (pl->walk_to[w] == stops[h.board]) { put(&o, ",%d", -1 - w); break; }
          }
        }
        uint32_t key = ((uint32_t)day * 31 + h.trip) * 2654435761u + h.board * 7919u + h.alight * 104729u;
        int at = key & (table - 1);
        while (slot[at] >= 0 && memcmp(&legs[slot[at]], &(Leg){day, h.trip, h.board, h.alight}, sizeof(Leg))) {
          at = (at + 1) & (table - 1);
        }
        if (slot[at] < 0) {
          if (n_legs == table / 2) { free(legs); free(slot); return -2; }
          if (n_legs == cap) {
            Leg *more = realloc(legs, (cap *= 2) * sizeof *legs);
            if (!more) { free(legs); free(slot); return -1; }
            legs = more;
          }
          legs[n_legs] = (Leg){day, h.trip, h.board, h.alight};
          slot[at] = n_legs++;
        }
        put(&o, ",%d", slot[at]);
      }
      put_text(&o, "]", 1);
    }
    put_text(&o, "]", 1);
  }
  put_text(&o, "],\"legs\":[", 10);
  for (int i = 0; i < n_legs; i++) {
    const Net *n = &nets[legs[i].day];
    const int p = pattern_of(n, legs[i].trip), name = n->trip_name[legs[i].trip];
    const int32_t *stops = n->stops + n->pattern_stop[p];
    const int16_t *times = trip_times(n, p, legs[i].trip);
    put_text(&o, i ? ",[" : "[", i ? 2 : 1);
    put_text(&o, names + name_at[name], name_at[name + 1] - name_at[name]);
    put_text(&o, ",", 1);
    put_clock(&o, times[2 * legs[i].board + 1] + pl->utc_offset[stops[legs[i].board]]);
    put_text(&o, ",", 1);
    put_clock(&o, times[2 * legs[i].alight] + pl->utc_offset[stops[legs[i].alight]]);
    for (int x = legs[i].board; x <= legs[i].alight; x++) put(&o, ",%d", stops[x]);
    put_text(&o, "]", 1);
  }
  put_text(&o, "]", 1);
  free(legs); free(slot);
  return o.at < o.end ? o.at - out : -2;
}
