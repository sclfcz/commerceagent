# Team org and member invites

An admin turns their personal org into team management by creating a team org, issues a one-time
invite code bound to a role, and another account redeems it to become a member; the owner then sees
the member listed.

## Sub-features

- `org-personal` shows `个人组织` with a create form for users without a team org.
- `org-create` creates a team org; the creator becomes `店长`.
- `org-invite` issues a one-time code with role (`邀请岗位`) and TTL (`邀请码有效期`).
- `org-redeem` lets another account join by code on `/org`.
- `org-members` lists members in `/org/members`.
- `org-switch` switches the current org with `combobox "切换当前组织"`.

## How to get to it (user POV)

- Sidebar `组织管理` (`/org`). It is shown only with `org.members.manage` or `org.manage`; the route itself is open, so members can still open `/org` to redeem.
- Sections inside a team org: `navigation "组织管理分区"` → `成员` / `岗位` / `能力`.

## Driving it with drive.mjs

Preconditions:

- Default baseline. The journey creates its own uniquely named org and member account.

Run `node .claude/skills/verify-commerceagent/scripts/drive.mjs <RUN_ID> .claude/skills/verify-commerceagent/journeys/org-team.mjs`.

- **Personal org.** `/org` shows `heading "个人组织"` (snap `01`).
- **Create.** Fill `textbox "组织名称"`, click `button "创建团队组织"`. The h1 becomes the org name and the URL becomes `/org/members` (snap `02`). `GET /api/orgs` contains it.
- **Invite.** Click `button "邀请成员"`; `dialog "邀请成员"` has `combobox "邀请岗位"` (default `租户管理员`) and `combobox "邀请码有效期"` (default `24 小时`). Click `生成邀请码`; a code matching `org-…` appears (snap `03`).
- **Arrange member.** `POST /api/admin/users` with `must_change_password: false` (arrange only).
- **Redeem.** In a second browser context, log in through `/login`, open `/org`, fill `textbox "组织邀请码"`, click `button "兑换"`. The member's h1 becomes the org name (snaps `04`, `05`).
- **Proof.** The admin reloads `/org/members` and sees `@<member>` (snap `06`); `GET /api/orgs/:orgId/members` contains the member.

## Gotchas

- After creation the page still shows the _current_ org. When re-entering `/org` later, pick the team org with the Radix `combobox "切换当前组织"` → `option`, or `邀请成员` is absent.
- The invite code is shown once. Read it from the page right after generating.
- A failed member step writes `failure-member.*`; `failure.*` is always the admin page.
