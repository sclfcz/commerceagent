#!/usr/bin/env bash
# Authenticated API call as the seeded admin. Prints body, then "HTTP <code>"
# on stderr. Usage: api.sh RUN_ID METHOD PATH [JSON_BODY]
. "$(dirname "$0")/lib.sh"
load_run "${1:-}"
METHOD="${2:?method}"; P="${3:?path}"; BODY="${4:-}"
args=(-s -b "$RUN_DIR/cookies.txt" -c "$RUN_DIR/cookies.txt" -X "$METHOD" -w '\n%{http_code}')
[ -n "$BODY" ] && args+=(-H 'Content-Type: application/json' -d "$BODY")
out="$(curl "${args[@]}" "$URL$P")"
echo "${out%$'\n'*}"
echo "HTTP ${out##*$'\n'}" >&2
