/**
 * `GET /api/groups?orgId=` scopes the workspace list to the selected
 * organization. The organization transport is shared with the rest of the API
 * (`getOrgIdForRequest`): an organization the caller cannot use is 404 instead
 * of silently falling back to another one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-groups-org-scope-'));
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
    c.set('user', {
      id: process.env.GROUPS_ORG_TEST_USER ?? 'owner',
      username: 'actor',
      role: 'member',
      status: 'active',
      permissions: [],
    });
    return next();
  },
}));
vi.mock('../src/web.js', () => ({
  broadcastNewMessage: () => {},
  invalidateAllowedUserCache: () => {},
}));

const db = await import('../src/db.js');
const { default: groupRoutes } = await import('../src/routes/groups.js');

const now = '2026-08-01T00:00:00.000Z';
let teamOrgId: string;

function as(userId: string) {
  process.env.GROUPS_ORG_TEST_USER = userId;
}

async function listGroups(query = ''): Promise<Response> {
  return groupRoutes.request(`/${query}`, { method: 'GET' });
}

async function visibleJids(query = ''): Promise<string[]> {
  const response = await listGroups(query);
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    groups: Record<string, unknown>;
  };
  return Object.keys(body.groups).sort();
}

beforeAll(() => {
  db.initDatabase();
  db.createInitialAdminUser({
    id: 'owner',
    username: 'owner',
    password_hash: 'hash',
    display_name: 'Owner',
    role: 'admin',
    status: 'active',
    created_at: now,
    updated_at: now,
  } as Parameters<typeof db.createInitialAdminUser>[0]);
  db.createUser({
    id: 'worker',
    username: 'worker',
    password_hash: 'hash',
    display_name: 'Worker',
    role: 'member',
    status: 'active',
    created_at: now,
    updated_at: now,
  } as Parameters<typeof db.createUser>[0]);

  const store = db.getOrgStore();
  const org = store.createTeamOrganization('Scoped Team', 'owner')!;
  teamOrgId = org.id;
  const operator = store
    .listOrgRoles(org.id)
    .find((role) => role.key === 'operator')!;
  store.addOrgMember(org.id, 'worker', operator.id);

  db.setRegisteredGroup(
    'web:personal-workspace',
    {
      name: 'Personal',
      folder: 'personal-workspace',
      added_at: now,
      executionMode: 'container',
      created_by: 'owner',
    },
    store.getPersonalOrgId('owner')!,
  );
  db.setRegisteredGroup(
    'web:team-workspace',
    {
      name: 'Team',
      folder: 'team-workspace',
      added_at: now,
      executionMode: 'container',
      created_by: 'owner',
    },
    teamOrgId,
  );
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('without orgId every accessible workspace stays visible', async () => {
  as('owner');
  expect(await visibleJids()).toEqual([
    'web:personal-workspace',
    'web:team-workspace',
  ]);
});

test('orgId scopes the workspace list to that organization', async () => {
  as('owner');
  expect(await visibleJids(`?orgId=${encodeURIComponent(teamOrgId)}`)).toEqual([
    'web:team-workspace',
  ]);
  expect(
    await visibleJids(`?orgId=${encodeURIComponent('personal:owner')}`),
  ).toEqual(['web:personal-workspace']);
});

test('an organization the caller cannot use is 404, not a silent fallback', async () => {
  as('owner');
  await expect(
    listGroups(`?orgId=${encodeURIComponent('personal:worker')}`),
  ).resolves.toMatchObject({ status: 404 });

  // worker is an operator of the team organization, so the team list works and
  // the personal list of another user does not.
  as('worker');
  expect(await visibleJids(`?orgId=${encodeURIComponent(teamOrgId)}`)).toEqual([
    'web:team-workspace',
  ]);
  await expect(
    listGroups(`?orgId=${encodeURIComponent('personal:owner')}`),
  ).resolves.toMatchObject({ status: 404 });
});
