import { expect, test, type Page } from '@playwright/test';

/**
 * Organization UI journey — the maximum subset that can run against the real
 * web bundle.
 *
 * Why the full journey (owner invites → operator redeems → operator chats →
 * owner revokes a tool → operator's next turn loses the tool) is not here:
 *  - Team organizations can only run Agent turns in containers, and the
 *    production server exposes no fake/native agent Runner hook for tests;
 *  - There is no WebSocket event for organization configuration changes, so a
 *    "next turn sees the revoked tool" assertion has no source to wait on.
 * What runs instead: the real organization pages and sidebar, with every
 * `/api/orgs/**` call fulfilled by `page.route` mocks. That covers the UI
 * contract (permission-gated entries, one-time invite code, role save/echo,
 * capability ref validation) without a Provider request.
 */

const HARNESS_PATH = '/tests/e2e/org-harness.html';

const ORG = {
  id: 'org-team',
  name: '示例商家',
  owner_user_id: 'user-owner',
  status: 'active',
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
  is_personal: false,
};

const OWNER_ROLE = {
  id: 'role-owner',
  org_id: ORG.id,
  key: 'owner',
  name: '店长',
  permissions: ['org.manage', 'org.members.manage'],
  capability_grants: ['skill:*', 'mcp:*'],
  version: 1,
  is_builtin: true,
};

const OPERATOR_ROLE = {
  id: 'role-operator',
  org_id: ORG.id,
  key: 'custom-operator',
  name: '运营专员',
  permissions: ['workspace.use', 'agent.use'],
  capability_grants: ['skill:orders'],
  version: 3,
  is_builtin: false,
};

const MEMBERS = [
  {
    org_id: ORG.id,
    user_id: 'user-owner',
    role_id: 'role-owner',
    status: 'active',
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-11-01T00:00:00.000Z',
    username: 'owner',
    display_name: '店主',
    avatar_emoji: null,
    avatar_color: null,
    avatar_url: null,
    user_status: 'active',
    role_key: 'owner',
    role_name: '店长',
  },
  {
    org_id: ORG.id,
    user_id: 'user-operator',
    role_id: 'role-operator',
    status: 'active',
    created_at: '2026-11-02T00:00:00.000Z',
    updated_at: '2026-11-02T00:00:00.000Z',
    username: 'operator',
    display_name: '客服小周',
    avatar_emoji: null,
    avatar_color: null,
    avatar_url: null,
    user_status: 'active',
    role_key: 'custom-operator',
    role_name: '运营专员',
  },
];

interface OrgApiLog {
  invites: Array<Record<string, unknown>>;
  rolePatches: Array<{ url: string; body: Record<string, unknown> }>;
  capabilityPosts: Array<Record<string, unknown>>;
}

async function mockOrgApi(
  page: Page,
  options: { rolePatch?: Record<string, unknown> } = {},
): Promise<OrgApiLog> {
  const log: OrgApiLog = {
    invites: [],
    rolePatches: [],
    capabilityPosts: [],
  };

  await page.route('**/api/orgs/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const json = (body: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });

    if (method === 'GET' && url.pathname.endsWith('/members')) {
      return json({ members: MEMBERS });
    }
    if (method === 'GET' && url.pathname.endsWith('/roles')) {
      return json({ roles: [OPERATOR_ROLE, OWNER_ROLE] });
    }
    if (method === 'POST' && url.pathname.endsWith('/invites')) {
      log.invites.push(request.postDataJSON());
      return json({
        code: 'ORG-INVITE-ONCE',
        expires_at: '2026-11-27T00:00:00.000Z',
      });
    }
    if (method === 'PATCH' && url.pathname.includes('/roles/')) {
      const body = request.postDataJSON() as Record<string, unknown>;
      log.rolePatches.push({ url: url.pathname, body });
      return json({
        role: {
          ...OPERATOR_ROLE,
          version: 4,
          permissions: options.rolePatch?.permissions ?? body.permissions,
        },
      });
    }
    if (method === 'GET' && url.pathname.endsWith('/capabilities')) {
      return json({ capabilities: [] });
    }
    if (method === 'POST' && url.pathname.endsWith('/capabilities')) {
      const body = request.postDataJSON() as Record<string, unknown>;
      log.capabilityPosts.push(body);
      return json({
        capability: {
          id: 'cap-new',
          org_id: ORG.id,
          kind: body.kind,
          ref: body.ref,
          risk: body.risk,
          status: 'active',
        },
        invalidated_runtime_jids: 0,
      });
    }
    return json({ error: 'Not found' }, 404);
  });

  return log;
}

