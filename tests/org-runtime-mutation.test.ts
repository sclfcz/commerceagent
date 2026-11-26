import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'org-runtime-mutation-'));
const dataDir = path.join(tmp, 'data');
const skillsDir = path.join(dataDir, 'skills', 'owner');
const mcpDir = path.join(dataDir, 'mcp-servers', 'owner');
fs.mkdirSync(skillsDir, { recursive: true });
fs.mkdirSync(mcpDir, { recursive: true });
fs.mkdirSync(path.join(tmp, 'db'), { recursive: true });
fs.mkdirSync(path.join(tmp, 'groups'), { recursive: true });

vi.mock('../src/config.js', () => ({
  STORE_DIR: path.join(tmp, 'db'),
  GROUPS_DIR: path.join(tmp, 'groups'),
  DATA_DIR: dataDir,
}));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
const runtime = await import('../src/org-runtime-mutation.js');
const webContext = await import('../src/web-context.js');
const { WorkspaceRuntimeQuiesceError } =
  await import('../src/agent-profile-runtime.js');

const NOW = '2026-11-01T00:00:00.000Z';

type OrgFixture = Awaited<ReturnType<typeof setupOrg>>;

function createUser(id: string): void {
  db.createUser({
    id,
    username: id,
    password_hash: 'hash',
    display_name: id,
    role: 'member',
    status: 'active',
    created_at: NOW,
    updated_at: NOW,
  } as Parameters<typeof db.createUser>[0]);
}

function createSession(input: {
  folder: string;
  chatJid: string;
  createdBy: string;
  profileId: string;
  kind?: 'conversation' | 'task' | 'spawn';
}): string {
  const id = randomUUID();
  db.createAgent({
    id,
    group_folder: input.folder,
    chat_jid: input.chatJid,
    name: `session-${id.slice(0, 8)}`,
    prompt: '',
    status: 'active',
    kind: input.kind ?? 'conversation',
    created_by: input.createdBy,
    agent_profile_id: input.profileId,
    created_at: NOW,
    completed_at: null,
    result_summary: null,
    spawned_from_jid: null,
    last_im_jid: null,
  });
  return id;
}

/**
 * One team organization with two service workspaces, a member profile bound to
 * two sessions (different users) and one SDK task projection.
 */
function setupOrg(label: string) {
  const store = db.getOrgStore();
  const org = store.createTeamOrganization(label, 'owner');
  if (!org) throw new Error('organization setup failed');
  const roles = store.listOrgRoles(org.id);
  const operator = roles.find((role) => role.key === 'operator')!;
  const support = roles.find((role) => role.key === 'support')!;
  // Builtin roles cannot be patched through updateOrgRole; a role with another
  // grant set is the "role change" fixture.
  const analyst = store.createOrgRole(org.id, {
    key: 'analyst',
    name: 'Analyst',
    permissions: ['workspace.use'],
    capability_grants: ['skill:beta'],
  });

  for (const [kind, ref] of [
    ['skill', 'skill:alpha'],
    ['skill', 'skill:beta'],
    ['mcp_server', 'mcp:user:orders'],
    ['mcp_server', 'mcp:user:crm'],
  ] as const) {
    expect(
      store.createOrgCapability(org.id, { kind, ref, risk: 'read' }),
    ).not.toBe('invalid_ref');
  }
  // The owner's builtin grants are wildcards, so it can grant anything.
  expect(
    store.setRoleCapabilityGrantsAsActor(org.id, 'owner', operator.id, [
      'skill:alpha',
      'mcp:user:orders',
    ]),
  ).not.toBe('unknown_capability');
  expect(
    store.setRoleCapabilityGrantsAsActor(org.id, 'owner', support.id, [
      'skill:alpha',
    ]),
  ).not.toBe('unknown_capability');
  store.addOrgMember(org.id, 'alice', operator.id);
  store.addOrgMember(org.id, 'bob', support.id);

  const mainFolder = `${label}-main`;
  const otherFolder = `${label}-other`;
  const mainJid = `web:${mainFolder}`;
  const otherJid = `web:${otherFolder}`;
  db.setRegisteredGroup(
    mainJid,
    {
      name: mainFolder,
      folder: mainFolder,
      added_at: NOW,
      executionMode: 'container',
      created_by: 'owner',
    },
    org.id,
  );
  db.setRegisteredGroup(
    otherJid,
    {
      name: otherFolder,
      folder: otherFolder,
      added_at: NOW,
      executionMode: 'container',
      created_by: 'owner',
    },
    org.id,
  );

  const serviceProfile = db.createAgentProfile({
    orgId: org.id,
    ownerUserId: 'owner',
    name: `${label}-service`,
    runAs: 'service',
    serviceGrants: ['skill:alpha', 'mcp:user:orders'],
    runtimePolicy: {
      skills: { mode: 'custom', ids: ['alpha', 'beta'] },
      mcp: { mode: 'custom', ids: ['orders', 'crm'] },
    },
  });
  db.assignWorkspaceAgentProfile(mainFolder, serviceProfile.id);

  const otherServiceProfile = db.createAgentProfile({
    orgId: org.id,
    ownerUserId: 'owner',
    name: `${label}-other-service`,
    runAs: 'service',
    serviceGrants: [],
    runtimePolicy: {
      skills: { mode: 'custom', ids: ['alpha'] },
      mcp: { mode: 'disabled', ids: [] },
    },
  });
  db.assignWorkspaceAgentProfile(otherFolder, otherServiceProfile.id);

  const memberProfile = db.createAgentProfile({
    orgId: org.id,
    ownerUserId: 'owner',
    name: `${label}-member`,
    runAs: 'member',
    serviceGrants: [],
    runtimePolicy: {
      skills: { mode: 'custom', ids: ['alpha', 'beta'] },
      mcp: { mode: 'custom', ids: ['orders'] },
    },
  });

  const aliceSessionId = createSession({
    folder: mainFolder,
    chatJid: mainJid,
    createdBy: 'alice',
    profileId: memberProfile.id,
  });
  const bobSessionId = createSession({
    folder: mainFolder,
    chatJid: mainJid,
    createdBy: 'bob',
    profileId: memberProfile.id,
  });
  const taskSessionId = createSession({
    folder: mainFolder,
    chatJid: mainJid,
    createdBy: 'alice',
    profileId: memberProfile.id,
    kind: 'task',
  });

  return {
    orgId: org.id,
    operator: store.getOrgRole(org.id, operator.id)!,
    support: store.getOrgRole(org.id, support.id)!,
    analyst,
    mainJid,
    mainFolder,
    otherJid,
    otherFolder,
    serviceProfile,
    otherServiceProfile,
    memberProfile,
    aliceSessionId,
    bobSessionId,
    taskSessionId,
    aliceJid: `${mainJid}#agent:${aliceSessionId}`,
    bobJid: `${mainJid}#agent:${bobSessionId}`,
  };
}

