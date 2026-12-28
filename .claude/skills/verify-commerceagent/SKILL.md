---
name: verify-commerceagent
description: Launch an isolated CommerceAgent instance (Hono API + React web UI) from an empty data dir, drive its real web UI with Playwright, and capture ARIA/screenshot/API evidence. Use when you need to prove a CommerceAgent user-facing change works in the running app (setup, /org, /tasks, /memory, /chat, …), not just in unit tests.
---

# Verify CommerceAgent

The primary surface is the web UI served by `node dist/index.js` (API + static
`web/dist`) on one port. IM channels (Feishu, Telegram, …) are secondary surfaces
that need real bot credentials and are out of scope for this skill.

Every helper lives in `scripts/` and is executable. Run them from the repo root.
Feature recipes live in `features/`; read `features/README.md` before driving.

## Launch

```bash
.claude/skills/verify-commerceagent/scripts/launch.sh            # build + start + seed
.claude/skills/verify-commerceagent/scripts/launch.sh --no-build # reuse current dist/ and web/dist/
```

- Builds with `make build` (skip with `--no-build` only if `dist/` and `web/dist/` match HEAD).
- Picks a free port and starts with `COMMERCEAGENT_DATA_DIR=$TMPDIR/commerceagent-verify/<RUN_ID>/data`,
  so runs never share state with `data/` or with each other. Two runs side by side are fine.
- Ready means `Web server started` is in `server.log` **and** `GET /api/auth/status` answers
  (SQLite migrations have finished at that point).
- Seeds a usable baseline:
  - admin `verifyadmin` with a random password via `POST /api/auth/setup` (the first-admin form's endpoint);
  - **verification scaffolding:** a third-party provider `verify-scaffold (no real model)` with
    base URL `http://127.0.0.1:9` (closed port). Without an enabled provider the AuthGuard
    redirects every page to `/setup/providers`. It also guarantees no real model call succeeds.
- `--no-provider` keeps the admin but skips the provider (to drive `/setup/providers`).
  `--no-admin` leaves the instance empty (to drive `/setup`).
- Prints `RUN_ID=…`, `URL=…`, `RUN_ENV=…`. `run.env` (mode 600) holds PID, PORT, DATA_DIR,
  GIT_HEAD, ARTIFACTS and the admin credentials. Never paste the password into reports.

Teardown is `cleanup.sh` (below).

## Doctor

```bash
.claude/skills/verify-commerceagent/scripts/doctor.sh <RUN_ID>
```

Read-only. Checks that the PID is alive, the port is owned by that PID, the data dir exists,
the API answers, `/` serves the CommerceAgent web title, `git rev-parse HEAD` still equals the HEAD recorded at launch (rebuild and relaunch if not),
and the admin cookie is still valid. Run it first, and again whenever anything looks off.
Do not drive an instance whose doctor fails, and never drive an instance you did not launch
(for example the user's `make dev` on port 3000).

## Drive

```bash
node .claude/skills/verify-commerceagent/scripts/drive.mjs <RUN_ID> <JOURNEY.mjs> [--anonymous] [--headed]
.claude/skills/verify-commerceagent/scripts/api.sh <RUN_ID> GET /api/orgs   # authenticated curl as admin
```

`drive.mjs` loads Playwright from `web/node_modules` (run `npm ci` in `web/` first; Chromium via
`npx playwright install chromium` in `web/` if missing). It logs in as the seeded admin through
`POST /api/auth/login` and calls the journey's default export with
`{ page, run, step, snap, api, expect, log }`:

- `step(label, fn)` records one user action in `steps.log`.
- `snap(name)` writes `<name>.aria.txt` and `<name>.png`.
- `api(method, path, body?)` is an admin JSON call for side-effect checks, logged to `api.log`.

Ready journeys are in `journeys/`; `journeys/org-team.mjs` is the reference shape (two browser
contexts, UI actions, API cross-checks). Use ARIA roles and accessible names; the UI is in Chinese
(`locale: 'zh-CN'`), so names are Chinese strings such as `getByRole('button', { name: '创建团队组织' })`.
Radix selects are `combobox` → click, then `getByRole('option', { name })`; `selectOption` does not work.

Environment notes (macOS dev box): put `/opt/homebrew/bin` first in `PATH`; a hardened-runtime
node (for example the one bundled in Codex.app) refuses the ad-hoc-signed `better-sqlite3`
binary with `ERR_DLOPEN`. Sandboxed shells may block Chromium; run drives unsandboxed.

## Evidence

Artifacts go to `.verify-artifacts/<RUN_ID>/<journey>/` (git-ignored) and survive cleanup:
`steps.log`, numbered `*.aria.txt` + `*.png`, `api.log`, `console-errors.txt`, and on failure
`failure.*` (plus `failure-member.*` for second-context journeys). Cleanup adds `server.log`.

Proof standards:

- Drive the real user path (forms, buttons, routes). Use the API only to _arrange_ preconditions
  that are not the feature under test (say so in a comment) and to _verify_ side effects.
- Snapshot the action and the resulting state, not only the final screen.
- Confirm side effects with a second read: an API `GET`, a second user's view, or a reload.
- Mocks only at existing production boundaries. The scaffold provider is the only stand-in; any
  feature that needs a model reply (chat answers, "AI 智能创建" tasks, memory extraction) cannot be
  proven here. Report it as unverified instead of faking a reply. Real-model runs
  (`npm run test:real-model`) cost money and must not log credentials, endpoints, model names or raw replies.

## Cleanup

```bash
.claude/skills/verify-commerceagent/scripts/cleanup.sh <RUN_ID>
```

Sends SIGTERM to the recorded PID only if it still owns the recorded port (never by process name,
never a broad port kill), waits, copies `server.log` into `.verify-artifacts/<RUN_ID>/`, then removes
`$TMPDIR/commerceagent-verify/<RUN_ID>/`. Evidence is kept. Run it after every run, including failed
iterations. List leftovers with `ls ${TMPDIR:-/tmp}/commerceagent-verify/`.

## Helpers

| Script               | Invocation                                                   | Purpose                                                  |
| -------------------- | ------------------------------------------------------------ | -------------------------------------------------------- |
| `scripts/launch.sh`  | `launch.sh [--no-admin] [--no-provider] [--no-build]`        | isolated instance + baseline seed                        |
| `scripts/doctor.sh`  | `doctor.sh RUN_ID`                                           | read-only health check                                   |
| `scripts/drive.mjs`  | `node drive.mjs RUN_ID JOURNEY.mjs [--anonymous] [--headed]` | Playwright journey runner                                |
| `scripts/api.sh`     | `api.sh RUN_ID METHOD PATH [JSON]`                           | admin-authenticated curl, prints `HTTP <code>` then body |
| `scripts/cleanup.sh` | `cleanup.sh RUN_ID`                                          | stop what launch started, keep evidence                  |
| `scripts/lib.sh`     | sourced                                                      | paths (`RUNS_ROOT`, `ARTIFACTS_ROOT`) and `load_run`     |
