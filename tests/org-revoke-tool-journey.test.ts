/**
 * End-to-end organization capability journey through the real HTTP routers.
 *
 * The Product E2E cannot run this chain (team workspaces are container-only,
 * there is no fake Runner hook and no organization-change WebSocket event), so
 * this test covers the server side without a Provider call:
 *
 *   owner creates the team and a limited role → invites the operator →
 *   operator redeems and creates a member-identity conversation →
 *   the run can call `refund_order` → owner revokes the tool grant →
 *   the P3 invalidation target includes that session → the next resolution
 *   disallows the tool, the identity hash changes, continuity plans a refresh
 *   notice → the operator still cannot edit Agent profiles.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'org-revoke-tool-'));
const dataDir = path.join(tmp, 'data');
const storeDir = path.join(tmp, 'db');
const groupsDir = path.join(tmp, 'groups');
fs.mkdirSync(storeDir, { recursive: true });
fs.mkdirSync(groupsDir, { recursive: true });

vi.mock('../src/config.js', () => ({
  STORE_DIR: storeDir,
  GROUPS_DIR: groupsDir,
  DATA_DIR: dataDir,
}));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../src/middleware/auth.ts', () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set('user', {
      id: process.env.JOURNEY_USER ?? 'owner',
      username: process.env.JOURNEY_USER ?? 'owner',
      role: 'member',
      status: 'active',
      permissions: [],
    });
    return next();
  },
}));
vi.mock('../src/web.js', () => ({
  broadcastAgentStatus: () => {},
  broadcastAgentRemoved: () => {},
}));

const db = await import('../src/db.js');
const orgRoutes = (await import('../src/routes/orgs.js')).orgRoutes;
const agentRoutes = (await import('../src/routes/agents.js')).default;
const agentProfileRoutes = (await import('../src/routes/agent-profiles.js'))
  .default;
const { resolveOrgEffectiveAgentProfile } =
  await import('../src/org-effective-capabilities.js');
const { toContainerAgentProfile } =
  await import('../src/container-agent-profile.js');
const { listOrgRuntimeMutationTargets } =
  await import('../src/org-runtime-mutation.js');
const { planAgentProfileSessionContinuity, buildAgentProfileRefreshNotice } =
  await import('../src/session-continuity.js');
const { setWebDeps } = await import('../src/web-context.js');

const NOW = '2026-11-01T00:00:00.000Z';
const OWNER = 'owner';
const OPERATOR = 'operator';
const SERVER_REF = 'mcp:user:orders';
const TOOL_REF = 'mcp:user:orders#refund_order';
// A server-level grant covers every tool of that server, so a per-tool revoke
// is only meaningful when the role holds tool-level grants. `list_orders`
// keeps the server mounted; `refund_order` is the tool being taken away.
const KEEP_TOOL_REF = 'mcp:user:orders#list_orders';
const SDK_TOOL = 'mcp__orders__refund_order';
const SDK_KEEP_TOOL = 'mcp__orders__list_orders';
const GROUP_JID = 'web:org-revoke-tool';
const GROUP_FOLDER = 'org-revoke-tool';

let teamOrgId: string;
let operatorRoleId: string;
let memberProfileId: string;
let sessionAgentId: string;

function as(userId: string) {
  process.env.JOURNEY_USER = userId;
}

async function call(
  router: { request: typeof orgRoutes.request },
  method: string,
  url: string,
  body?: unknown,
): Promise<Response> {
  return router.request(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/** Minimal queue so P3 quiesce reports exactly which runtimes it stopped. */
function installRuntimeQueue() {
  const stopped: string[] = [];
  const queue = {
    listDescendantJids: () => [] as string[],
    pauseGroupsForMutation: () => ({ id: 1 }),
    resumeGroupsAfterMutation: () => {},
    stopGroup: async (jid: string) => {
      stopped.push(jid);
    },
    blockGroupsForRuntimeSafety: () => {},
    unblockGroupsForRuntimeSafety: () => {},
    isGroupRuntimeSafetyBlocked: () => false,
  };
  setWebDeps({ queue } as unknown as Parameters<typeof setWebDeps>[0]);
  return stopped;
}

