#!/bin/bash
# Recompute one-rail-away data into the IDLE slot, then publish it with one
# atomic symlink flip. The live site keeps serving the old slot for the whole
# run, so a recompute never shows torn or half-written data, and a failed run
# leaves the previous data set untouched.
#
# The API reads its JSON from disk on every request and follows
# /app/data/out -> out-a|out-b, so publishing needs NO container restart.
#
# Run weekly via cron; safe to run by hand any time.
#
# Usage: run-trains-pipeline.sh [fetch|build|compute]
#   fetch    (default) full run: download feeds, build graph, compute
#   build    skip download; reuses data/raw/ from the previous run
#   compute  skip download and graph build; reuses data/raw/ and data/graph/
# Stage skipping works because the repo is bind-mounted at /app and only
# data/out is slot-mounted - raw feeds and the built graph persist across runs.
set -euo pipefail

STAGE="${1:-fetch}"
case "$STAGE" in
  fetch|build|compute) ;;
  *) echo "usage: $0 [fetch|build|compute]" >&2; exit 2 ;;
esac

LOG=/home/aaron/logs/trains-pipeline.log
DATA=/home/aaron/docker/trains-data
MIN_STARTS=100   # sanity floor: refuse to publish an obviously broken run

mkdir -p /home/aaron/logs
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 5000000 ] && mv "$LOG" "$LOG.1"

# Under cron append silently to the log; at a terminal stream AND log.
if [ -t 1 ]; then
  exec > >(tee -a "$LOG") 2>&1
else
  exec >> "$LOG" 2>&1
fi

# Never allow two runs to race for the same idle slot (double-launch incident
# 2026-07-17: two runs 19s apart both built into out-a).
exec 9>/home/aaron/logs/trains-pipeline.lock
flock -n 9 || { echo "ABORT: another pipeline run is already active"; exit 1; }

echo "=== pipeline run started $(date -Is) (stage: $STAGE) ==="
cd /home/aaron/docker

active=$(readlink "$DATA/out")
if [ "$active" = "out-a" ]; then next=out-b; else next=out-a; fi
echo "live slot: $active  ->  building into: $next"

rm -rf "${DATA:?}/${next:?}"
mkdir -p "$DATA/$next"

# Writes ONLY into the idle slot (bind-mounted over /app/data/out). The
# fetch stage uses the image's default CMD; later stages override the
# command with the same nice/ionice + uv invocation minus earlier stages.
# The explicit failure branch matters: under `set -e` a failing compose run
# would otherwise kill the script with NO log line at all (2026-07-17: three
# runs died silently on a fatal build validation and looked like crashes).
case "$STAGE" in
  fetch)
    docker compose run --rm -v "$DATA/$next:/app/data/out" trains-pipeline
    ;;
  build)
    docker compose run --rm -v "$DATA/$next:/app/data/out" trains-pipeline \
      sh -c "nice -n 19 ionice -c 3 sh -c 'uv sync --frozen --no-dev && uv run --frozen --no-dev ose build && uv run --frozen --no-dev ose compute'"
    ;;
  compute)
    docker compose run --rm -v "$DATA/$next:/app/data/out" trains-pipeline \
      sh -c "nice -n 19 ionice -c 3 sh -c 'uv sync --frozen --no-dev && uv run --frozen --no-dev ose compute'"
    ;;
esac || { echo "ABORT: pipeline container failed (stage $STAGE). Keeping $active live."; exit 1; }

test -s "$DATA/$next/stations.json" || { echo "ABORT: no stations.json"; exit 1; }
test -s "$DATA/$next/timetable.bin" || { echo "ABORT: no timetable.bin"; exit 1; }
starts() {  # stations with at least one journey
  python3 -c 'import json, sys; print(sum(s["has_reach"] for s in json.load(open(sys.argv[1]))["stations"]))' "$1/stations.json"
}
n=$(starts "$DATA/$next")
if [ "$n" -lt "$MIN_STARTS" ]; then
  echo "ABORT: only $n stations with journeys (floor $MIN_STARTS). Keeping $active live."
  exit 1
fi
# A feed that silently vanished shrinks the set; ALLOW_SHRINK=1 publishes anyway.
live=$(starts "$DATA/$active" 2>/dev/null || echo 0)
if [ "$((n * 100))" -lt "$((live * 80))" ] && [ "${ALLOW_SHRINK:-0}" != 1 ]; then
  echo "ABORT: $n stations with journeys, live has $live (under 80%). Keeping $active live. ALLOW_SHRINK=1 overrides."
  exit 1
fi

# The total can look fine while one country lost its trains (NL, 2026-12).
python3 - "$DATA/$active/stations.json" "$DATA/$next/stations.json" <<'PY' || true
import json, sys
from collections import Counter
old, new = (Counter(s["country"] for s in json.load(open(p))["stations"]) for p in sys.argv[1:])
for country, count in sorted(old.items()):
    if count >= 10 and new[country] < 0.7 * count:
        print(f"WARNING: {country} fell from {count} to {new[country]} stations. Check its feed.")
PY

# Atomic publish: rename(2) swaps the symlink in a single syscall. No window
# exists in which /app/data/out is missing or points at a partial data set.
ln -sfnT "$next" "$DATA/out.tmp"
mv -fT "$DATA/out.tmp" "$DATA/out"

echo "PUBLISHED: out -> $next  ($n stations with journeys)"
echo "=== pipeline run finished OK $(date -Is) ==="