test.describe('organization management UI', () => {
  // The rail renders on desktop widths; the mobile signal lives in the
  // bottom tab bar, which shares `filterNavItems`.
  test.use({ viewport: { width: 1280, height: 900 } });

  test('owner sees organization and agent entries, operator does not', async ({
    page,
  }) => {
    await page.goto(`${HARNESS_PATH}?view=nav&role=owner`);
    await expect(page.getByRole('link', { name: '组织管理' })).toBeVisible();
    await expect(page.getByRole('link', { name: '运营智能体' })).toBeVisible();

    await page.goto(`${HARNESS_PATH}?view=nav&role=operator`);
    await expect(page.getByRole('link', { name: '运营工作台' })).toBeVisible();
    await expect(page.getByRole('link', { name: '组织管理' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '运营智能体' })).toHaveCount(0);
    // The operator still reaches the capability catalogue, which is read-only
    // for them.
    await expect(page.getByRole('link', { name: '运营能力' })).toBeVisible();
  });

  test('owner issues an invite code that is shown only once', async ({
    page,
  }) => {
    const log = await mockOrgApi(page);
    await page.goto(`${HARNESS_PATH}?view=org&role=owner&section=members`);
    await expect(page.getByText('客服小周')).toBeVisible();
    // The owner row exposes no role selector or remove action.
    await expect(page.locator('[aria-label="店主 的岗位"]')).toHaveCount(0);

    await page.getByRole('button', { name: '邀请成员' }).click();
    await page.getByRole('button', { name: '生成邀请码' }).click();
    await expect(page.getByText('ORG-INVITE-ONCE')).toBeVisible();
    await expect(
      page.getByText('邀请码只显示这一次，请在关闭前复制并通过安全渠道发送。'),
    ).toBeVisible();
    expect(log.invites).toEqual([
      { role_id: 'role-operator', expires_in_hours: 24 },
    ]);

    await page.getByRole('button', { name: '我已保存' }).click();
    await page.getByRole('button', { name: '邀请成员' }).click();
    await expect(page.getByText('ORG-INVITE-ONCE')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: '生成邀请码' }),
    ).toBeVisible();
  });

  test('operator lands on the no-permission notice without tabs', async ({
    page,
  }) => {
    await mockOrgApi(page);
    await page.goto(`${HARNESS_PATH}?view=org&role=operator&section=members`);

    await expect(
      page.getByText(
        '你当前是该组织的成员，但岗位没有成员、岗位或能力管理权限。',
      ),
    ).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: '组织管理分区' }),
    ).toHaveCount(0);
    await expect(page.getByRole('button', { name: '邀请成员' })).toHaveCount(0);
  });

  test('role permission save echoes the server canonical value', async ({
    page,
  }) => {
    const log = await mockOrgApi(page, {
      rolePatch: {
        permissions: ['agent.edit', 'agent.use', 'workspace.use', 'usage.view'],
      },
    });
    await page.goto(`${HARNESS_PATH}?view=org&role=owner&section=roles`);
    await expect(page.getByRole('heading', { name: '运营专员' })).toBeVisible();

    const editAgent = page.locator(
      '[role="checkbox"][aria-label="编辑智能体"]',
    );
    await expect(editAgent).toHaveAttribute('aria-checked', 'false');
    await editAgent.click();
    await page.getByRole('button', { name: '保存岗位' }).click();

    await expect(
      page.locator('[role="checkbox"][aria-label="查看用量数据"]'),
    ).toHaveAttribute('aria-checked', 'true');
    expect(log.rolePatches).toHaveLength(1);
    expect(log.rolePatches[0].url).toBe(
      '/api/orgs/org-team/roles/role-operator',
    );
    expect(log.rolePatches[0].body.permissions).toContain('agent.edit');
  });

  test('capability form rejects wildcards and registers an exact tool ref', async ({
    page,
  }) => {
    const log = await mockOrgApi(page);
    await page.goto(`${HARNESS_PATH}?view=org&role=owner&section=capabilities`);

    const ref = page.locator('#org-capability-ref');
    await ref.fill('skill:*');
    await expect(page.locator('#org-capability-ref-error')).toContainText(
      '通配符只用于岗位授予',
    );
    await expect(page.getByRole('button', { name: '登记' })).toBeDisabled();

    await ref.fill('mcp:user:orders#refund');
    await expect(page.getByText('识别为 MCP 工具 · 工具 refund')).toBeVisible();
    await page.getByRole('button', { name: '登记' }).click();

    await expect.poll(() => log.capabilityPosts.length).toBeGreaterThan(0);
    expect(log.capabilityPosts[0]).toEqual({
      kind: 'mcp_tool',
      ref: 'mcp:user:orders#refund',
      risk: 'read',
    });
    await expect(page.getByText('mcp:user:orders#refund')).toBeVisible();
  });
});
