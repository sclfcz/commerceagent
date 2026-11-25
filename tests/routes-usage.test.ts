import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(
  path.join(os.tmpdir(), 'commerceagent-routes-usage-'),
);
const store = path.join(tmp, 'db');
const groups = path.join(tmp, 'groups');
fs.mkdirSync(store, { recursive: true });
fs.mkdirSync(groups, { recursive: true });

vi.mock('../src/config.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  STORE_DIR: store,
  GROUPS_DIR: groups,
}));

vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../src/runtime-config.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getSystemSettings: () => ({ billingEnabled: true }),
}));

vi.mock('../src/middleware/auth.js', () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set('user', {
      id: process.env.USAGE_TEST_USER || 'user-a',
      username: process.env.USAGE_TEST_USER || 'user-a',
      role: process.env.USAGE_TEST_ROLE || 'member',
      permissions: [],
    });
    return next();
  },
}));

const db = await import('../src/db.js');
const { usage } = await import('../src/routes/usage.js');

const today = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();

function seed(eventId: string, userId: string, model: string): void {
  db.recordUsageEventBatch({
    eventId,
    userId,
    groupFolder: `workspace-${userId}`,
    agentId: `agent-${userId}`,
    source: 'custom-agent',
    createdAt: `${today}T12:00:00.000Z`,
    inputTokens: 10,
    outputTokens: 5,
    cacheReadInputTokens: 2,
    cacheCreationInputTokens: 1,
    providerEstimatedCostUSD: 0.2,
    billedCostUSD: 0.1,
    models: [
      {
        model,
        inputTokens: 10,
        outputTokens: 5,
        cacheReadInputTokens: 2,
        cacheCreationInputTokens: 1,
        providerEstimatedCostUSD: 0.2,
        billedCostUSD: 0.1,
      },
    ],
  });
}

