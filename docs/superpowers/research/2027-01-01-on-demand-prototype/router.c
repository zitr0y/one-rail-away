// Range RAPTOR over one day: for one origin, the fastest journey to every station with
// at most 1, 2 and 3 trains, over all departures, plus how many departures are useful.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#define K 3
#define INF 32000
typedef struct {
  int32_t ns, np;            // stations, patterns (trains with the same stops that never overtake)
  const int32_t *pstop0, *pstops, *ptrip0, *ptime0;  // per pattern: first stop, first trip, first time
  const int16_t *times;      // trip-major: arr, dep per stop
  const int32_t *sp0, *sp, *sppos;                   // station -> patterns and position in them
  const int32_t *fp0, *fp, *fpmin;                   // station -> footpaths
} Net;
typedef struct { int32_t trip, board, alight; int32_t from; } Hop; // from: station left on foot or by train
typedef struct { int16_t dur[K]; int16_t useful[K]; Hop hop[K][K]; } Result;

int route(const Net *n, int origin, int transfer, Result *out) {
  int ns = n->ns, np = n->np;
  int16_t *tau = malloc(sizeof(int16_t) * ns * (K + 1)), *ready = malloc(sizeof(int16_t) * ns * (K + 1));
  int32_t *rfrom = malloc(4 * ns * (K + 1));
  Hop *par = malloc(sizeof(Hop) * ns * (K + 1));
  int *mark = malloc(4 * ns), *next = malloc(4 * ns), *start = malloc(4 * np), *queue = malloc(4 * np);
  uint8_t *in = calloc(ns, 1);
  for (int i = 0; i < ns * (K + 1); i++) tau[i] = ready[i] = INF;
  for (int p = 0; p < np; p++) start[p] = -1;
  for (int s = 0; s < ns; s++) for (int k = 0; k < K; k++) { out[s].dur[k] = INF; out[s].useful[k] = 0; }
  uint8_t dep[2880] = {0};
  for (int i = n->sp0[origin]; i < n->sp0[origin + 1]; i++) {
    int p = n->sp[i], len = n->pstop0[p + 1] - n->pstop0[p], pos = n->sppos[i];
    if (pos == len - 1) continue;
    for (int t = n->ptrip0[p]; t < n->ptrip0[p + 1]; t++) {
      int d = n->times[n->ptime0[p] + 2 * ((t - n->ptrip0[p]) * len + pos) + 1];
      if (d >= 0 && d < 2880) dep[d] = 1;
    }
  }
  int runs = 0;
  for (int t0 = 2879; t0 >= 0; t0--) if (dep[t0]) {
    runs++;
    ready[origin] = t0; rfrom[origin] = origin;
    int nm = 1; mark[0] = origin;
    for (int k = 1; k <= K && nm; k++) {
      int16_t *rd = ready + (k - 1) * ns, *ta = tau + k * ns;
      int nq = 0, nn = 0;
      for (int m = 0; m < nm; m++) for (int i = n->sp0[mark[m]]; i < n->sp0[mark[m] + 1]; i++) {
        int p = n->sp[i], pos = n->sppos[i];
        if (start[p] < 0) { start[p] = pos; queue[nq++] = p; } else if (pos < start[p]) start[p] = pos;
      }
      for (int q = 0; q < nq; q++) {
        int p = queue[q], len = n->pstop0[p + 1] - n->pstop0[p], nt = n->ptrip0[p + 1] - n->ptrip0[p];
        const int32_t *st = n->pstops + n->pstop0[p];
        const int16_t *tm = n->times + n->ptime0[p];
        int cur = nt, board = -1;
        for (int i = start[p]; i < len; i++) {
          int s = st[i];
          if (cur < nt) {
            int a = tm[2 * (cur * len + i)];
            if (a < ta[s] && s != origin) {
              for (int j = k; j <= K; j++) if (a < tau[j * ns + s]) tau[j * ns + s] = a;
              par[k * ns + s] = (Hop){n->ptrip0[p] + cur, board, i, rfrom[(k - 1) * ns + st[board]]};
              if (!in[s]) { in[s] = 1; next[nn++] = s; }
            }
          }
          if (rd[s] < INF) {  // the earliest train that can still be caught here
            int c = cur;
            while (c > 0 && tm[2 * ((c - 1) * len + i) + 1] >= rd[s]) c--;
            if (c < cur) { cur = c; board = i; }
          }
        }
        start[p] = -1;
      }
      for (int m = 0; m < nn; m++) {
        int s = next[m]; in[s] = 0;
        int a = ta[s], dur = a - t0;
        out[s].useful[k - 1]++;
        if (dur < out[s].dur[k - 1]) {
          out[s].dur[k - 1] = dur;
          int x = s;
          for (int j = k; j > 0; j--) { Hop h = par[j * ns + x]; out[s].hop[k - 1][j - 1] = h; x = h.from; }
        }
      }
      // Changing trains takes `transfer` minutes, or the walk to a station nearby.
      int walked = nn; int16_t *rn = ready + k * ns; int32_t *rf = rfrom + k * ns;
      for (int m = 0; m < nn; m++) { int s = next[m]; if (ta[s] + transfer < rn[s]) { rn[s] = ta[s] + transfer; rf[s] = s; in[s] = 1; } }
      for (int m = 0; m < nn; m++) { int s = next[m];
        for (int i = n->fp0[s]; i < n->fp0[s + 1]; i++) { int b = n->fp[i], a = ta[s] + n->fpmin[i];
          if (a < rn[b]) { rn[b] = a; rf[b] = s; if (!in[b]) { in[b] = 1; next[walked++] = b; } } } }
      nm = 0;
      for (int m = 0; m < walked; m++) { if (in[next[m]]) { in[next[m]] = 0; mark[nm++] = next[m]; } }
    }
  }
  free(tau); free(ready); free(rfrom); free(par); free(mark); free(next); free(start); free(queue); free(in);
  return runs;
}
