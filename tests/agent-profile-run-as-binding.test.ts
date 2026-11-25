import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'run-as-binding-'));
const dataDir = path.join(tmp, 'data');

vi.mock('../src/config.js', () => ({
  STORE_DIR: path.join(tmp, 'db'),
  GROUPS_DIR: path.join(tmp, 'groups'),
  DATA_DIR: dataDir,
}));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
const {
  OrgCapabilityActorError,
  resolveConversationMemberActorUserId,
  resolveOrgCapabilityActorUserId,
  resolveOrgEffectiveAgentProfile,
} = await import('../src/org-effective-capabilities.js');
const { assignWorkspaceAgentProfile } = db;

const now = '2026-01-01T00:00:00.000Z';
const orgId = 'personal:u1';
let otherMemberAccount: { id: string };

beforeAll(() => {
  fs.mkdirSync(path.join(dataDir, 'skills', 'u1', 'alpha'), {
    recursive: true,
  });
  db.initDatabase();
  for (const id of ['u1', 'u2']) {
    db.createUser({
      id,
      username: id,
      password_hash: 'hash',
      display_name: id,
      role: 'member',
      status: 'active',
      created_at: now,
      updated_at: now,
    } as Parameters<typeof db.createUser>[0]);
  }

  // A second member of a shared team organization, bound to a different IM
  // account, proves that a sender who is not the creator is refused.
  const store = db.getOrgStore();
  const team = store.createTeamOrganization('Source Team', 'u1')!;
  const supportRole = store
    .listOrgRoles(team.id)
    .find((role) => role.key === 'support')!;
  store.addOrgMember(team.id, 'u2', supportRole.id);
  otherMemberAccount = db.createChannelAccount({
    org_id: team.id,
    owner_user_id: 'u1',
    provider: 'telegram',
    name: 'Team bot',
    secret_ref: 'team-bot-secret-ref',
  });
  store.bindOrgMemberImIdentity(team.id, 'u2', {
    channel_account_id: otherMemberAccount.id,
    native_sender_id: 'tg-99',
  });

  const creatorProfile = db.createAgentProfile({
    orgId,
    ownerUserId: 'u1',
    name: 'Creator Only',
    runAs: 'member',
    serviceGrants: [],
  });
  db.createAgent({
    id: 'creator-session',
    group_folder: 'folder-with-session',
    chat_jid: 'web:creator-session',
    name: 'Conversation',
    prompt: 'hi',
    status: 'completed',
    kind: 'conversation',
    created_by: 'u1',
    agent_profile_id: creatorProfile.id,
    created_at: now,
  } as Parameters<typeof db.createAgent>[0]);
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a member profile refuses to resolve without an actor', () => {
  const profile = db.createAgentProfile({
    orgId,
    ownerUserId: 'u1',
    name: 'Member Agent',
    runAs: 'member',
    serviceGrants: [],
  });
  expect(() => resolveOrgEffectiveAgentProfile(profile)).toThrow(
    OrgCapabilityActorError,
  );
  // A different user is not a member of this organization: no fallback.
  expect(() =>
    resolveOrgEffectiveAgentProfile(profile, { actorUserId: 'u2' }),
  ).toThrow(OrgCapabilityActorError);

  const resolved = resolveOrgEffectiveAgentProfile(profile, {
    actorUserId: 'u1',
  });
  expect(resolved?.capabilities.runAs).toBe('member');
  expect(resolved?.capabilities.actorRole?.key).toBe('owner');
});

test('role grant changes move member hashes and leave service hashes alone', () => {
  const store = db.getOrgStore();
  expect(
    store.createOrgCapability(orgId, {
      kind: 'skill',
      ref: 'skill:alpha',
      risk: 'read',
    }),
  ).toMatchObject({ ref: 'skill:alpha' });

  const runtimePolicy = {
    skills: { mode: 'custom' as const, ids: ['alpha'] },
  };
  const memberProfile = db.createAgentProfile({
    orgId,
    ownerUserId: 'u1',
    name: 'Member Agent With Grants',
    runAs: 'member',
    serviceGrants: [],
    runtimePolicy,
  });
  const serviceProfile = db.createAgentProfile({
    orgId,
    ownerUserId: 'u1',
    name: 'Service Agent With Grants',
    runAs: 'service',
    serviceGrants: ['skill:alpha'],
    runtimePolicy,
  });

  const memberBefore = resolveOrgEffectiveAgentProfile(memberProfile, {
    actorUserId: 'u1',
  })!;
  const serviceBefore = resolveOrgEffectiveAgentProfile(serviceProfile)!;
  expect(memberBefore.capabilities.grantedRefs).toContain('skill:*');
  expect(memberBefore.profile.runtime_policy.skills.ids).toEqual(['alpha']);

  const ownerRole = store.getOrgRole(
    orgId,
    store.getActiveMemberRole(orgId, 'u1')!.id,
  )!;
  expect(
    store.setRoleCapabilityGrantsAsActor(orgId, 'u1', ownerRole.id, []),
  ).not.toBe('beyond_grantor');

  const memberAfter = resolveOrgEffectiveAgentProfile(memberProfile, {
    actorUserId: 'u1',
  })!;
  const serviceAfter = resolveOrgEffectiveAgentProfile(serviceProfile)!;

  expect(memberAfter.profile.identity_hash).not.toBe(
    memberBefore.profile.identity_hash,
  );
  expect(memberAfter.capabilities.actorRole?.version).toBeGreaterThan(
    memberBefore.capabilities.actorRole!.version,
  );
  expect(serviceAfter.profile.identity_hash).toBe(
    serviceBefore.profile.identity_hash,
  );
  // The member lost its grant, so the skill is no longer effective.
  expect(memberAfter.profile.runtime_policy.skills.ids).toEqual([]);
});

