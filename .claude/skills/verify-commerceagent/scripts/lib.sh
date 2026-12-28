#!/usr/bin/env bash
# Shared paths for verify-commerceagent helpers. Sourced, not executed.
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
RUNS_ROOT="${TMPDIR:-/tmp}/commerceagent-verify"
ARTIFACTS_ROOT="$REPO_ROOT/.verify-artifacts"
# Native modules (better-sqlite3, rolldown) refuse to load under the
# hardened node bundled with Codex.app; prefer Homebrew's node.
if [ -x /opt/homebrew/bin/node ]; then export PATH="/opt/homebrew/bin:$PATH"; fi

run_dir() { echo "$RUNS_ROOT/$1"; }

load_run() {
  local id="${1:-${VERIFY_RUN_ID:-}}"
  if [ -z "$id" ]; then echo "usage: pass RUN_ID or set VERIFY_RUN_ID" >&2; exit 2; fi
  local env="$(run_dir "$id")/run.env"
  if [ ! -f "$env" ]; then echo "no such run: $id ($env missing)" >&2; exit 2; fi
  # shellcheck disable=SC1090
  . "$env"
}
