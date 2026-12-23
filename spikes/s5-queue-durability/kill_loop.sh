#!/usr/bin/env bash
# Spike S5 kill-loop: the real data layer (drift on a SQLite file, media files, upload engine) against the real
# API, Postgres and Garage, SIGKILLed at random moments. Needs `pnpm infra:up` (Docker) and `flutter pub get`.
#   bash spikes/s5-queue-durability/kill_loop.sh [iterations=200] [workdir]
# Prints the integrity report and exits 1 on any lost capture, orphan, duplicate or unfinished upload.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ITERATIONS="${1:-200}"
WORK="${2:-$(mktemp -d -t s5-XXXXXX)}"
MIN_MS="${S5_MIN_MS:-200}"
MAX_MS="${S5_MAX_MS:-3000}"
# shellcheck disable=SC1091
source "$ROOT/scripts/dev-env.sh" >/dev/null
cd "$ROOT/spikes/s5-queue-durability"
# Build once so each start is fast and a kill never lands in the compiler. `dart build cli` (not
# `dart compile exe`) because sqlite3 ships its native library through a build hook.
dart build cli --target=bin/driver.dart --output="$WORK/build" >/dev/null
DRIVER="$WORK/build/bundle/bin/driver"
[ -x "$DRIVER" ] || { echo "build did not produce $DRIVER" >&2; exit 1; }

PORT="${S5_PORT:-3998}"
(cd "$ROOT/services/api" && PORT="$PORT" exec node ../../apps/mobile/tool/test_api_server.ts) > "$WORK/api.log" 2>&1 &
API_PID=$!
trap 'kill "$API_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 90); do grep -q '^READY' "$WORK/api.log" && break; sleep 1; done
grep -q '^READY' "$WORK/api.log" || { echo "API did not start" >&2; cat "$WORK/api.log" >&2; exit 1; }
API="http://127.0.0.1:$PORT"
EMAIL="s5-$(date +%s)@example.test"
PASSWORD="correct-horse-battery"
curl -fsS -X POST "$API/__test/users" -H 'content-type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"name\":\"S5\",\"password\":\"$PASSWORD\"}" >/dev/null

DEVICE="$WORK/device"
started=0
for i in $(seq 1 "$ITERATIONS"); do
  "$DRIVER" loop "$DEVICE" "$API" "$EMAIL" "$PASSWORD" >> "$WORK/driver.log" 2>&1 &
  pid=$!
  delay_ms=$(( MIN_MS + RANDOM % (MAX_MS - MIN_MS) ))
  sleep "$(printf '%d.%03d' $((delay_ms / 1000)) $((delay_ms % 1000)))"
  kill -9 "$pid" 2>/dev/null && started=$((started + 1)) || echo "iteration $i: driver had already exited" >> "$WORK/driver.log"
  wait "$pid" 2>/dev/null || true
done
echo "killed $started of $ITERATIONS runs; committed captures: $(grep -c '^committed' "$DEVICE/journal.log" || true)"
"$DRIVER" drain "$DEVICE" "$API" "$EMAIL" "$PASSWORD" | tee "$WORK/drain.json"
"$DRIVER" check "$DEVICE" "$API" "$EMAIL" "$PASSWORD" | tee "$WORK/report.json"