test('workspace binding rejects member-type profiles', () => {
  const memberProfile = db.createAgentProfile({
    orgId,
    ownerUserId: 'u1',
    name: 'Session Only',
    runAs: 'member',
    serviceGrants: [],
  });
  expect(() =>
    assignWorkspaceAgentProfile('workspace-folder', memberProfile.id),
  ).toThrow(/Member-type AgentProfile/);
});

test('a session-level selection wins over the workspace binding', () => {
  const serviceProfile = db.createAgentProfile({
    orgId,
    ownerUserId: 'u1',
    name: 'Workspace Agent',
    runAs: 'service',
  });
  const sessionProfile = db.createAgentProfile({
    orgId,
    ownerUserId: 'u1',
    name: 'Session Agent',
    runAs: 'service',
  });
  assignWorkspaceAgentProfile('folder-with-session', serviceProfile.id);
  db.createAgent({
    id: 'agent-1',
    group_folder: 'folder-with-session',
    chat_jid: 'web:session',
    name: 'Conversation',
    prompt: 'hi',
    status: 'completed',
    kind: 'conversation',
    created_by: 'u1',
    agent_profile_id: sessionProfile.id,
    created_at: now,
  } as Parameters<typeof db.createAgent>[0]);

  expect(
    db.getAgentProfileForWorkspace('folder-with-session', 'u1', 'agent-1')?.id,
  ).toBe(sessionProfile.id);
  expect(db.getAgentProfileForWorkspace('folder-with-session', 'u1')?.id).toBe(
    serviceProfile.id,
  );
});

test('the member actor is always the creator and must match the turn source', () => {
  // Web: only the creator may drive the turn.
  expect(
    resolveOrgCapabilityActorUserId({
      runtimeAgentId: 'creator-session',
      webSenderUserId: 'u1',
    }),
  ).toBe('u1');
  expect(
    resolveOrgCapabilityActorUserId({
      runtimeAgentId: 'creator-session',
      webSenderUserId: 'u2',
    }),
  ).toBeNull();
  // No source information is not a reason to fall back to the creator.
  expect(
    resolveOrgCapabilityActorUserId({ runtimeAgentId: 'creator-session' }),
  ).toBeNull();
});

test('IM direct messages must resolve to the creator', () => {
  const store = db.getOrgStore();
  const account = db.createChannelAccount({
    org_id: orgId,
    owner_user_id: 'u1',
    provider: 'telegram',
    name: 'Personal bot',
    secret_ref: 'secret:tg',
  });
  expect(
    store.bindOrgMemberImIdentity(orgId, 'u1', {
      channel_account_id: account.id,
      native_sender_id: 'tg-42',
    }),
  ).toMatchObject({ user_id: 'u1' });

  const p2p = {
    chat: { type: 'p2p' },
    channelAccountId: account.id,
    sender: { openId: 'tg-42' },
  };
  expect(
    resolveConversationMemberActorUserId({
      runtimeAgentId: 'creator-session',
      channelContext: p2p,
    }),
  ).toBe('u1');
  expect(
    resolveConversationMemberActorUserId({
      runtimeAgentId: 'creator-session',
      channelContext: { ...p2p, sender: { openId: 'tg-unknown' } },
    }),
  ).toBeNull();
  // A different member bound to the same account cannot borrow the session.
  expect(
    resolveConversationMemberActorUserId({
      runtimeAgentId: 'creator-session',
      channelContext: {
        ...p2p,
        channelAccountId: otherMemberAccount.id,
        sender: { openId: 'tg-99' },
      },
    }),
  ).toBeNull();
});

test('IM groups and topics never run a member-type conversation', () => {
  for (const type of ['group', 'topic']) {
    expect(
      resolveConversationMemberActorUserId({
        runtimeAgentId: 'creator-session',
        channelContext: { chat: { type }, channelAccountId: 'account-x' },
      }),
    ).toBeNull();
  }
});

test('Web turns are accepted only when every message came from the creator', () => {
  expect(
    resolveConversationMemberActorUserId({
      runtimeAgentId: 'creator-session',
      messageSenders: ['u1', 'u1', '__system__'],
    }),
  ).toBe('u1');
  expect(
    resolveConversationMemberActorUserId({
      runtimeAgentId: 'creator-session',
      messageSenders: ['u1', 'u2'],
    }),
  ).toBeNull();
});