beforeAll(() => {
  db.initDatabase();
  seedOrgTestUsers();

  // Organization ACL resolves permissions from real users and memberships.
  function seedOrgTestUsers(): void {
    for (const entry of [
      { id: 'user-a', role: 'member', status: 'active' },
      { id: 'user-b', role: 'member', status: 'active' },
      { id: 'main-user', role: 'member', status: 'active' },
      { id: 'bulk-user', role: 'member', status: 'active' },
      { id: 'formula-user', role: 'member', status: 'active' },
    ] as const) {
      try {
        db.createUser({
          id: entry.id,
          username: entry.id,
          password_hash: 'hash',
          display_name: entry.id,
          role: entry.role,
          status: entry.status,
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        } as Parameters<typeof db.createUser>[0]);
      } catch {
        /* already present */
      }
    }
  }
  seed('event-user-a', 'user-a', 'private-model-a');
  seed('event-user-b', 'user-b', 'private-model-b');
  db.recordUsageEventBatch({
    eventId: 'main-agent-event',
    userId: 'main-user',
    groupFolder: 'main-workspace',
    agentId: null,
    source: 'main-agent',
    createdAt: `${today}T12:00:00.000Z`,
    inputTokens: 1,
    outputTokens: 1,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    providerEstimatedCostUSD: 0,
    billedCostUSD: 0,
    models: [
      {
        model: 'main-model',
        inputTokens: 1,
        outputTokens: 1,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        providerEstimatedCostUSD: 0,
        billedCostUSD: 0,
      },
    ],
  });
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('/api/usage contract and isolation', () => {
  test('member stats ignore a requested foreign user and expose precise aliases', async () => {
    process.env.USAGE_TEST_USER = 'user-a';
    process.env.USAGE_TEST_ROLE = 'member';
    const response = await usage.request(
      `/stats?from=${today}&to=${today}&userId=user-b`,
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.window).toMatchObject({ from: today, to: today, days: 1 });
    expect(body.scope.userId).toBe('user-a');
    expect(body.billing).toMatchObject({ enabled: true, applicable: true });
    expect(body.summary).toMatchObject({
      runCount: 1,
      modelCallCount: 1,
      totalMessages: 1,
      totalTokens: 18,
      providerEstimatedCostUSD: 0.2,
      billedCostUSD: 0.1,
    });
    expect(body.breakdown).toHaveLength(1);
    expect(body.breakdown[0].model).toBe('private-model-a');
  });

  test('member model options never expose another user models', async () => {
    process.env.USAGE_TEST_USER = 'user-a';
    process.env.USAGE_TEST_ROLE = 'member';
    const response = await usage.request(
      `/models?from=${today}&to=${today}&userId=user-b&role=admin`,
    );
    expect(await response.json()).toEqual({ models: ['private-model-a'] });
  });

  test('member filter options and user picker remain self-scoped', async () => {
    process.env.USAGE_TEST_USER = 'user-a';
    process.env.USAGE_TEST_ROLE = 'member';

    const filters = await usage.request(
      `/filters?from=${today}&to=${today}&userId=user-b`,
    );
    const filterBody = await filters.json();
    expect(filterBody.models).toEqual([
      expect.objectContaining({ key: 'private-model-a' }),
    ]);
    expect(filterBody.agents).toEqual([
      expect.objectContaining({ key: 'agent-user-a' }),
    ]);
    expect(filterBody.workspaces).toEqual([
      expect.objectContaining({ key: 'workspace-user-a' }),
    ]);
    expect(JSON.stringify(filterBody)).not.toContain('user-b');

    const users = await usage.request('/users');
    expect(await users.json()).toEqual({
      users: [{ id: 'user-a', username: 'user-a' }],
    });
  });

  test('member cannot use a foreign workspace or agent filter as an oracle', async () => {
    process.env.USAGE_TEST_USER = 'user-a';
    process.env.USAGE_TEST_ROLE = 'member';

    const response = await usage.request(
      `/stats?from=${today}&to=${today}&userId=user-b&groupFolder=workspace-user-b&agentId=agent-user-b`,
    );
    const body = await response.json();
    expect(body.scope).toMatchObject({
      userId: 'user-a',
      groupFolder: 'workspace-user-b',
      agentId: 'agent-user-b',
    });
    expect(body.summary).toMatchObject({
      totalTokens: 0,
      runCount: 0,
      modelCallCount: 0,
    });
    expect(body.breakdown).toEqual([]);
    expect(body.daily).toEqual([]);
  });

  test('main CommerceAgent attribution has a filterable stable sentinel', async () => {
    process.env.USAGE_TEST_USER = 'main-user';
    process.env.USAGE_TEST_ROLE = 'member';
    const stats = await usage.request(
      `/stats?from=${today}&to=${today}&agentId=__main__`,
    );
    const body = await stats.json();
    expect(body.summary.runCount).toBe(1);
    expect(body.attributions.agents).toEqual([
      expect.objectContaining({ key: '__main__', name: 'CommerceAgent' }),
    ]);
  });

  test('admin can aggregate all users and filter attribution dimensions', async () => {
    process.env.USAGE_TEST_USER = 'admin';
    process.env.USAGE_TEST_ROLE = 'admin';
    const response = await usage.request(`/stats?from=${today}&to=${today}`);
    const body = await response.json();
    expect(body.summary).toMatchObject({ runCount: 3, modelCallCount: 3 });
    expect(body.billing.applicable).toBe(true);
    expect(body.attributions.models.map((item: any) => item.key)).toEqual([
      'private-model-a',
      'private-model-b',
      'main-model',
    ]);
  });

  test('admin can deliberately scope every usage endpoint to another user', async () => {
    process.env.USAGE_TEST_USER = 'admin';
    process.env.USAGE_TEST_ROLE = 'admin';
    const query = `from=${today}&to=${today}&userId=user-b`;

    const stats = await usage.request(`/stats?${query}`);
    const statsBody = await stats.json();
    expect(statsBody.scope.userId).toBe('user-b');
    expect(statsBody.summary.runCount).toBe(1);
    expect(statsBody.breakdown).toEqual([
      expect.objectContaining({
        user_id: 'user-b',
        model: 'private-model-b',
      }),
    ]);

    const models = await usage.request(`/models?${query}`);
    expect(await models.json()).toEqual({ models: ['private-model-b'] });

    const records = await usage.request(`/records?${query}`);
    const recordsBody = await records.json();
    expect(recordsBody.total).toBe(1);
    expect(recordsBody.records).toEqual([
      expect.objectContaining({
        userId: 'user-b',
        model: 'private-model-b',
      }),
    ]);
  });

  test('admin self scope marks billed cost as not applicable', async () => {
    process.env.USAGE_TEST_USER = 'admin';
    process.env.USAGE_TEST_ROLE = 'admin';
    const response = await usage.request(
      `/stats?from=${today}&to=${today}&userId=admin`,
    );
    expect((await response.json()).billing).toMatchObject({
      enabled: true,
      applicable: false,
    });
  });

  test('records and CSV ignore a member-supplied foreign userId', async () => {
    process.env.USAGE_TEST_USER = 'user-a';
    process.env.USAGE_TEST_ROLE = 'member';
    const records = await usage.request(
      `/records?from=${today}&to=${today}&userId=user-b&page=1&pageSize=1`,
    );
    const recordsBody = await records.json();
    expect(recordsBody).toMatchObject({
      total: 1,
      page: 1,
      pageSize: 1,
      totalPages: 1,
    });
    expect(recordsBody.records).toEqual([
      expect.objectContaining({
        userId: 'user-a',
        model: 'private-model-a',
      }),
    ]);

    const csv = await usage.request(
      `/export.csv?from=${today}&to=${today}&userId=user-b`,
    );
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const text = await csv.text();
    expect(text).toContain('private-model-a');
    expect(text).not.toContain('private-model-b');
  });

  test('rejects invalid or reversed explicit date ranges', async () => {
    expect((await usage.request('/stats?from=2026-02-30')).status).toBe(400);
    expect(
      (await usage.request('/stats?from=2026-07-16&to=2026-07-10')).status,
    ).toBe(400);
    expect(
      (await usage.request('/stats?from=2025-01-01&to=2026-07-16')).status,
    ).toBe(400);
  });

  test('CSV export does not silently truncate at the JSON page limit', async () => {
    for (let index = 0; index < 501; index++) {
      seed(`bulk-${index}`, 'bulk-user', 'bulk-model');
    }
    process.env.USAGE_TEST_USER = 'bulk-user';
    process.env.USAGE_TEST_ROLE = 'member';
    const csv = await usage.request(`/export.csv?from=${today}&to=${today}`);
    const lines = (await csv.text()).split('\r\n');
    expect(lines).toHaveLength(502);
  });

  test('CSV export neutralizes spreadsheet formulas', async () => {
    seed('formula-event', 'formula-user', '=HYPERLINK("https://invalid")');
    process.env.USAGE_TEST_USER = 'formula-user';
    process.env.USAGE_TEST_ROLE = 'member';
    const csv = await usage.request(`/export.csv?from=${today}&to=${today}`);
    expect(await csv.text()).toContain(`"'=HYPERLINK(""https://invalid"")"`);
  });
});