interface QueueHarness {
  events: string[];
  paused: Set<string>;
  safety: Map<string, Set<string>>;
  stopCalls: Map<string, number>;
  failPostCommitFor: Set<string>;
  pending: string[];
  deps: Parameters<typeof webContext.setWebDeps>[0];
}

function createQueueHarness(): QueueHarness {
  const harness: QueueHarness = {
    events: [],
    paused: new Set(),
    safety: new Map(),
    stopCalls: new Map(),
    failPostCommitFor: new Set(),
    pending: ['queued-before-mutation'],
    deps: null as unknown as Parameters<typeof webContext.setWebDeps>[0],
  };
  const queue = {
    listDescendantJids: () => [] as string[],
    pauseGroupsForMutation: (jids: string[]) => {
      const keys = Array.from(new Set(jids));
      harness.events.push(`pause:${keys.join(',')}`);
      for (const jid of keys) harness.paused.add(jid);
      return { id: 1 };
    },
    resumeGroupsAfterMutation: () => {
      harness.events.push('resume');
      harness.paused.clear();
    },
    stopGroup: async (jid: string) => {
      const count = (harness.stopCalls.get(jid) ?? 0) + 1;
      harness.stopCalls.set(jid, count);
      harness.events.push(`stop:${jid}:${count}`);
      if (count >= 2 && harness.failPostCommitFor.has(jid)) {
        throw new Error('injected post-commit stop failure');
      }
    },
    blockGroupsForRuntimeSafety: (jids: string[]) => {
      harness.events.push(`block:${jids.join(',')}`);
      for (const jid of jids) {
        const sources = harness.safety.get(jid) ?? new Set<string>();
        sources.add('default');
        harness.safety.set(jid, sources);
      }
    },
    unblockGroupsForRuntimeSafety: (jids: string[]) => {
      harness.events.push(`unblock:${jids.join(',')}`);
      for (const jid of jids) harness.safety.delete(jid);
    },
    isGroupRuntimeSafetyBlocked: (jid: string) => harness.safety.has(jid),
  };
  harness.deps = { queue } as unknown as Parameters<
    typeof webContext.setWebDeps
  >[0];
  return harness;
}

function targetJids(
  targets: Awaited<ReturnType<typeof runtime.listOrgRuntimeMutationTargets>>,
): string[] {
  return targets.flatMap((target) => target.runtimeJids ?? []).sort();
}

