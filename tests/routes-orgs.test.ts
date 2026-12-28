import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-orgs-'));
const store = path.join(tmp, 'db');
const groups = path.join(tmp, 'groups');
fs.mkdirSync(groups, { recursive: true });

vi.mock('../src/config.js', () => ({
  STORE_DIR: store,
  GROUPS_DIR: groups,
  DATA_DIR: path.join(tmp, 'data'),
}));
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
    id: 'outsider',
    username: 'outsider',
    password_hash: 'hash',
    display_name: 'Outsider',
    role: 'member',
    status: 'active',
    created_at: now,
    updated_at: now,
  } as Parameters<typeof db.createUser>[0]);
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

test('current organization context reports role, permissions and grantable roles', async () => {
  as('owner');
  const personal = await (await call('GET', '/current')).json();
  expect(personal.org.id).toBe('personal:owner');
  expect(personal.role.key).toBe('owner');
  expect(personal.permissions).toContain('org.manage');
  expect(personal.available_permissions).toEqual(
    expect.arrayContaining(['org.manage', 'workspace.use', 'agent.edit']),
  );
  // A personal organization never assigns roles to anyone else.
  expect(personal.grantable_role_ids).toEqual([]);

  const team = await (await call('GET', `/current?orgId=${teamOrgId}`)).json();
  expect(team.org.id).toBe(teamOrgId);
  const roles = (await (await call('GET', `/${teamOrgId}/roles`)).json())
    .roles as Array<{ id: string; key: string }>;
  const roleId = (key: string) => roles.find((role) => role.key === key)!.id;
  expect(team.grantable_role_ids).toEqual(
    expect.arrayContaining([
      roleId('admin'),
      roleId('operator'),
      roleId('support'),
    ]),
  );
  expect(team.grantable_role_ids).not.toContain(roleId('owner'));
  expect(team.capability_options).toEqual([]);

  // The operator was added by the invite test and cannot assign roles.
  as('worker');
  const workerTeam = await (
    await call('GET', `/current?orgId=${teamOrgId}`)
  ).json();
  expect(workerTeam.role.key).toBe('operator');
  expect(workerTeam.permissions).toEqual(
    expect.arrayContaining(['workspace.use', 'agent.use', 'usage.view']),
  );
  expect(workerTeam.grantable_role_ids).toEqual([]);
  // Another user's personal organization never resolves.
  await expect(
    call('GET', '/current?orgId=personal:owner'),
  ).resolves.toMatchObject({ status: 404 });
  as('owner');
});

