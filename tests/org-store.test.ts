import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

import { createOrgStore } from '../src/org-store.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'org-store-'));
const store = path.join(tmp, 'db');
const groups = path.join(tmp, 'groups');
fs.mkdirSync(groups, { recursive: true });

vi.mock('../src/config.js', () => ({ STORE_DIR: store, GROUPS_DIR: groups }));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
let probe: Database.Database;
let orgs: ReturnType<typeof createOrgStore>;
const now = '2026-08-01T00:00:00.000Z';

function user(id: string) {
  return {
    id,
    username: id,
    password_hash: 'hash',
    display_name: id,
    created_at: now,
    updated_at: now,
  };
}

beforeAll(() => {
  db.initDatabase();
  probe = new Database(path.join(store, 'messages.db'));
  orgs = createOrgStore(probe);
  expect(
    db.createInitialAdminUser({
      ...user('first-admin'),
      role: 'admin',
      status: 'active',
    }),
  ).toEqual({ ok: true });
});

afterAll(() => {
  probe?.close();
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function invite(code: string) {
  db.createInviteCode({
    code,
    created_by: 'first-admin',
    role: 'member',
    permissions: [],
    permission_template: null,
    max_uses: 1,
    used_count: 0,
    expires_at: null,
    created_at: now,
  });
}

test('all user creation paths seed the owner and dual-write the initial wallet and Profile', () => {
  db.createUser({ ...user('staff'), role: 'member', status: 'active' });
  invite('one-invite');
  expect(
    db.registerUserWithInvite({ ...user('invited'), invite_code: 'one-invite' })
      .ok,
  ).toBe(true);
  expect(db.registerUserWithoutInvite(user('open')).ok).toBe(true);
  expect(orgs.getPersonalOrgId('unknown')).toBeNull();

  for (const userId of ['first-admin', 'staff', 'invited', 'open']) {
    const orgId = orgs.getPersonalOrgId(userId)!;
    expect(orgs.getOrganization(orgId)).toMatchObject({
      owner_user_id: userId,
      status: 'active',
    });
    const owner = orgs.getOrgMember(orgId, userId)!;
    expect(orgs.getOrgRole(orgId, owner.role_id)).toMatchObject({
      key: 'owner',
      is_builtin: true,
    });
    expect(orgs.listOrgRoles(orgId)).toHaveLength(4);
    expect(
      probe
        .prepare('SELECT org_id FROM user_balances WHERE user_id = ?')
        .get(userId),
    ).toEqual({ org_id: orgId });
    expect(
      probe
        .prepare(
          'SELECT org_id, run_as, service_grants FROM agent_profiles WHERE owner_user_id = ?',
        )
        .get(userId),
    ).toEqual({
      org_id: orgId,
      run_as: 'service',
      service_grants: '["mcp:*","skill:*"]',
    });
  }
});

test('creating and updating a Profile use typed grants without rewriting the policy', () => {
  const owner = 'profile-grants-owner';
  db.createUser({ ...user(owner), role: 'admin', status: 'active' });
  const profile = db.createAgentProfile({
    ownerUserId: owner,
    name: 'Typed grants',
    runtimePolicy: {
      skills: {
        mode: 'custom',
        ids: ['shop'],
        host: { mode: 'custom', ids: ['shop'] },
      },
      mcp: { mode: 'custom', ids: ['shop'] },
    },
  });
  const readGrants = probe.prepare(
    'SELECT service_grants FROM agent_profiles WHERE id = ?',
  );
  expect(profile.runtime_policy.mcp.ids).toEqual(['shop']);
  expect(readGrants.get(profile.id)).toEqual({
    service_grants: '["host_skill:shop","mcp:user:shop","skill:shop"]',
  });

  db.updateAgentProfile(profile.id, owner, {
    runtimePolicy: {
      skills: { mode: 'disabled', host: { mode: 'inherit' } },
      mcp: { mode: 'inherit' },
    },
  });
  expect(readGrants.get(profile.id)).toEqual({
    service_grants: '["host_skill:*","mcp:*"]',
  });
});

test('new builder drafts and balance adjustments keep the resource owner’s org', () => {
  const owner = 'builder-wallet-owner';
  db.createUser({ ...user(owner), role: 'member', status: 'active' });
  const draft = db.saveAgentBuilderDraft({
    ownerUserId: owner,
    sourceGroup: 'builder-room',
    sourceChatJid: 'web:builder-room',
    targetAgentProfileId: null,
    baseAgentVersion: null,
    definition: {
      name: 'Draft Agent',
      identity_prompt: '',
      soul_prompt: '',
      agents_prompt: '',
      tools_prompt: '',
      prompt_mode: 'append',
      avatar_emoji: null,
      avatar_color: null,
      runtime_policy: db.normalizeAgentProfileRuntimePolicy(),
    },
    confirmationPhrase: 'Confirm',
  });
  expect(draft).toBeDefined();
  expect(draft).not.toHaveProperty('org_id');
  expect(
    probe
      .prepare('SELECT org_id FROM agent_builder_drafts WHERE id = ?')
      .get(draft!.id),
  ).toEqual({ org_id: orgs.getPersonalOrgId(owner) });

  db.adjustUserBalance(
    owner,
    12.5,
    'adjustment',
    null,
    null,
    null,
    'first-admin',
  );
  expect(db.getUserBalance(owner).balance_usd).toBe(12.5);
  expect(
    probe
      .prepare(
        'SELECT org_id, actor_id FROM balance_transactions WHERE user_id = ? AND amount_usd = 12.5',
      )
      .get(owner),
  ).toEqual({ org_id: orgs.getPersonalOrgId(owner), actor_id: 'first-admin' });
});

test('the store scopes role and member writes to their org and protects built-ins and owner', () => {
  db.createUser({ ...user('org-owner'), role: 'member', status: 'active' });
  db.createUser({ ...user('teammate'), role: 'member', status: 'active' });
  const personal = orgs.getPersonalOrgId('org-owner')!;
  const org = orgs.createOrganization('Store One', 'org-owner');
  expect(org.id).not.toBe(personal);
  expect(orgs.getPersonalOrgId('org-owner')).toBe(personal);
  expect(orgs.updateOrganization(org.id, { name: 'Store Two' })?.name).toBe(
    'Store Two',
  );

  const [owner] = orgs.listOrgMembers(org.id);
  expect(orgs.removeOrgMember(org.id, 'org-owner')).toBe(false);
  expect(
    orgs.updateOrgMember(org.id, 'org-owner', { status: 'removed' }),
  ).toBeUndefined();
  expect(orgs.addOrgMember(org.id, 'teammate', owner.role_id)).toBeUndefined();
  expect(orgs.deleteOrgRole(org.id, owner.role_id)).toBe(false);
  const role = orgs.createOrgRole(org.id, {
    key: 'custom-ops',
    name: 'Ops',
    permissions: ['agent.use'],
    capability_grants: [],
  });
  expect(orgs.getOrgRole(personal, role.id)).toBeUndefined();
  expect(
    orgs.updateOrgRole(org.id, role.id, {
      capability_grants: ['shop-catalog'],
    }),
  ).toMatchObject({ version: 2, capability_grants: ['shop-catalog'] });
  expect(orgs.addOrgMember(personal, 'teammate', role.id)).toBeUndefined();
  expect(orgs.addOrgMember(org.id, 'teammate', role.id)).toMatchObject({
    role_id: role.id,
    status: 'active',
  });
  expect(
    orgs.updateOrgMember(org.id, 'teammate', { role_id: owner.role_id }),
  ).toBeUndefined();
  expect(
    orgs.updateOrgMember(org.id, 'teammate', { status: 'inactive' })?.status,
  ).toBe('inactive');
  expect(orgs.removeOrgMember(org.id, 'teammate')).toBe(true);
  expect(orgs.deleteOrgRole(org.id, role.id)).toBe(true);
  expect(orgs.deleteOrganization(personal)).toBe(false);
  expect(orgs.deleteOrganization(org.id)).toBe(true);
  expect(orgs.getOrganization(org.id)).toBeUndefined();
  expect(orgs.listOrgRoles(org.id)).toEqual([]);
  expect(orgs.listOrgMembers(org.id)).toEqual([]);
});

test('registration rolls back the user and invite consumption if organization setup fails', () => {
  invite('rollback-invite');
  probe.exec(`CREATE TRIGGER test_fail_org_setup BEFORE INSERT ON org_roles
    WHEN NEW.org_id = 'personal:org-rollback'
    BEGIN SELECT RAISE(ABORT, 'injected org setup failure'); END`);
  try {
    expect(() =>
      db.registerUserWithInvite({
        ...user('org-rollback'),
        invite_code: 'rollback-invite',
      }),
    ).toThrow('injected org setup failure');
    expect(db.getUserById('org-rollback')).toBeUndefined();
    expect(orgs.getPersonalOrgId('org-rollback')).toBeNull();
    expect(db.getInviteCode('rollback-invite')?.used_count).toBe(0);
  } finally {
    probe.exec('DROP TRIGGER test_fail_org_setup');
  }
});
