#!/usr/bin/env bash
# Stop the instance this run started and delete its scratch data.
# Evidence in .verify-artifacts/RUN_ID/ is kept. Usage: cleanup.sh RUN_ID
. "$(dirname "$0")/lib.sh"
load_run "${1:-}"
owner="$(lsof -ti:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
if [ "$owner" = "$PID" ]; then
  kill "$PID"
  for _ in $(seq 1 20); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
  kill -0 "$PID" 2>/dev/null && { echo "pid $PID ignored SIGTERM; not escalating" >&2; exit 1; }
elif [ -n "$owner" ]; then
  echo "port $PORT is owned by pid $owner, not this run's $PID; refusing to kill" >&2; exit 1
fi
cp "$RUN_DIR/server.log" "$ARTIFACTS/server.log" 2>/dev/null || true
rm -rf "$RUN_DIR"
echo "stopped $RUN_ID; evidence kept in $ARTIFACTS"