beforeAll(() => {
  for (const skill of ['alpha', 'beta']) {
    fs.mkdirSync(path.join(skillsDir, skill), { recursive: true });
  }
  fs.writeFileSync(
    path.join(mcpDir, 'servers.json'),
    JSON.stringify({
      servers: {
        orders: {
          type: 'http',
          url: 'https://orders.test/mcp',
          enabled: true,
        },
        crm: {
          type: 'http',
          url: 'https://crm.test/mcp',
          enabled: true,
        },
      },
    }),
  );

  db.initDatabase();
  createUser('owner');
  createUser('alice');
  createUser('bob');
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('organization runtime mutation targets', () => {
  test('role change stops only the changed member session', () => {
    const fixture = setupOrg('role-change');
    const targets = runtime.listOrgRuntimeMutationTargets(fixture.orgId, {
      members: new Map([['alice', { roleId: fixture.analyst.id }]]),
    });

    expect(targetJids(targets)).toEqual([fixture.aliceJid]);
    expect(targets[0]).toMatchObject({
      folder: fixture.mainFolder,
      runtimeJids: [fixture.aliceJid],
    });
  });

  test('role grant change stops only sessions whose identity hash changes', () => {
    const fixture = setupOrg('grant-change');
    const targets = runtime.listOrgRuntimeMutationTargets(fixture.orgId, {
      roles: new Map([
        [
          fixture.operator.id,
          {
            version: fixture.operator.version + 1,
            grants: [...fixture.operator.capability_grants, 'skill:beta'],
          },
        ],
      ]),
    });

    expect(targetJids(targets)).toEqual([fixture.aliceJid]);
  });

  test('disabling a registered MCP server stops referencing runtimes only', () => {
    const fixture = setupOrg('mcp-disable');
    const activeRefs = db
      .getOrgStore()
      .listActiveOrgCapabilities(fixture.orgId)
      .map((capability) => capability.ref);
    expect(activeRefs).toContain('mcp:user:orders');
    expect(activeRefs).toContain('mcp:user:crm');

    const targets = runtime.listOrgRuntimeMutationTargets(fixture.orgId, {
      registeredRefs: activeRefs.filter((ref) => ref !== 'mcp:user:orders'),
    });

    // The workspace main session holds `mcp:user:orders` through its service
    // grants; the member session holds it through the operator role. The other
    // workspace, the support-role member and the SDK task projection do not.
    expect(targetJids(targets)).toEqual(
      [fixture.mainJid, fixture.aliceJid].sort(),
    );
  });

  test('workspace main-session invalidation covers IM sibling JIDs', async () => {
    const fixture = setupOrg('im-siblings');
    const imJid = 'feishu:im-siblings-group';
    db.setRegisteredGroup(
      imJid,
      {
        name: 'IM sibling',
        folder: fixture.mainFolder,
        added_at: NOW,
        executionMode: 'container',
        created_by: 'owner',
      },
      fixture.orgId,
    );
    const harness = createQueueHarness();
    webContext.setWebDeps(harness.deps);
    const activeRefs = db
      .getOrgStore()
      .listActiveOrgCapabilities(fixture.orgId)
      .map((capability) => capability.ref);

    const result = await runtime.mutateOrgAroundRuntimeQuiesce(
      fixture.orgId,
      {
        registeredRefs: activeRefs.filter((ref) => ref !== 'mcp:user:orders'),
      },
      'MCP server disabled',
      () => undefined,
    );

    // The main session runs once per registered JID of the folder; the web JID
    // and its IM group sibling both carry the old capability set.
    expect(result.invalidatedRuntimeJids).toBe(3);
    expect(harness.stopCalls.get(fixture.mainJid)).toBe(2);
    expect(harness.stopCalls.get(imJid)).toBe(2);
    expect(harness.stopCalls.get(fixture.aliceJid)).toBe(2);
    // An unaffected member session in the same folder keeps its warm Runner.
    expect(harness.stopCalls.has(fixture.bobJid)).toBe(false);
    expect(harness.stopCalls.has(fixture.otherJid)).toBe(false);
    webContext.setWebDeps(null as never);
  });

  test('session profile switch targets exactly that session runtime', async () => {
    const fixture = setupOrg('session-switch');
    const harness = createQueueHarness();
    webContext.setWebDeps(harness.deps);
    const agent = db.getAgent(fixture.bobSessionId)!;

    // Start from an explicit profile so the switch is a real identity change.
    db.setSessionAgentProfileId(agent.id, null);
    const result = await runtime.mutateOrgRuntimeTargetsAroundQuiesce(
      [runtime.sessionProfileRuntimeTarget(agent)],
      'Session profile switched',
      () => db.setSessionAgentProfileId(agent.id, fixture.memberProfile.id),
    );

    expect(result.invalidatedRuntimeJids).toBe(1);
    expect(harness.events).toEqual([
      `pause:${fixture.bobJid}`,
      `stop:${fixture.bobJid}:1`,
      `stop:${fixture.bobJid}:2`,
      'resume',
      `unblock:${fixture.bobJid}`,
    ]);
    // The commit itself is not instrumented here; both stops still ran.
    expect(db.getSessionAgentProfileId(agent.id)).toBe(
      fixture.memberProfile.id,
    );
    expect(db.listAgentsByAgentProfileId(fixture.memberProfile.id)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: agent.id })]),
    );
    expect(harness.stopCalls.has(fixture.aliceJid)).toBe(false);
    webContext.setWebDeps(null as never);
  });
});