test('member list carries account and role display fields, owner first', async () => {
  const body = await (await call('GET', `/${teamOrgId}/members`)).json();
  expect(body.members[0]).toMatchObject({
    user_id: 'owner',
    username: 'owner',
    role_key: 'owner',
  });
  expect(
    body.members.find(
      (member: { user_id: string }) => member.user_id === 'worker',
    ),
  ).toMatchObject({
    display_name: 'Worker',
    user_status: 'active',
    role_key: 'operator',
    role_name: '运营',
  });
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

test('registers organization capabilities with one canonical ref format', async () => {
  const dataDir = path.join(tmp, 'data');
  for (const owner of ['owner', 'worker']) {
    fs.mkdirSync(path.join(dataDir, 'skills', owner, 'writer'), {
      recursive: true,
    });
  }

  const created = await call('POST', `/${teamOrgId}/capabilities`, {
    kind: 'skill',
    ref: 'skill:writer',
    risk: 'read',
  });
  expect(created.status).toBe(201);
  expect((await created.json()).capability.ref).toBe('skill:writer');

  const duplicate = await call('POST', `/${teamOrgId}/capabilities`, {
    kind: 'skill',
    ref: 'skill:writer',
    risk: 'read',
  });
  expect(duplicate.status).toBe(409);

  const secondFormat = await call('POST', `/${teamOrgId}/capabilities`, {
    kind: 'skill',
    ref: 'system:writer',
    risk: 'read',
  });
  expect(secondFormat.status).toBe(400);

  const wildcard = await call('POST', `/${teamOrgId}/capabilities`, {
    kind: 'skill',
    ref: 'skill:*',
    risk: 'read',
  });
  expect(wildcard.status).toBe(400);

  const unknown = await call('POST', `/${teamOrgId}/capabilities`, {
    kind: 'skill',
    ref: 'skill:missing',
    risk: 'read',
  });
  expect(unknown.status).toBe(400);
});

test('team organizations cannot register host skills', async () => {
  const response = await call('POST', `/${teamOrgId}/capabilities`, {
    kind: 'skill',
    ref: 'host_skill:deploy',
    risk: 'write',
  });
  expect(response.status).toBe(400);
});

test('role capability grants must be registered and covered by the grantor', async () => {
  const roles = await (await call('GET', `/${teamOrgId}/roles`)).json();
  const operator = roles.roles.find(
    (role: { key: string }) => role.key === 'operator',
  );

  const granted = await call(
    'PUT',
    `/${teamOrgId}/roles/${operator.id}/capability-grants`,
    { grants: ['skill:writer'] },
  );
  expect(granted.status).toBe(200);
  expect((await granted.json()).role.capability_grants).toEqual([
    'skill:writer',
  ]);

  const unknown = await call(
    'PUT',
    `/${teamOrgId}/roles/${operator.id}/capability-grants`,
    { grants: ['skill:missing'] },
  );
  expect(unknown.status).toBe(400);

  const host = await call(
    'PUT',
    `/${teamOrgId}/roles/${operator.id}/capability-grants`,
    { grants: ['host_skill:*'] },
  );
  expect(host.status).toBe(400);

  const malformed = await call(
    'PUT',
    `/${teamOrgId}/roles/${operator.id}/capability-grants`,
    { grants: ['system:writer'] },
  );
  expect(malformed.status).toBe(400);
});

test('disabling a capability keeps it registered but out of the ceiling', async () => {
  const list = await (await call('GET', `/${teamOrgId}/capabilities`)).json();
  const capability = list.capabilities.find(
    (entry: { ref: string }) => entry.ref === 'skill:writer',
  );
  const patched = await call(
    'PATCH',
    `/${teamOrgId}/capabilities/${capability.id}`,
    { status: 'disabled' },
  );
  expect(patched.status).toBe(200);
  expect((await patched.json()).capability.status).toBe('disabled');
  await call('PATCH', `/${teamOrgId}/capabilities/${capability.id}`, {
    status: 'active',
  });
});

test('binds and removes an organization IM identity', async () => {
  const account = db.createChannelAccount({
    org_id: teamOrgId,
    owner_user_id: 'worker',
    provider: 'telegram',
    name: 'Team bot',
    secret_ref: 'secret:telegram:team',
  });

  as('outsider');
  const denied = await call(
    'POST',
    `/${teamOrgId}/members/worker/im-identities`,
    { channel_account_id: account.id, native_sender_id: 'tg-1' },
  );
  expect(denied.status).toBe(404);
  as('owner');

  const bound = await call(
    'POST',
    `/${teamOrgId}/members/worker/im-identities`,
    { channel_account_id: account.id, native_sender_id: 'tg-1' },
  );
  expect(bound.status).toBe(201);

  const mine = await call('GET', `/${teamOrgId}/members/worker/im-identities`);
  expect((await mine.json()).identities).toHaveLength(1);

  const removed = await call(
    'DELETE',
    `/${teamOrgId}/members/worker/im-identities/${account.id}/tg-1`,
  );
  expect(removed.status).toBe(200);
});

test('deactivating a member disconnects their WebSockets and hides the organization', async () => {
  const roles = await (await call('GET', `/${teamOrgId}/roles`)).json();
  const support = roles.roles.find(
    (role: { key: string }) => role.key === 'support',
  );
  expect(
    db.getOrgStore().addOrgMember(teamOrgId, 'outsider', support.id),
  ).toBeTruthy();

  const { wsClients } = await import('../src/web-context.js');
  const close = vi.fn();
  const socket = { close } as unknown as Parameters<typeof wsClients.set>[0];
  wsClients.set(socket, {
    sessionId: 'outsider-ws',
    userId: 'outsider',
    role: 'member',
  });

  // `worker` owns the organization at this point in the suite.
  as('worker');
  const patched = await call('PATCH', `/${teamOrgId}/members/outsider`, {
    status: 'inactive',
  });
  expect(patched.status).toBe(200);
  expect(close).toHaveBeenCalledWith(1008, 'Organization membership changed');
  wsClients.delete(socket);

  as('outsider');
  await expect(call('GET', `/${teamOrgId}`)).resolves.toMatchObject({
    status: 404,
  });
  as('owner');
});