beforeAll(() => {
  // The organization owner is the MCP catalogue owner used by every
  // capability validation and resolution in this test.
  const mcpDir = path.join(dataDir, 'mcp-servers', OWNER);
  fs.mkdirSync(mcpDir, { recursive: true });
  fs.writeFileSync(
    path.join(mcpDir, 'servers.json'),
    JSON.stringify({
      servers: {
        orders: {
          type: 'http',
          url: 'https://orders.test/mcp',
          enabled: true,
        },
      },
    }),
  );

  db.initDatabase();
  for (const id of [OWNER, OPERATOR]) {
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
  as(OWNER);
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('owner revokes a tool from the operator role and the session loses it', async () => {
  // 1. Team organization, a role that may open a conversation but may not edit
  //    Agent profiles, then an invite redeemed by the operator.
  const createdOrg = await call(orgRoutes, 'POST', '/', { name: '示例商家' });
  expect(createdOrg.status).toBe(201);
  teamOrgId = (await json<{ org: { id: string } }>(createdOrg)).org.id;

  const createdRole = await call(orgRoutes, 'POST', `/${teamOrgId}/roles`, {
    key: 'operator-lite',
    name: '运营专员',
    permissions: ['workspace.use', 'agent.use', 'workspace.edit'],
  });
  expect(createdRole.status).toBe(201);
  operatorRoleId = (await json<{ role: { id: string } }>(createdRole)).role.id;

  const issued = await call(orgRoutes, 'POST', `/${teamOrgId}/invites`, {
    role_id: operatorRoleId,
  });
  expect(issued.status).toBe(201);
  const { code } = await json<{ code: string }>(issued);

  as(OPERATOR);
  const redeemed = await call(orgRoutes, 'POST', '/invites/redeem', {
    code,
  });
  expect(redeemed.status).toBe(200);

  // 2. Register the MCP server and one tool-level capability, grant both to the
  //    operator role.
  as(OWNER);
  for (const [kind, ref] of [
    ['mcp_server', SERVER_REF],
    ['mcp_tool', TOOL_REF],
    ['mcp_tool', KEEP_TOOL_REF],
  ] as const) {
    const registered = await call(
      orgRoutes,
      'POST',
      `/${teamOrgId}/capabilities`,
      { kind, ref, risk: kind === 'mcp_tool' ? 'money' : 'read' },
    );
    expect(registered.status).toBe(201);
  }
  const granted = await call(
    orgRoutes,
    'PUT',
    `/${teamOrgId}/roles/${operatorRoleId}/capability-grants`,
    { grants: [TOOL_REF, KEEP_TOOL_REF] },
  );
  expect(granted.status).toBe(200);
  expect(
    (await json<{ role: { capability_grants: string[] } }>(granted)).role
      .capability_grants,
  ).toEqual([KEEP_TOOL_REF, TOOL_REF]);

  // A member-identity profile owned by the organization owner.
  const createdProfile = await call(agentProfileRoutes, 'POST', '/', {
    name: '一对一客服',
    org_id: teamOrgId,
    run_as: 'member',
    runtime_policy: {
      skills: { mode: 'disabled', ids: [] },
      mcp: { mode: 'inherit', ids: [] },
    },
  });
  expect(createdProfile.status).toBe(201);
  memberProfileId = (await json<{ profile: { id: string } }>(createdProfile))
    .profile.id;

  db.setRegisteredGroup(
    GROUP_JID,
    {
      name: '示例商家工作区',
      folder: GROUP_FOLDER,
      added_at: NOW,
      executionMode: 'container',
      created_by: OWNER,
    } as Parameters<typeof db.setRegisteredGroup>[1],
    teamOrgId,
  );

  // 3. Operator creates the runtime session and binds the member profile.
  as(OPERATOR);
  const createdSession = await call(
    agentRoutes,
    'POST',
    `/${encodeURIComponent(GROUP_JID)}/agents`,
    { name: '运营会话' },
  );
  expect(createdSession.status).toBe(200);
  sessionAgentId = (await json<{ agent: { id: string } }>(createdSession)).agent
    .id;

  const bound = await call(
    agentRoutes,
    'PUT',
    `/${encodeURIComponent(GROUP_JID)}/agents/${sessionAgentId}/agent-profile`,
    { agent_profile_id: memberProfileId },
  );
  expect(bound.status).toBe(200);
  expect(db.getSessionAgentProfileId(sessionAgentId)).toBe(memberProfileId);

  const before = resolveOrgEffectiveAgentProfile(
    db.getAgentProfile(memberProfileId),
    { actorUserId: OPERATOR },
  )!;
  const beforeInput = toContainerAgentProfile(
    before.profile,
    before.capabilities,
  )!;
  expect(beforeInput.runAs).toBe('member');
  expect(beforeInput.disallowedTools ?? []).not.toContain(SDK_TOOL);
  expect(beforeInput.disallowedTools ?? []).not.toContain(SDK_KEEP_TOOL);
  const beforeHash = before.profile.identity_hash;

  // 4. The owner's revocation targets exactly this session.
  const sessionRuntimeJid = `${GROUP_JID}#agent:${sessionAgentId}`;
  const operatorRole = db.getOrgStore().getOrgRole(teamOrgId, operatorRoleId)!;
  const targets = listOrgRuntimeMutationTargets(teamOrgId, {
    roles: new Map([
      [
        operatorRoleId,
        { version: operatorRole.version + 1, grants: [KEEP_TOOL_REF] },
      ],
    ]),
  });
  expect(targets.flatMap((target) => target.runtimeJids ?? [])).toContain(
    sessionRuntimeJid,
  );

  const stopped = installRuntimeQueue();
  as(OWNER);
  const revoked = await call(
    orgRoutes,
    'PUT',
    `/${teamOrgId}/roles/${operatorRoleId}/capability-grants`,
    { grants: [KEEP_TOOL_REF] },
  );
  expect(revoked.status).toBe(200);
  const revokedBody = await json<{
    role: { capability_grants: string[] };
    invalidated_runtime_jids: number;
  }>(revoked);
  expect(revokedBody.role.capability_grants).toEqual([KEEP_TOOL_REF]);
  expect(revokedBody.invalidated_runtime_jids).toBe(1);
  expect(stopped).toContain(sessionRuntimeJid);

  // 5. Re-resolving the same run identity now blocks the tool, changes the
  //    identity hash and plans a configuration-refresh turn.
  const after = resolveOrgEffectiveAgentProfile(
    db.getAgentProfile(memberProfileId),
    {
      actorUserId: OPERATOR,
    },
  )!;
  const afterInput = toContainerAgentProfile(
    after.profile,
    after.capabilities,
  )!;
  expect(afterInput.disallowedTools ?? []).toContain(SDK_TOOL);
  expect(afterInput.disallowedTools ?? []).not.toContain(SDK_KEEP_TOOL);
  expect(after.capabilities.managedMcpServers).toEqual({
    system: [],
    user: ['orders'],
  });
  expect(after.capabilities.blocked).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ ref: TOOL_REF, reason: 'not_granted' }),
    ]),
  );
  expect(after.capabilities.grantedRefs).toEqual([KEEP_TOOL_REF]);
  expect(after.profile.identity_hash).not.toBe(beforeHash);

  const plan = planAgentProfileSessionContinuity(
    {
      agent_profile_id: memberProfileId,
      agent_profile_version: 1,
      identity_hash: beforeHash,
    },
    after.profile,
  );
  expect(plan).toEqual({ kind: 'refresh', profileSwitched: false });
  const notice = buildAgentProfileRefreshNotice(
    after.profile,
    plan as {
      kind: 'refresh';
      profileSwitched: boolean;
    },
  );
  expect(notice).toContain('的配置已更新');
  expect(notice).toContain('本轮起请按当前系统提示词、工具和能力工作');

  // 6. The operator has no `agent.edit`: the editor endpoint stays hidden.
  as(OPERATOR);
  const denied = await call(
    agentProfileRoutes,
    'PATCH',
    `/${memberProfileId}`,
    { name: 'attempted rename' },
  );
  expect(denied.status).toBe(404);
});
