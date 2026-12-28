import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'org-acl-'));
const store = path.join(tmp, 'db');
const groups = path.join(tmp, 'groups');
fs.mkdirSync(groups, { recursive: true });

vi.mock('../src/config.js', () => ({ STORE_DIR: store, GROUPS_DIR: groups }));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
const { can, resourcesShareOrg } = await import('../src/org-acl.js');
const { createOrgStore, ORG_PERMISSIONS } = await import('../src/org-store.js');

const now = '2026-08-01T00:00:00.000Z';

let probe: Database.Database;
let orgs: ReturnType<typeof createOrgStore>;
let teamOrgId: string;

function createUser(id: string, role: 'admin' | 'member' = 'member') {
  db.createUser({
    id,
    username: id,
    password_hash: 'hash',
    display_name: id,
    role,
    status: 'active',
    created_at: now,
    updated_at: now,
  } as Parameters<typeof db.createUser>[0]);
}

function roleId(key: string): string {
  const role = orgs.listOrgRoles(teamOrgId).find((r) => r.key === key);
  if (!role) throw new Error(`missing role ${key}`);
  return role.id;
}

function teamGroup(
  jid: string,
  folder: string,
  createdBy: string,
  extra: Record<string, unknown> = {},
) {
  db.setRegisteredGroup(
    jid,
    {
      name: jid,
      folder,
      added_at: now,
      created_by: createdBy,
      ...extra,
    } as Parameters<typeof db.setRegisteredGroup>[1],
    teamOrgId,
  );
}

beforeAll(() => {
  db.initDatabase();
  probe = new Database(path.join(store, 'messages.db'));
  orgs = createOrgStore(probe);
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
  for (const id of ['admin', 'operator', 'support', 'outsider']) {
    createUser(id);
  }

  const org = orgs.createTeamOrganization('Team shop', 'owner');
  if (!org) throw new Error('team organization not created');
  teamOrgId = org.id;
  orgs.addOrgMember(teamOrgId, 'admin', roleId('admin'));
  orgs.addOrgMember(teamOrgId, 'operator', roleId('operator'));
  orgs.addOrgMember(teamOrgId, 'support', roleId('support'));
  if (!orgs.getOrgMember(teamOrgId, 'support')) {
    throw new Error('support membership missing');
  }
  orgs.updateOrgMember(teamOrgId, 'support', { status: 'inactive' });

  teamGroup('web:team-ws', 'team-ws', 'owner', { executionMode: 'container' });
  teamGroup('web:host-ws', 'host-ws', 'owner', { executionMode: 'container' });
  // Team workspaces cannot be persisted as host mode; simulate a legacy row.
  probe
    .prepare(
      "UPDATE registered_groups SET execution_mode = 'host' WHERE jid = 'web:host-ws'",
    )
    .run();
  db.setRegisteredGroup('web:owner-home', {
    name: 'owner home',
    folder: 'owner-home',
    added_at: now,
    created_by: 'owner',
    is_home: true,
  });
  // A row whose org could not be resolved stays inaccessible.
  db.setRegisteredGroup('web:null-org', {
    name: 'null',
    folder: 'null-org',
    added_at: now,
    created_by: 'owner',
  });
});

