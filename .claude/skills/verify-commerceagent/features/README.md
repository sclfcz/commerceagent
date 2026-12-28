# CommerceAgent verification map

This directory is the maintained source for verifying CommerceAgent's user-facing web behavior.
Read this index before driving, then use the matching feature file as the recipe.

## Baseline preconditions

- Launch with `scripts/launch.sh` (default flags). It uses a disposable
  `COMMERCEAGENT_DATA_DIR` under `$TMPDIR/commerceagent-verify/<RUN_ID>/` and a free port.
- Baseline state: one admin `verifyadmin` (credentials in `run.env`), the scaffold provider
  `verify-scaffold (no real model)` pointing at a closed port, the admin's personal org,
  and the auto-created `verifyadmin Home` workspace. No team orgs, tasks, memories or channels.
- `scripts/doctor.sh <RUN_ID>` passes, including the HEAD check (HEAD unchanged since launch).
- Never drive an instance that this verification run did not launch.

## Driving conventions

- Run journeys with `node scripts/drive.mjs <RUN_ID> journeys/<name>.mjs`.
- Prefer ARIA roles and accessible names (Chinese UI strings) over CSS or position.
- Radix selects: click the `combobox`, then click `getByRole('option', { name })`.
- Use unique names per run (random suffix) so a journey can run twice on one instance.
- The API may arrange preconditions that are not the feature under test; mark it `arrange:` in the step label.

## Proof and skip reporting

- Capture the action and the resulting state: numbered snaps before and after each mutation.
- Every mutation gets a second view: an API `GET`, another user's browser, or a reload.
- Record the feature file and entry point with the evidence directory.
- Anything that needs a model reply is unverifiable on the scaffold provider. Report it as skipped with that reason.
- Do not report an entry point as verified through a different one.

## Feature entry contract

Each feature file has an H1, one paragraph of user-visible behavior, then exactly these H2s in order:
`Sub-features`, `How to get to it (user POV)`, `Driving it with drive.mjs` (starts with `Preconditions:`), `Gotchas`.

## Features

- [First-run setup](./setup.md): first admin, provider setup gate, login.
- [Team org and member invites](./org-team.md): create team org, invite, redeem, member list. Journey: `journeys/org-team.mjs` (proven).
- [Workspace Memory](./memory.md): create, browse and search workspace memories.
- [Scheduled tasks](./tasks.md): create a manual task, pause/resume, trash.
- [Workbench chat](./chat.md): workspaces, sessions, sending a message.
