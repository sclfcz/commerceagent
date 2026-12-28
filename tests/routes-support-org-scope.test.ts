/**
 * `/api/support/*` reads follow the organization ACL: rows are visible only
 * through a Workspace the caller holds `workspace.use` on, under the org the
 * row was written for. Platform admin has no bypass, and an inaccessible
 * `?folder=` is 404.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-support-org-'));
const dataDir = path.join(tmp, 'data');
fs.mkdirSync(path.join(dataDir, 'groups'), { recursive: true });

vi.mock('../src/config.js', async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return {
    ...real,
    DATA_DIR: dataDir,
    GROUPS_DIR: path.join(dataDir, 'groups'),
    STORE_DIR: path.join(dataDir, 'db'),
  };
});
vi.mock('../src/logger.js', () => ({
  logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));
vi.mock('../src/middleware/auth.ts', () => ({
  authMiddleware: async (c: any, next: any) => {
    const id = process.env.SUPPORT_ORG_TEST_USER ?? 'owner';
    c.set('user', {
      id,
      username: id,
      role: id === 'admin' ? 'admin' : 'member',
      status: 'active',
      permissions: [],
    });
    return next();
  },
}));

const db = await import('../src/db.js');
const support = await import('../src/customer-support.js');
const { default: supportRoutes } = await import('../src/routes/support.js');

const now = '2026-08-01T00:00:00.000Z';

function as(userId: string) {
  process.env.SUPPORT_ORG_TEST_USER = userId;
}

async function orderIds(
  route: 'refund-requests' | 'handoffs',
  query = '',
): Promise<string[]> {
  const response = await supportRoutes.request(`/${route}${query}`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as Record<
    string,
    Array<{ order_id: string }>
  >;
  const rows = route === 'handoffs' ? body.handoffs : body.refund_requests;
  return rows.map((row) => row.order_id).sort();
}

function user(id: string, role: 'admin' | 'member') {
  return {
    id,
    username: id,
    password_hash: 'hash',
    display_name: id,
    role,
    status: 'active',
    created_at: now,
    updated_at: now,
  };
}

beforeAll(() => {
  db.initDatabase();
  db.createInitialAdminUser(
    user('admin', 'admin') as Parameters<typeof db.createInitialAdminUser>[0],
  );
  db.createUser(user('owner', 'member') as Parameters<typeof db.createUser>[0]);
  db.createUser(
    user('support-agent', 'member') as Parameters<typeof db.createUser>[0],
  );
  db.createUser(
    user('outsider', 'member') as Parameters<typeof db.createUser>[0],
  );

  const store = db.getOrgStore();
  const team = store.createTeamOrganization('Shop', 'owner')!;
  const supportRole = store
    .listOrgRoles(team.id)
    .find((role) => role.key === 'support')!;
  store.addOrgMember(team.id, 'support-agent', supportRole.id);

  const personalOrg = store.getPersonalOrgId('owner')!;
  db.setRegisteredGroup(
    'web:personal-shop',
    {
      name: 'Personal',
      folder: 'personal-shop',
      added_at: now,
      executionMode: 'container',
      created_by: 'owner',
    },
    personalOrg,
  );
  db.setRegisteredGroup(
    'web:team-shop',
    {
      name: 'Team',
      folder: 'team-shop',
      added_at: now,
      executionMode: 'container',
      created_by: 'owner',
    },
    team.id,
  );

  for (const [folder, orgId, order] of [
    ['personal-shop', personalOrg, 'ORD-PERSONAL'],
    ['team-shop', team.id, 'ORD-TEAM'],
    // Written under another org for the same folder: never readable through
    // the team Workspace registration.
    ['team-shop', personalOrg, 'ORD-STALE'],
  ] as const) {
    const actor = { groupFolder: folder, orgId, createdBy: 'owner' };
    support.openRefundRequest({
      actor,
      orderId: order,
      amount: 10,
      currency: 'USD',
    });
    support.recordHandoff({ actor, orderId: order, reason: 'needs human' });
  }
});

afterAll(() => {
  db.closeDatabase();
  delete process.env.SUPPORT_ORG_TEST_USER;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('owner reads personal and team rows, each under its own org', async () => {
  as('owner');
  for (const route of ['refund-requests', 'handoffs'] as const) {
    expect(await orderIds(route)).toEqual(['ORD-PERSONAL', 'ORD-TEAM']);
  }
});

test('team support role reads only the team Workspace', async () => {
  as('support-agent');
  for (const route of ['refund-requests', 'handoffs'] as const) {
    expect(await orderIds(route)).toEqual(['ORD-TEAM']);
    expect(await orderIds(route, '?folder=team-shop')).toEqual(['ORD-TEAM']);
    const hidden = await supportRoutes.request(
      `/${route}?folder=personal-shop`,
    );
    expect(hidden.status).toBe(404);
  }
});

test('platform admin and non-members have no bypass', async () => {
  for (const actor of ['admin', 'outsider']) {
    as(actor);
    for (const route of ['refund-requests', 'handoffs'] as const) {
      expect(await orderIds(route)).toEqual([]);
      const response = await supportRoutes.request(
        `/${route}?folder=team-shop`,
      );
      expect(response.status).toBe(404);
    }
  }
});

test('rejects invalid status and limit', async () => {
  as('owner');
  expect(
    (await supportRoutes.request('/refund-requests?status=nope')).status,
  ).toBe(400);
  expect((await supportRoutes.request('/handoffs?limit=0')).status).toBe(400);
});