afterAll(() => {
  probe?.close();
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('owner and admin hold every organization permission', () => {
  for (const permission of ORG_PERMISSIONS) {
    expect(
      can({ id: 'owner' }, { type: 'group', id: 'web:team-ws' }, permission),
    ).toBe(true);
    expect(
      can({ id: 'admin' }, { type: 'group', id: 'web:team-ws' }, permission),
    ).toBe(true);
  }
});

test('operator and support only hold the documented use permissions', () => {
  for (const permission of ORG_PERMISSIONS) {
    const expected = ['workspace.use', 'agent.use', 'usage.view'].includes(
      permission,
    );
    expect(
      can({ id: 'operator' }, { type: 'group', id: 'web:team-ws' }, permission),
    ).toBe(expected);
    expect(
      can({ id: 'support' }, { type: 'group', id: 'web:team-ws' }, permission),
    ).toBe(false);
  }
});

test('non-members, inactive members and other organizations are denied', () => {
  expect(
    can(
      { id: 'outsider' },
      { type: 'group', id: 'web:team-ws' },
      'workspace.use',
    ),
  ).toBe(false);
  expect(
    can(
      { id: 'support' },
      { type: 'group', id: 'web:team-ws' },
      'workspace.use',
    ),
  ).toBe(false);
  expect(
    can(
      { id: 'admin' },
      { type: 'group', id: 'web:null-org' },
      'workspace.use',
    ),
  ).toBe(false);
  expect(
    resourcesShareOrg(
      { type: 'group', id: 'web:team-ws' },
      { type: 'group', id: 'web:null-org' },
    ),
  ).toBe(false);
});

test('platform admins get no bypass across organizations', () => {
  createUser('platform-admin', 'admin');
  expect(
    can(
      { id: 'platform-admin' },
      { type: 'group', id: 'web:team-ws' },
      'workspace.use',
    ),
  ).toBe(false);
});

test('personal organizations stay private to their owner', () => {
  db.setRegisteredGroup('web:operator-home', {
    name: 'personal',
    folder: 'operator-home',
    added_at: now,
    created_by: 'operator',
    is_home: true,
  });
  expect(
    can(
      { id: 'operator' },
      { type: 'group', id: 'web:operator-home' },
      'workspace.use',
    ),
  ).toBe(true);
  expect(
    can(
      { id: 'owner' },
      { type: 'group', id: 'web:operator-home' },
      'workspace.use',
    ),
  ).toBe(false);
});

test('home workspaces cannot be deleted and team hosts are rejected', () => {
  expect(
    can(
      { id: 'owner' },
      { type: 'group', id: 'web:owner-home' },
      'workspace.delete',
    ),
  ).toBe(false);
  expect(
    can(
      { id: 'owner' },
      { type: 'group', id: 'web:team-ws' },
      'workspace.delete',
    ),
  ).toBe(true);
  expect(
    can({ id: 'owner' }, { type: 'group', id: 'web:host-ws' }, 'workspace.use'),
  ).toBe(false);
});

test('tasks require their own organization and a matching parent workspace', () => {
  db.createTask(
    {
      id: 'team-task',
      group_folder: 'team-ws',
      chat_jid: 'web:team-ws',
      prompt: 'hello',
      schedule_type: 'once',
      schedule_value: '2026-08-02T00:00:00.000Z',
      next_run: '2026-08-02T00:00:00.000Z',
      status: 'active',
      created_at: now,
      created_by: 'owner',
    } as Parameters<typeof db.createTask>[0],
    teamOrgId,
  );
  expect(
    can({ id: 'admin' }, { type: 'task', id: 'team-task' }, 'task.manage'),
  ).toBe(true);
  expect(
    can({ id: 'operator' }, { type: 'task', id: 'team-task' }, 'task.manage'),
  ).toBe(false);
  expect(
    can({ id: 'outsider' }, { type: 'task', id: 'team-task' }, 'task.manage'),
  ).toBe(false);
});

test('profiles resolve their organization from the stored row', () => {
  const profile = db.createAgentProfile({
    ownerUserId: 'owner',
    name: 'Team agent',
    identityPrompt: 'team',
    orgId: teamOrgId,
  });
  expect(
    can({ id: 'operator' }, { type: 'profile', id: profile.id }, 'agent.use'),
  ).toBe(true);
  expect(
    can({ id: 'operator' }, { type: 'profile', id: profile.id }, 'agent.edit'),
  ).toBe(false);
  expect(
    can({ id: 'outsider' }, { type: 'profile', id: profile.id }, 'agent.use'),
  ).toBe(false);
});
