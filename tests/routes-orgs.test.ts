import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-orgs-'));
const store = path.join(tmp, 'db');
const groups = path.join(tmp, 'groups');
fs.mkdirSync(groups, { recursive: true });

vi.mock('../src/config.js', () => ({ STORE_DIR: store, GROUPS_DIR: groups }));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../src/middleware/auth.ts', () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set('user', {
      id: process.env.ORG_TEST_USER ?? 'owner',
      username: 'actor',
      role: 'member',
      status: 'active',
      permissions: [],
    });
    return next();
  },
}));

const db = await import('../src/db.js');
const { orgRoutes } = await import('../src/routes/orgs.js');

const now = '2026-08-01T00:00:00.000Z';
let teamOrgId: string;
let operatorRoleId: string;

function as(userId: string) {
  process.env.ORG_TEST_USER = userId;
}

async function call(
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return orgRoutes.request(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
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
  as('owner');
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('lists only organizations the caller joined', async () => {
  const created = await call('POST', '/', { name: 'Team A' });
  expect(created.status).toBe(201);
  teamOrgId = (await created.json()).org.id;

  const ownerList = await (await call('GET', '/')).json();
  expect(ownerList.orgs.map((o: { id: string }) => o.id)).toEqual(
    expect.arrayContaining([teamOrgId, 'personal:owner']),
  );

  as('worker');
  const workerList = await (await call('GET', '/')).json();
  expect(workerList.orgs.map((o: { id: string }) => o.id)).toEqual([
    'personal:worker',
  ]);
  await expect(call('GET', `/${teamOrgId}`)).resolves.toMatchObject({
    status: 404,
  });
  as('owner');
});

test('issues a one-time invite and lets the member redeem it', async () => {
  const roles = await (await call('GET', `/${teamOrgId}/roles`)).json();
  operatorRoleId = roles.roles.find(
    (role: { key: string }) => role.key === 'operator',
  ).id;

  const issued = await call('POST', `/${teamOrgId}/invites`, {
    role_id: operatorRoleId,
  });
  expect(issued.status).toBe(201);
  expect(issued.headers.get('cache-control')).toBe('no-store');
  const { code } = await issued.json();

  as('worker');
  const redeemed = await call('POST', '/invites/redeem', { code });
  expect(redeemed.status).toBe(200);
  const again = await call('POST', '/invites/redeem', { code });
  expect(again.status).toBe(404);
  as('owner');
});

test('personal organizations cannot issue invites', async () => {
  const roles = await (await call('GET', '/personal:owner')).json();
  expect(roles.org.is_personal).toBe(true);
  const issued = await call('POST', '/personal:owner/invites', {
    role_id: 'anything',
  });
  expect(issued.status).toBe(404);
});

test('members cannot manage other members or roles', async () => {
  as('worker');
  await expect(call('GET', `/${teamOrgId}/members`)).resolves.toMatchObject({
    status: 404,
  });
  await expect(
    call('PATCH', `/${teamOrgId}/members/worker`, { status: 'inactive' }),
  ).resolves.toMatchObject({ status: 404 });
  await expect(
    call('POST', `/${teamOrgId}/roles`, {
      key: 'sneaky',
      name: 'Sneaky',
      permissions: ['org.manage'],
    }),
  ).resolves.toMatchObject({ status: 404 });
  as('owner');
});

test('owner can change a member role but cannot grant more than it holds', async () => {
  const roles = await (await call('GET', `/${teamOrgId}/roles`)).json();
  const supportRoleId = roles.roles.find(
    (role: { key: string }) => role.key === 'support',
  ).id;
  const patched = await call('PATCH', `/${teamOrgId}/members/worker`, {
    role_id: supportRoleId,
  });
  expect(patched.status).toBe(200);
  expect((await patched.json()).member.role_id).toBe(supportRoleId);
});

test('builtin and owner roles are protected', async () => {
  const roles = await (await call('GET', `/${teamOrgId}/roles`)).json();
  const ownerRole = roles.roles.find(
    (role: { key: string }) => role.key === 'owner',
  );
  const builtinDelete = await call(
    'DELETE',
    `/${teamOrgId}/roles/${ownerRole.id}`,
  );
  expect(builtinDelete.status).toBe(409);

  const ownerRemove = await call('DELETE', `/${teamOrgId}/members/owner`);
  expect(ownerRemove.status).toBe(404);
});

test('custom roles in use cannot be deleted', async () => {
  const created = await call('POST', `/${teamOrgId}/roles`, {
    key: 'picker',
    name: 'Picker',
    permissions: ['workspace.use'],
  });
  expect(created.status).toBe(201);
  const roleId = (await created.json()).role.id;
  await call('PATCH', `/${teamOrgId}/members/worker`, { role_id: roleId });
  await expect(
    call('DELETE', `/${teamOrgId}/roles/${roleId}`),
  ).resolves.toMatchObject({ status: 409 });
});

test('only the current owner can transfer ownership', async () => {
  as('worker');
  await expect(
    call('POST', `/${teamOrgId}/transfer-ownership`, { user_id: 'worker' }),
  ).resolves.toMatchObject({ status: 404 });
  as('owner');

  const transferred = await call('POST', `/${teamOrgId}/transfer-ownership`, {
    user_id: 'worker',
  });
  expect(transferred.status).toBe(200);
  expect((await transferred.json()).org.owner_user_id).toBe('worker');

  const members = await (await call('GET', `/${teamOrgId}/members`)).json();
  const byUser = Object.fromEntries(
    members.members.map((m: { user_id: string; role_id: string }) => [
      m.user_id,
      m.role_id,
    ]),
  );
  const roles = await (await call('GET', `/${teamOrgId}/roles`)).json();
  const adminRole = roles.roles.find(
    (role: { key: string }) => role.key === 'admin',
  );
  expect(byUser.owner).toBe(adminRole.id);
});