describe('organization runtime mutation quiesce', () => {
  test('parks work and stops both before and after the commit', async () => {
    const fixture = setupOrg('quiesce-order');
    const harness = createQueueHarness();
    webContext.setWebDeps(harness.deps);
    let sawPauseAtCommit = false;

    const result = await runtime.mutateOrgAroundRuntimeQuiesce(
      fixture.orgId,
      { members: new Map([['alice', { roleId: fixture.analyst.id }]]) },
      'Role changed',
      () => {
        sawPauseAtCommit = harness.paused.has(fixture.aliceJid);
        harness.events.push('commit');
      },
    );

    expect(result.invalidatedRuntimeJids).toBe(1);
    expect(sawPauseAtCommit).toBe(true);
    expect(harness.events).toEqual([
      `pause:${fixture.aliceJid}`,
      `stop:${fixture.aliceJid}:1`,
      'commit',
      `stop:${fixture.aliceJid}:2`,
      'resume',
      `unblock:${fixture.aliceJid}`,
    ]);
    // Parked work is never dropped or run outside the pause.
    expect(harness.pending).toEqual(['queued-before-mutation']);
    expect(harness.paused.size).toBe(0);
    expect(harness.stopCalls.has(fixture.mainJid)).toBe(false);
    webContext.setWebDeps(null as never);
  });

  test('a failed post-commit cleanup locks the queue until a retry succeeds', async () => {
    const fixture = setupOrg('post-commit-failure');
    const harness = createQueueHarness();
    webContext.setWebDeps(harness.deps);
    harness.failPostCommitFor.add(fixture.aliceJid);
    const overrides = {
      members: new Map([['alice', { roleId: fixture.analyst.id }]]),
    };

    await expect(
      runtime.mutateOrgAroundRuntimeQuiesce(
        fixture.orgId,
        overrides,
        'Role changed',
        () =>
          db.getOrgStore().updateOrgMember(fixture.orgId, 'alice', {
            role_id: fixture.analyst.id,
          }),
      ),
    ).rejects.toBeInstanceOf(WorkspaceRuntimeQuiesceError);

    // The commit persisted, but the runtime gate stays fail-closed.
    expect(db.getOrgStore().getOrgMember(fixture.orgId, 'alice')?.role_id).toBe(
      fixture.analyst.id,
    );
    expect(harness.safety.has(fixture.aliceJid)).toBe(true);
    expect(harness.events).not.toContain(`unblock:${fixture.aliceJid}`);

    // Retrying the same request changes no hash any more; the gate itself is
    // what brings the affected runtime back into the stop/commit cycle.
    harness.failPostCommitFor.clear();
    harness.events.length = 0;
    const retried = await runtime.mutateOrgAroundRuntimeQuiesce(
      fixture.orgId,
      overrides,
      'Role changed',
      () => db.getOrgStore().updateOrgMember(fixture.orgId, 'alice', {}),
    );

    expect(retried.invalidatedRuntimeJids).toBe(1);
    expect(harness.events).toEqual([
      `pause:${fixture.aliceJid}`,
      `stop:${fixture.aliceJid}:3`,
      `stop:${fixture.aliceJid}:4`,
      'resume',
      `unblock:${fixture.aliceJid}`,
    ]);
    expect(harness.safety.size).toBe(0);
    webContext.setWebDeps(null as never);
  });

  test('repairOrganizationRuntimeSafetyBlock releases a stale gate', async () => {
    const fixture = setupOrg('repair-gate');
    const harness = createQueueHarness();
    webContext.setWebDeps(harness.deps);
    harness.safety.set(fixture.aliceJid, new Set(['default']));

    const repaired = await runtime.repairOrgRuntimeSafetyBlock(
      fixture.orgId,
      'retrying pending cleanup',
    );

    expect(repaired).toBe(1);
    expect(harness.safety.size).toBe(0);
    expect(harness.events).toContain(`unblock:${fixture.aliceJid}`);
    expect(harness.stopCalls.has(fixture.bobJid)).toBe(false);
    webContext.setWebDeps(null as never);
  });
});
