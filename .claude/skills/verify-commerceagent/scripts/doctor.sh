#!/usr/bin/env bash
# Read-only: is this run's instance worth driving? Exit 0 only if all pass.
# Usage: doctor.sh RUN_ID
. "$(dirname "$0")/lib.sh"
load_run "${1:-}"
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
check "process $PID alive" "kill -0 $PID 2>/dev/null"
check "port $PORT owned by pid $PID" "[ \"\$(lsof -ti:$PORT -sTCP:LISTEN 2>/dev/null)\" = '$PID' ]"
check "data dir is the run's scratch dir" "[ -f '$DATA_DIR/db/messages.db' ]"
check "api answers" "curl -sf '$URL/api/auth/status' >/dev/null"
check "web UI served" "curl -sf '$URL/' | grep -q '<title>CommerceAgent</title>'"
check "HEAD unchanged since launch ($GIT_HEAD)" "[ \"\$(git -C '$REPO_ROOT' rev-parse HEAD)\" = '$GIT_HEAD' ]"
if [ -n "${ADMIN_USER:-}" ]; then
  check "admin session valid" "curl -sf -b '$RUN_DIR/cookies.txt' '$URL/api/auth/me' | grep -q '\"username\":\"$ADMIN_USER\"'"
fi
exit $fail
