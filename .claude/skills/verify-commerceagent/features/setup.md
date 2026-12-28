# First-run setup

A fresh instance asks for the first admin account, then forces Claude provider setup before any
other page is reachable; afterwards users sign in through `/login`.

## Sub-features

- `setup-admin` creates the first admin on `/setup`.
- `setup-provider-gate` redirects every page to `/setup/providers` until an enabled provider exists.
- `setup-provider-third-party` saves a third-party provider (base URL + token).
- `login` signs in an existing user on `/login`.

## How to get to it (user POV)

- Open any URL on an empty instance: it redirects to `/setup`.
- After the admin exists but before a provider exists, any page redirects to `/setup/providers`.
- `/login` from the logged-out state (also linked from `/register` as "去注册").

## Driving it with drive.mjs

Preconditions:

- `setup-admin`: launch with `--no-admin` and drive with `--anonymous`.
- `setup-provider-*`: launch with `--no-provider`.
- `login`: default baseline and `--anonymous`, plus a user whose `must_change_password` is false.

- **First admin.** On `/setup`, fill `getByPlaceholder('3-32 位字母、数字或下划线')`, `getByPlaceholder('至少 8 位')`
  and `getByPlaceholder('再次输入密码')`, then click the submit button. Labels have no `htmlFor`, so
  use placeholders, not `getByLabel`. Proof: the browser lands on `/setup/providers` and
  `GET /api/auth/status` returns `{"initialized":true}`.
- **Provider gate.** Navigate to `/chat`. URL becomes `/setup/providers`. `GET /api/auth/me` has
  `setupStatus.needsSetup: true`.
- **Third-party provider.** Choose `第三方渠道`, fill the base URL and `getByPlaceholder('输入第三方网关 Token')`,
  then save with `保存全局默认并进入后台`. Use base URL `http://127.0.0.1:9`, never a real endpoint.
  Proof: the browser leaves `/setup/providers`, and `GET /api/auth/me` shows `needsSetup: false`.
- **Login.** On `/login`, fill `textbox "用户名"` and `textbox "密码"`, click `button "登录"`.
  Proof: the URL leaves `/login` and the `navigation` shows `运营工作台`. `journeys/org-team.mjs` step 5 drives this.

## Gotchas

- The launch default already seeds the provider through the API, so `setup-provider-*` needs `--no-provider`.
- `官方渠道` needs a real OAuth/API key. Do not drive it with real credentials in verification.
- Users created from `/users` (or `POST /api/admin/users`) default to `must_change_password: true`
  and are pinned on `/settings` after login.
