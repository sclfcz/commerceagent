#!/usr/bin/env bash
# Start an isolated CommerceAgent instance for verification.
# Usage: launch.sh [--no-admin] [--no-provider] [--no-build]
#   --no-admin     leave the instance uninitialized (to drive the /setup page)
#   --no-provider  seed the admin but no Claude provider (to drive /setup/providers)
#   --no-build  skip `make build` (only when dist/ and web/dist/ are current)
# Prints RUN_ID, URL and the run.env path. Ready = "Web server started" in
# the log AND /api/auth/status answers, i.e. the SQLite schema is migrated.
. "$(dirname "$0")/lib.sh"
SEED_ADMIN=1; SEED_PROVIDER=1; BUILD=1
for arg in "$@"; do
  case "$arg" in
    --no-admin) SEED_ADMIN=0; SEED_PROVIDER=0 ;;
    --no-provider) SEED_PROVIDER=0 ;;
    --no-build) BUILD=0 ;;
    *) echo "unknown flag: $arg" >&2; exit 2 ;;
  esac
done
cd "$REPO_ROOT"
if [ "$BUILD" = 1 ]; then
  echo "building (make build)..." >&2
  make build >/dev/null
fi
[ -f dist/index.js ] && [ -f web/dist/index.html ] || { echo "dist/ or web/dist/ missing; run make build" >&2; exit 1; }

RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
DIR="$(run_dir "$RUN_ID")"
mkdir -p "$DIR/data" "$ARTIFACTS_ROOT/$RUN_ID"
PORT="$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
URL="http://127.0.0.1:$PORT"

COMMERCEAGENT_DATA_DIR="$DIR/data" WEB_PORT="$PORT" NODE_ENV=production \
  nohup node dist/index.js >"$DIR/server.log" 2>&1 &
PID=$!
cat >"$DIR/run.env" <<ENV
RUN_ID=$RUN_ID
RUN_DIR=$DIR
DATA_DIR=$DIR/data
PORT=$PORT
URL=$URL
PID=$PID
GIT_HEAD=$(git rev-parse HEAD)
ARTIFACTS=$ARTIFACTS_ROOT/$RUN_ID
ENV

ready=0
for _ in $(seq 1 60); do
  if ! kill -0 "$PID" 2>/dev/null; then
    echo "server exited during startup; see $DIR/server.log" >&2; tail -20 "$DIR/server.log" >&2; exit 1
  fi
  if grep -q "Web server started" "$DIR/server.log" 2>/dev/null &&
     curl -sf "$URL/api/auth/status" >/dev/null; then ready=1; break; fi
  sleep 1
done
[ "$ready" = 1 ] || { echo "not ready after 60s; see $DIR/server.log" >&2; exit 1; }

if [ "$SEED_ADMIN" = 1 ]; then
  ADMIN_USER="verifyadmin"
  ADMIN_PASS="Verify-$(openssl rand -hex 6)-Aa1"
  curl -sf -c "$DIR/cookies.txt" -H 'Content-Type: application/json' \
    -d "{\"username\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASS\"}" \
    "$URL/api/auth/setup" >/dev/null || { echo "admin setup failed" >&2; exit 1; }
  { echo "ADMIN_USER=$ADMIN_USER"; echo "ADMIN_PASS=$ADMIN_PASS"; } >>"$DIR/run.env"
fi
if [ "$SEED_PROVIDER" = 1 ]; then
  # VERIFICATION SCAFFOLDING: a third-party provider pointing at the closed
  # discard port 127.0.0.1:9. It clears the AuthGuard needsSetup gate so every
  # admin page is reachable, and guarantees no real model request can succeed.
  curl -sf -b "$DIR/cookies.txt" -H 'Content-Type: application/json' \
    -d '{"name":"verify-scaffold (no real model)","type":"third_party","anthropicBaseUrl":"http://127.0.0.1:9","anthropicAuthToken":"verify-placeholder-token","anthropicModel":"verify-placeholder-model","enabled":true}' \
    "$URL/api/config/claude/providers" >/dev/null || { echo "provider scaffolding failed" >&2; exit 1; }
  echo "SCAFFOLD_PROVIDER=1" >>"$DIR/run.env"
fi
chmod 600 "$DIR/run.env"
echo "RUN_ID=$RUN_ID"
echo "URL=$URL"
echo "RUN_ENV=$DIR/run.env"
