// Feature: features/org-team.md
// Admin creates a team org on /org, issues a one-time invite in the UI, then a
// second account logs in through the /login form and redeems the code on /org.
// Proof: both sides of the membership are visible in the UI and in the API.
import crypto from 'node:crypto';
import fs from 'node:fs';

export default async function ({ page, run, step, snap, api, expect, log }) {
  const orgName = `verify-org-${crypto.randomBytes(3).toString('hex')}`;
  const member = {
    username: `vmember${crypto.randomBytes(3).toString('hex')}`,
    password: `Verify-${crypto.randomBytes(6).toString('hex')}-Aa1`,
  };
  let code = '';
  let orgId = '';

  await step('admin opens /org (personal org)', async () => {
    await page.goto('/org');
    await expect(
      page.getByRole('heading', { name: '个人组织', level: 1 }),
    ).toBeVisible();
    await snap('01-personal-org');
  });

  await step(`admin creates team org "${orgName}"`, async () => {
    await page.getByRole('textbox', { name: '组织名称' }).fill(orgName);
    await page.getByRole('button', { name: '创建团队组织' }).click();
    await expect(
      page.getByRole('heading', { name: orgName, level: 1 }),
    ).toBeVisible();
    await snap('02-team-org-created');
    const { json } = await api('GET', '/api/orgs');
    const org = json.orgs.find((o) => o.name === orgName);
    if (!org) throw new Error('created org missing from GET /api/orgs');
    orgId = org.id;
  });

  await step('admin generates a one-time invite code', async () => {
    await page.getByRole('button', { name: '邀请成员' }).click();
    const dialog = page.getByRole('dialog', { name: '邀请成员' });
    await expect(
      dialog.getByRole('combobox', { name: '邀请岗位' }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: '生成邀请码' }).click();
    await expect(page.getByText(/org-[A-Za-z0-9_-]{8,}/).first()).toBeVisible();
    code = (
      await page
        .getByText(/org-[A-Za-z0-9_-]{8,}/)
        .first()
        .innerText()
    ).match(/org-[A-Za-z0-9_-]+/)[0];
    log(`  invite code issued (${code.length} chars)`);
    await snap('03-invite-generated');
  });

  // Arrange only: a second account to receive the invite, created through the
  // admin user-management API that /users uses; not the feature under test.
  // must_change_password defaults to true there, which pins the user on /settings.
  await step(
    `arrange: admin creates member account ${member.username}`,
    async () => {
      const res = await api('POST', '/api/admin/users', {
        ...member,
        role: 'member',
        must_change_password: false,
      });
      if (res.status >= 300)
        throw new Error(`member creation failed: HTTP ${res.status}`);
    },
  );

  const memberCtx = await page
    .context()
    .browser()
    .newContext({ baseURL: run.URL, locale: 'zh-CN' });
  const mp = await memberCtx.newPage();
  const msnap = async (name) => {
    await mp.screenshot({
      path: `${run.ARTIFACTS}/org-team/${name}.png`,
      fullPage: true,
    });
    fs.writeFileSync(
      `${run.ARTIFACTS}/org-team/${name}.aria.txt`,
      `${mp.url()}\n${await mp.locator('body').ariaSnapshot()}\n`,
    );
    log(`  snap ${name} @ ${mp.url()}`);
  };
  try {
    await step('member logs in through the /login form', async () => {
      await mp.goto('/login');
      await mp.getByRole('textbox', { name: '用户名' }).fill(member.username);
      await mp.getByRole('textbox', { name: '密码' }).fill(member.password);
      await mp.getByRole('button', { name: '登录' }).click();
      await mp.waitForURL((u) => !u.pathname.startsWith('/login'));
      await expect(
        mp.getByRole('navigation').getByText('运营工作台'),
      ).toBeVisible();
      await msnap('04-member-logged-in');
    });

    await step('member redeems the invite on /org', async () => {
      await mp.goto('/org');
      await mp.getByRole('textbox', { name: '组织邀请码' }).fill(code);
      await mp.getByRole('button', { name: '兑换' }).click();
      await expect(
        mp.getByRole('heading', { name: orgName, level: 1 }),
      ).toBeVisible();
      await msnap('05-member-joined');
    });
  } catch (error) {
    await msnap('failure-member').catch(() => {});
    throw error;
  } finally {
    await memberCtx.close();
  }

  await step('admin sees the member in the members list', async () => {
    await page.reload();
    await expect(page.getByText(`@${member.username}`)).toBeVisible();
    await snap('06-admin-sees-member');
    const { json } = await api('GET', `/api/orgs/${orgId}/members`);
    const names = JSON.stringify(json);
    if (!names.includes(member.username))
      throw new Error('member missing from GET /api/orgs/:orgId/members');
  });
}
