import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'routes-agent-profiles-'));
const tmpDataDir = path.join(tmpDir, 'data');
const tmpStoreDir = path.join(tmpDir, 'db');
const tmpGroupsDir = path.join(tmpDir, 'groups');
fs.mkdirSync(tmpStoreDir, { recursive: true });
fs.mkdirSync(tmpGroupsDir, { recursive: true });

vi.mock('../src/config.js', async () => ({
  STORE_DIR: tmpStoreDir,
  GROUPS_DIR: tmpGroupsDir,
  DATA_DIR: tmpDataDir,
  ASSISTANT_NAME: 'CommerceAgent Test',
}));

vi.mock('../src/logger.js', () => ({
  logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
}));

vi.mock('../src/agent-profile-generator.js', () => ({
  generateAgentProfileDraft: vi.fn(async (description: string) => ({
    name: description.includes('评审') ? '代码评审 Agent' : 'AI Agent',
    identity_prompt: `根据描述生成：${description}`,
  })),
  refineAgentProfilePrompt: vi.fn(
    async ({
      currentPrompt,
      message,
    }: {
      currentPrompt: string;
      message: string;
    }) => ({
      reply: `已按要求调整：${message}`,
      identity_prompt: `${currentPrompt}\n新增要求：${message}`.trim(),
    }),
  ),
}));

vi.mock('../src/middleware/auth.ts', () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set('user', {
      id: 'routes-agent-user',
      username: 'routes-agent-user',
      role: c.req.header('x-test-role') === 'admin' ? 'admin' : 'member',
      permissions: [],
    });
    return next();
  },
}));

const db = await import('../src/db.js');
const runtimeConfig = await import('../src/runtime-config.js');
const continuity = await import('../src/session-continuity.js');
const webContext = await import('../src/web-context.js');
const agentProfileRuntime = await import('../src/agent-profile-runtime.js');
const routeModule = await import('../src/routes/agent-profiles.js');
const routes = routeModule.default;

beforeAll(() => {
  db.initDatabase();
  const now = new Date().toISOString();
  db.createUser({
    id: 'routes-agent-user',
    username: 'routes-agent-user',
    password_hash: 'hash',
    display_name: 'Routes Agent User',
    role: 'member',
    status: 'active',
    created_at: now,
    updated_at: now,
    must_change_password: false,
  });
  const skillDir = path.join(
    tmpDataDir,
    'skills',
    'routes-agent-user',
    'research',
  );
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: Research\ndescription: Test research skill\n---\n',
  );
  const mcpDir = path.join(tmpDataDir, 'mcp-servers', 'routes-agent-user');
  fs.mkdirSync(mcpDir, { recursive: true });
  fs.writeFileSync(
    path.join(mcpDir, 'servers.json'),
    JSON.stringify({
      servers: {
        github: {
          command: 'node',
          args: ['github-mcp.js'],
          enabled: true,
          addedAt: '2026-07-10T00:00:00.000Z',
        },
      },
    }),
  );
  const systemMcpDir = path.join(tmpDataDir, 'mcp-servers', 'system');
  fs.mkdirSync(systemMcpDir, { recursive: true });
  fs.writeFileSync(
    path.join(systemMcpDir, 'servers.json'),
    JSON.stringify({
      servers: {
        platform: {
          command: 'platform-mcp',
          enabled: true,
          memberAccess: 'shared',
          addedAt: '2026-07-10T00:00:00.000Z',
        },
        vault: {
          command: 'vault-mcp',
          enabled: true,
          memberAccess: 'admin_only',
          addedAt: '2026-07-10T00:00:00.000Z',
        },
      },
    }),
  );
  fs.writeFileSync(
    path.join(systemMcpDir, 'secrets.json'),
    JSON.stringify({
      servers: { vault: { env: { SYSTEM_TOKEN: 'system-secret' } } },
    }),
  );
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('/api/agent-profiles routes', () => {
  test('GET returns the default AgentProfile', async () => {
    const res = await routes.request('/', { method: 'GET' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profiles).toHaveLength(1);
    expect(body.profiles[0].is_default).toBe(true);
    expect(body.profiles[0].runtime_policy.reasoning).toEqual({
      effort: 'inherit',
    });
    expect(body.profiles[0].runtime_policy.context).toEqual({
      source: 'managed',
      auto_compact_window: 0,
      auto_compact_percentage: 0,
    });
    expect(body.profiles[0].effective_runtime_policy).toEqual(
      body.profiles[0].runtime_policy,
    );
  });

  test('lists model configurations and persists an Agent selection', async () => {
    const inheritedDefault = runtimeConfig.createProvider({
      name: 'Default model config',
      type: 'official',
      anthropicApiKey: 'default-test-key',
      anthropicModel: 'claude-default-test',
      enabled: true,
    });
    const selectedModel = runtimeConfig.createProvider({
      name: 'Research model config',
      type: 'third_party',
      anthropicBaseUrl: 'https://models.example.test',
      anthropicAuthToken: 'research-test-token',
      anthropicModel: 'research-model',
      enabled: false,
    });
    runtimeConfig.setDefaultProvider(inheritedDefault.id);

    const listRes = await routes.request('/', { method: 'GET' });
    const listBody = await listRes.json();
    expect(listBody.default_model_config_id).toBe(inheritedDefault.id);
    expect(listBody.model_configs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: inheritedDefault.id,
          name: 'Default model config',
          is_default: true,
        }),
        expect.objectContaining({
          id: selectedModel.id,
          name: 'Research model config',
          enabled: false,
          is_default: false,
        }),
      ]),
    );

    const createRes = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Pinned Research Agent',
        model_config_id: selectedModel.id,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()).profile;
    expect(created.model_config_id).toBe(selectedModel.id);

    const inheritRes = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model_config_id: null }),
    });
    expect(inheritRes.status).toBe(200);
    expect((await inheritRes.json()).profile).toMatchObject({
      model_config_id: null,
      version: created.version + 1,
    });

    const invalidRes = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model_config_id: 'missing-model-config' }),
    });
    expect(invalidRes.status).toBe(400);
  });

  test('POST creates and PATCH updates an AgentProfile', async () => {
    const createdRes = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Research',
        identity_prompt: '用研究员方式回答。',
        include_claude_preset: false,
        runtime_policy: {
          skills: { mode: 'custom', ids: ['research'] },
          mcp: { mode: 'inherit', ids: [] },
        },
      }),
    });
    expect(createdRes.status).toBe(201);
    const createdBody = await createdRes.json();
    const created = createdBody.profile;
    expect(created.name).toBe('Research');
    expect(created.include_claude_preset).toBe(false);
    expect(created.runtime_policy).toMatchObject({
      context: {
        source: 'managed',
        auto_compact_window: 0,
        auto_compact_percentage: 0,
      },
      skills: { mode: 'custom', ids: ['research'] },
    });
    expect(created.version).toBe(1);

    const patchedRes = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Research Lead',
        identity_prompt: '先列证据，再给结论。',
        include_claude_preset: true,
        runtime_policy: {
          skills: { mode: 'disabled', ids: [] },
          mcp: { mode: 'custom', ids: ['github'] },
        },
      }),
    });
    expect(patchedRes.status).toBe(200);
    const patchedBody = await patchedRes.json();
    expect(patchedBody.profile.name).toBe('Research Lead');
    expect(patchedBody.profile.include_claude_preset).toBe(true);
    expect(patchedBody.profile.runtime_policy).toMatchObject({
      context: {
        source: 'managed',
        auto_compact_window: 0,
        auto_compact_percentage: 0,
      },
      skills: { mode: 'disabled', ids: [] },
      mcp: { mode: 'custom', ids: ['github'] },
    });
    expect(patchedBody.profile.version).toBe(2);
  });

  test('creates, patches, inherits, and validates Agent effort', async () => {
    const defaultProfile = db
      .listAgentProfilesForUser('routes-agent-user')
      .find((profile) => profile.is_default);
    expect(defaultProfile).toBeDefined();
    const defaultPatchRes = await routes.request(`/${defaultProfile!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { reasoning: { effort: 'medium' } },
      }),
    });
    expect(defaultPatchRes.status).toBe(200);
    expect(
      (await defaultPatchRes.json()).profile.runtime_policy.reasoning,
    ).toEqual({ effort: 'medium' });

    const createdRes = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Effort Agent',
        runtime_policy: { reasoning: { effort: 'high' } },
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()).profile;
    expect(created.runtime_policy.reasoning).toEqual({ effort: 'high' });

    const patchedRes = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { reasoning: { effort: 'xhigh' } },
      }),
    });
    expect(patchedRes.status).toBe(200);
    const patched = (await patchedRes.json()).profile;
    expect(patched.runtime_policy.reasoning).toEqual({ effort: 'xhigh' });
    expect(patched.version).toBe(created.version + 1);

    const inheritedRes = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { reasoning: { effort: 'inherit' } },
      }),
    });
    expect(inheritedRes.status).toBe(200);
    expect(
      (await inheritedRes.json()).profile.runtime_policy.reasoning,
    ).toEqual({ effort: 'inherit' });

    const invalidRes = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { reasoning: { effort: 'turbo' } },
      }),
    });
    expect(invalidRes.status).toBe(400);

    const restoreDefaultRes = await routes.request(`/${defaultProfile!.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { reasoning: { effort: 'inherit' } },
      }),
    });
    expect(restoreDefaultRes.status).toBe(200);
  });

  test('keeps legacy all-in-one prompt payloads compatible while complete payloads use IDENTITY', async () => {
    const createdRes = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Legacy Prompt Client',
        identity_prompt: 'legacy operating instructions',
        include_claude_preset: false,
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()).profile;
    expect(created).toMatchObject({
      identity_prompt: '',
      agents_prompt: 'legacy operating instructions',
      prompt_mode: 'replace',
    });

    const legacyPatch = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        identity_prompt: 'updated legacy operating instructions',
      }),
    });
    expect(legacyPatch.status).toBe(200);
    const legacyUpdated = (await legacyPatch.json()).profile;
    expect(legacyUpdated).toMatchObject({
      identity_prompt: '',
      agents_prompt: 'updated legacy operating instructions',
      version: created.version + 1,
    });

    // The four-part editor always sends all sections plus prompt_mode. That
    // explicit shape disambiguates its narrow IDENTITY field from the legacy
    // client's historical all-in-one `identity_prompt` field.
    const completePatch = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        identity_prompt: 'narrow identity',
        soul_prompt: '',
        agents_prompt: legacyUpdated.agents_prompt,
        tools_prompt: '',
        prompt_mode: legacyUpdated.prompt_mode,
      }),
    });
    expect(completePatch.status).toBe(200);
    expect((await completePatch.json()).profile).toMatchObject({
      identity_prompt: 'narrow identity',
      agents_prompt: 'updated legacy operating instructions',
      version: legacyUpdated.version + 1,
    });

    const modernIdentityOnlyPatch = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt_schema_version: 2,
        identity_prompt: 'modern partial identity',
      }),
    });
    expect(modernIdentityOnlyPatch.status).toBe(200);
    expect((await modernIdentityOnlyPatch.json()).profile).toMatchObject({
      identity_prompt: 'modern partial identity',
      agents_prompt: 'updated legacy operating instructions',
      version: legacyUpdated.version + 2,
    });
  });

  test('accepts source-qualified system MCP and keeps bare ids user-scoped', async () => {
    const response = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Scoped MCP Agent',
        runtime_policy: {
          mcp: { mode: 'custom', ids: ['system:platform', 'github'] },
        },
      }),
    });
    expect(response.status).toBe(201);
    expect((await response.json()).profile.runtime_policy.mcp).toEqual({
      mode: 'custom',
      ids: ['system:platform', 'github'],
    });
  });

  test('rejects admin-only system MCP for members with an explicit reason but allows admins', async () => {
    const memberResponse = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Restricted System MCP Agent',
        runtime_policy: {
          mcp: { mode: 'custom', ids: ['system:vault'] },
        },
      }),
    });
    expect(memberResponse.status).toBe(400);
    expect(await memberResponse.json()).toMatchObject({
      invalid_runtime_policy: {
        mcp: ['system:vault'],
        restricted_system_mcp: ['system:vault'],
      },
    });

    const adminResponse = await routes.request('/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-test-role': 'admin',
      },
      body: JSON.stringify({
        name: 'Admin System MCP Agent',
        runtime_policy: {
          mcp: { mode: 'custom', ids: ['system:vault'] },
        },
      }),
    });
    expect(adminResponse.status).toBe(201);
  });

  test('rejects AgentProfile model policy because models are configured by providers', async () => {
    const res = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'No Model Policy',
        identity_prompt: '不要在 Agent 层设置模型。',
        runtime_policy: {
          model: 'claude-opus-4-1',
        },
      }),
    });

    expect(res.status).toBe(400);
  });

  test('rejects Agent Provider because Provider selection is session-owned', async () => {
    const res = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'No Provider Policy',
        runtime_policy: { provider_id: 'missing-provider' },
      }),
    });

    expect(res.status).toBe(400);
  });

  test('rejects unavailable Skill and MCP references', async () => {
    const res = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Invalid References',
        runtime_policy: {
          skills: { mode: 'custom', ids: ['missing-skill'] },
          mcp: { mode: 'custom', ids: ['missing-mcp'] },
        },
      }),
    });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      invalid_runtime_policy: {
        skills: ['missing-skill'],
        mcp: ['missing-mcp'],
      },
    });
  });

  test('PATCH deep-merges nested runtime policy fields', async () => {
    const created = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Merge Policy',
      runtimePolicy: {
        skills: { mode: 'custom', ids: ['research'] },
        mcp: { mode: 'custom', ids: ['github'] },
      },
    });

    const res = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { skills: { mode: 'disabled' } },
      }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile.runtime_policy).toEqual({
      reasoning: { effort: 'inherit' },
      context: {
        source: 'managed',
        auto_compact_window: 0,
        auto_compact_percentage: 0,
      },
      skills: { mode: 'disabled', ids: ['research'] },
      mcp: { mode: 'custom', ids: ['github'] },
    });
  });

  test('rejects the retired Agent tool policy', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'No Tool Modes',
    });
    const res = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { tools: { mode: 'readonly' } },
      }),
    });
    expect(res.status).toBe(400);
    expect(db.getAgentProfile(profile.id)?.version).toBe(profile.version);
  });

  test('previews the effective additive capabilities without exposing Provider selection', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Capability Preview',
      runtimePolicy: {
        skills: { mode: 'custom', ids: ['research'] },
        mcp: { mode: 'custom', ids: ['github'] },
      },
    });

    const res = await routes.request(`/${profile.id}/effective-capabilities`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runtime_policy: profile.runtime_policy }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      preview: {
        workspace: null,
        skills: {
          entries: expect.arrayContaining([
            expect.objectContaining({ id: 'research', source: 'managed' }),
          ]),
        },
        mcp: {
          entries: expect.arrayContaining([
            expect.objectContaining({ id: 'github', available: true }),
          ]),
        },
      },
    });
  });

  test('scopes runtime context lookup to a session in the owned Profile workspace', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Session Context',
    });
    const jid = 'web:context-session-workspace';
    db.setRegisteredGroup(jid, {
      name: 'Context Workspace',
      folder: 'context-session-workspace',
      added_at: new Date().toISOString(),
      created_by: 'routes-agent-user',
    });
    db.assignWorkspaceAgentProfile('context-session-workspace', profile.id);
    db.createAgent({
      id: 'context-session',
      group_folder: 'context-session-workspace',
      chat_jid: jid,
      name: 'Context session',
      prompt: '',
      status: 'idle',
      kind: 'conversation',
      created_by: 'routes-agent-user',
      created_at: new Date().toISOString(),
      completed_at: null,
      result_summary: null,
      last_im_jid: null,
      spawned_from_jid: null,
    });
    const snapshots = await import('../src/run-context-snapshot.js');
    snapshots.recordRunContextSnapshot({
      chatJid: jid,
      agentId: 'context-session',
      turnId: 'runtime-turn',
      audit: {
        executionMode: 'container',
        cwd: '/workspace/group',
        claudeConfigDir: '/home/node/.claude',
        claudeMd: { status: 'missing' },
        rules: { status: 'missing', fileCount: 0 },
        skills: { sources: [], manifestHash: 'empty-skills' },
        mcp: { manifestHash: 'fixture', serverIds: ['commerce_fixture'] },
        commerceagentPrompt: { totalBytes: 10, files: [] },
        warnings: [],
      },
    });
    const request = (body: unknown) =>
      routes.request(`/${profile.id}/effective-capabilities`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const response = await request({
      workspace_jid: jid,
      runtime_session_id: 'context-session',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      run_context: { agentId: 'context-session', turnId: 'runtime-turn' },
    });
    const main = await request({ workspace_jid: jid });
    expect(await main.json()).toMatchObject({ run_context: null });
    expect(
      (await request({ runtime_session_id: 'context-session' })).status,
    ).toBe(400);
    expect(
      (await request({ workspace_jid: jid, runtime_session_id: 123 })).status,
    ).toBe(400);
    expect(
      (await request({ workspace_jid: jid, runtime_session_id: 'unknown' }))
        .status,
    ).toBe(404);
    db.createAgent({
      id: 'foreign-context-session',
      group_folder: 'other',
      chat_jid: 'web:other',
      name: 'Foreign',
      prompt: '',
      status: 'idle',
      kind: 'conversation',
      created_by: 'other-user',
      created_at: new Date().toISOString(),
      completed_at: null,
      result_summary: null,
      last_im_jid: null,
      spawned_from_jid: null,
    });
    expect(
      (
        await request({
          workspace_jid: jid,
          runtime_session_id: 'foreign-context-session',
        })
      ).status,
    ).toBe(404);
    snapshots.clearRunContextSnapshots();
  });

  test('rejects host context for members on create and patch', async () => {
    const createRes = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Unauthorized Host Agent',
        runtime_policy: { context: { source: 'host_claude' } },
      }),
    });
    expect(createRes.status).toBe(403);
    expect(await createRes.json()).toEqual({
      error: 'host_claude context requires an admin role',
    });

    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Managed Agent',
    });
    const patchRes = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { context: { source: 'host_claude' } },
      }),
    });
    expect(patchRes.status).toBe(403);
    expect(await patchRes.json()).toEqual({
      error: 'host_claude context requires an admin role',
    });
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user')?.runtime_policy
        .context.source,
    ).toBe('managed');
  });

  test('rejects member partial patches that would mutate enabled host Skills', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Downgraded Host Skills Agent',
      runtimePolicy: {
        skills: {
          mode: 'inherit',
          ids: [],
          host: { mode: 'custom', ids: ['existing-host-skill'] },
        },
      },
    });

    const patchRes = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { skills: { host: { ids: ['replacement-skill'] } } },
      }),
    });
    expect(patchRes.status).toBe(403);
    expect(await patchRes.json()).toEqual({
      error: 'host skills require an admin role',
    });
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user')?.runtime_policy
        .skills.host,
    ).toEqual({ mode: 'custom', ids: ['existing-host-skill'] });
  });

  test('rejects empty custom host Skill selections on create and patch', async () => {
    const createRes = await routes.request('/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-test-role': 'admin',
      },
      body: JSON.stringify({
        name: 'Empty Host Skills Agent',
        runtime_policy: {
          skills: { host: { mode: 'custom', ids: [] } },
        },
      }),
    });
    expect(createRes.status).toBe(400);
    expect(await createRes.json()).toEqual({
      error: 'Custom host skills require at least one selected skill',
    });

    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Managed Skills Agent',
    });
    const patchRes = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'x-test-role': 'admin',
      },
      body: JSON.stringify({
        runtime_policy: {
          skills: { host: { mode: 'custom', ids: [] } },
        },
      }),
    });
    expect(patchRes.status).toBe(400);
    expect(await patchRes.json()).toEqual({
      error: 'Custom host skills require at least one selected skill',
    });
  });

  test('persists an admin host Skills switch from custom to inherit', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'All Host Skills Agent',
      runtimePolicy: {
        context: {
          source: 'managed',
          auto_compact_window: 0,
          auto_compact_percentage: 80,
        },
        skills: {
          mode: 'disabled',
          ids: [],
          host: {
            mode: 'custom',
            ids: ['legacy-custom-selection'],
          },
        },
        mcp: { mode: 'custom', ids: ['github'] },
      },
    });

    const patchRes = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'x-test-role': 'admin',
      },
      body: JSON.stringify({
        runtime_policy: {
          skills: {
            host: { mode: 'inherit', ids: [] },
          },
        },
      }),
    });

    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()).profile;
    expect(patched.runtime_policy.skills.host).toEqual({
      mode: 'inherit',
      ids: [],
    });
    expect(patched.runtime_policy).toMatchObject({
      context: {
        source: 'managed',
        auto_compact_window: 0,
        auto_compact_percentage: 80,
      },
      skills: { mode: 'disabled', ids: [] },
      mcp: { mode: 'custom', ids: ['github'] },
    });
    expect(patched.version).toBe(profile.version + 1);
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user')?.runtime_policy
        .skills.host,
    ).toEqual({ mode: 'inherit', ids: [] });
  });

  test('rejects member attempts to enable inherited host Skills', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Member Host Skills Agent',
    });
    const patchRes = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: {
          skills: {
            host: { mode: 'inherit', ids: [] },
          },
        },
      }),
    });

    expect(patchRes.status).toBe(403);
    expect(await patchRes.json()).toEqual({
      error: 'host skills require an admin role',
    });
  });

  test('allows admins to create host agents and patch the default CommerceAgent profile', async () => {
    const createRes = await routes.request('/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-test-role': 'admin',
      },
      body: JSON.stringify({
        name: 'Admin Host Agent',
        runtime_policy: { context: { source: 'host_claude' } },
      }),
    });
    expect(createRes.status).toBe(201);
    expect((await createRes.json()).profile.runtime_policy.context).toEqual({
      source: 'host_claude',
      auto_compact_window: 0,
      auto_compact_percentage: 0,
    });

    const defaultProfile = db
      .listAgentProfilesForUser('routes-agent-user')
      .find((profile) => profile.is_default)!;
    const patchRes = await routes.request(`/${defaultProfile.id}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        'x-test-role': 'admin',
      },
      body: JSON.stringify({
        runtime_policy: { context: { source: 'host_claude' } },
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()).profile;
    expect(patched.runtime_policy.context).toEqual({
      source: 'host_claude',
      auto_compact_window: 0,
      auto_compact_percentage: 0,
    });
    expect(patched.version).toBe(defaultProfile.version + 1);
    expect(patched.identity_hash).not.toBe(defaultProfile.identity_hash);

    const deleteRes = await routes.request(`/${defaultProfile.id}`, {
      method: 'DELETE',
      headers: { 'x-test-role': 'admin' },
    });
    expect(deleteRes.status).toBe(400);
  });

  test('rejects blank names after trim', async () => {
    const res = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '   ' }),
    });
    expect(res.status).toBe(400);
  });

  test('POST /generate returns an AI AgentProfile draft', async () => {
    const res = await routes.request('/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description: '帮我做代码评审，重点看风险。' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.draft).toEqual({
      name: '代码评审 Agent',
      identity_prompt: '根据描述生成：帮我做代码评审，重点看风险。',
    });
  });

  test('POST /generate rejects blank descriptions', async () => {
    const res = await routes.request('/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ description: '   ' }),
    });
    expect(res.status).toBe(400);
  });

  test('POST /:id/refine-prompt returns a candidate without saving it', async () => {
    const [profile] = db.listAgentProfilesForUser('routes-agent-user');
    const originalPrompt = profile.identity_prompt;
    const res = await routes.request(`/${profile.id}/refine-prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: '回答时先给结论',
        current_prompt: '你是一个研究助手。',
        history: [
          { role: 'user', content: '语气更直接一些' },
          { role: 'assistant', content: '已经调整了表达方式。' },
        ],
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      refinement: {
        reply: '已按要求调整：回答时先给结论',
        identity_prompt: '你是一个研究助手。\n新增要求：回答时先给结论',
      },
    });
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user'),
    ).toMatchObject({ identity_prompt: originalPrompt });
  });

  test('POST /:id/refine-prompt validates ownership and input', async () => {
    const missing = await routes.request('/missing-profile/refine-prompt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: '调整一下',
        current_prompt: '',
      }),
    });
    expect(missing.status).toBe(404);

    const [profile] = db.listAgentProfilesForUser('routes-agent-user');
    const invalid = await routes.request(`/${profile.id}/refine-prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: '   ', current_prompt: '' }),
    });
    expect(invalid.status).toBe(400);
  });

  test('does not delete the default AgentProfile', async () => {
    const [defaultProfile] = db.listAgentProfilesForUser('routes-agent-user');
    const res = await routes.request(`/${defaultProfile.id}`, {
      method: 'DELETE',
    });
    expect(res.status).toBe(400);
  });

  test('DELETE succeeds after workspace mapping removal also clears mount ownership', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Mounted Agent',
      identityPrompt: '负责 IM 挂载。',
    });
    db.setRegisteredGroup('web:routes-mounted-workspace', {
      name: 'Mounted Workspace',
      folder: 'routes-mounted-workspace',
      added_at: '2026-07-09T00:00:00.000Z',
      created_by: 'routes-agent-user',
    });
    db.assignWorkspaceAgentProfile('routes-mounted-workspace', profile.id);
    db.setRegisteredGroup('telegram:routes-mounted-channel', {
      name: 'Mounted Channel',
      folder: 'routes-home',
      added_at: '2026-07-09T00:00:00.000Z',
      created_by: 'routes-agent-user',
      target_main_jid: 'web:routes-mounted-workspace',
    });
    db.deleteWorkspaceAgentProfile('routes-mounted-workspace');
    expect(
      db.getAgentChannelMount('telegram:routes-mounted-channel'),
    ).toMatchObject({ agent_profile_id: null });

    const res = await routes.request(`/${profile.id}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
  });

  test('GET /:id/workspaces includes session and channel mount governance data', async () => {
    const [defaultProfile] = db.listAgentProfilesForUser('routes-agent-user');
    db.setRegisteredGroup('web:routes-agent-workspace', {
      name: 'Routes Agent Workspace',
      folder: 'routes-agent-workspace',
      added_at: '2026-07-09T00:00:00.000Z',
      created_by: 'routes-agent-user',
      is_home: false,
    });
    db.assignWorkspaceAgentProfile('routes-agent-workspace', defaultProfile.id);
    db.setSession('routes-agent-workspace', 'claude-routes-session', '', {
      agentProfileId: defaultProfile.id,
      agentProfileVersion: defaultProfile.version,
      identityHash: defaultProfile.identity_hash,
    });
    db.setRegisteredGroup('telegram:routes-agent-mount', {
      name: 'Routes Telegram',
      folder: 'routes-agent-home',
      added_at: '2026-07-09T00:00:00.000Z',
      created_by: 'routes-agent-user',
      target_main_jid: 'web:routes-agent-workspace',
      reply_policy: 'mirror',
    });

    const res = await routes.request(`/${defaultProfile.id}/workspaces`, {
      method: 'GET',
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.workspaces).toContainEqual(
      expect.objectContaining({
        jid: 'web:routes-agent-workspace',
        folder: 'routes-agent-workspace',
        runtime_sessions: [
          expect.objectContaining({
            runtime_agent_id: '',
            sdk_session_id: 'claude-routes-session',
            agent_profile_id: defaultProfile.id,
            agent_profile_version: defaultProfile.version,
          }),
        ],
      }),
    );
    expect(body.channel_mounts).toContainEqual(
      expect.objectContaining({
        channel_jid: 'telegram:routes-agent-mount',
        workspace_jid: 'web:routes-agent-workspace',
        workspace_folder: 'routes-agent-workspace',
        session_id: null,
        routing_mode: 'single_session',
        reply_policy: 'mirror',
      }),
    );
  });

  test('does not persist identity changes when Runner invalidation partially fails, and identical retry succeeds', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Retryable Identity',
      identityPrompt: 'old identity',
    });
    for (const suffix of ['a', 'b']) {
      db.setRegisteredGroup(`web:retry-invalidation-${suffix}`, {
        name: `Retry ${suffix}`,
        folder: `retry-invalidation-${suffix}`,
        added_at: '2026-07-10T00:00:00.000Z',
        created_by: 'routes-agent-user',
      });
      db.assignWorkspaceAgentProfile(
        `retry-invalidation-${suffix}`,
        profile.id,
      );
    }

    let failOnce = true;
    const stopGroup = vi.fn(async (jid: string) => {
      if (jid === 'web:retry-invalidation-b' && failOnce) {
        failOnce = false;
        throw new Error('injected stop failure');
      }
    });
    webContext.setWebDeps({
      queue: {
        pauseGroupsForMutation: () => ({ keys: ['retry-invalidation'] }),
        resumeGroupsAfterMutation: () => {},
        listDescendantJids: () => [],
        stopGroup,
      },
    } as unknown as Parameters<typeof webContext.setWebDeps>[0]);

    const request = () =>
      routes.request(`/${profile.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identity_prompt: 'new identity' }),
      });

    const failed = await request();
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({
      persisted: false,
      retryable: true,
    });
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user'),
    ).toMatchObject({
      identity_prompt: 'old identity',
      version: profile.version,
    });

    const retried = await request();
    expect(retried.status).toBe(200);
    const retriedBody = await retried.json();
    expect(retriedBody.profile).toMatchObject({
      identity_prompt: 'new identity',
      version: profile.version + 1,
    });
    expect(
      stopGroup.mock.calls.filter(
        ([jid]) => jid === 'web:retry-invalidation-a',
      ),
    ).toHaveLength(3);
    expect(
      stopGroup.mock.calls.filter(
        ([jid]) => jid === 'web:retry-invalidation-b',
      ),
    ).toHaveLength(3);
  });

  test('reports persisted post-stop failure and owner cleanup retry removes the safety block', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Post Commit Retry Identity',
      identityPrompt: 'old post-commit identity',
    });
    db.setRegisteredGroup('web:post-commit-invalidation', {
      name: 'Post Commit Invalidation',
      folder: 'post-commit-invalidation',
      added_at: '2026-07-10T00:00:00.000Z',
      created_by: 'routes-agent-user',
    });
    db.assignWorkspaceAgentProfile('post-commit-invalidation', profile.id);

    let stopCalls = 0;
    let runtimeSafetyBlocked = false;
    const stopGroup = vi.fn(async () => {
      stopCalls += 1;
      if (stopCalls === 2) {
        throw new Error('injected post-commit cleanup failure');
      }
    });
    webContext.setWebDeps({
      queue: {
        pauseGroupsForMutation: () => ({ keys: ['post-commit'] }),
        resumeGroupsAfterMutation: () => {},
        listDescendantJids: () => [],
        stopGroup,
        blockGroupsForRuntimeSafety: () => {
          runtimeSafetyBlocked = true;
        },
        unblockGroupsForRuntimeSafety: () => {
          runtimeSafetyBlocked = false;
        },
        isGroupRuntimeSafetyBlocked: () => runtimeSafetyBlocked,
      },
    } as unknown as Parameters<typeof webContext.setWebDeps>[0]);

    const request = () =>
      routes.request(`/${profile.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ identity_prompt: 'new post-commit identity' }),
      });

    const failedCleanup = await request();
    expect(failedCleanup.status).toBe(503);
    expect(await failedCleanup.json()).toMatchObject({
      persisted: true,
      retryable: true,
      profile: {
        identity_prompt: 'new post-commit identity',
        version: profile.version + 1,
      },
    });
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user'),
    ).toMatchObject({
      identity_prompt: 'new post-commit identity',
      version: profile.version + 1,
    });
    expect(runtimeSafetyBlocked).toBe(true);
    const pendingGovernance = await routes.request(`/${profile.id}/workspaces`);
    expect(pendingGovernance.status).toBe(200);
    expect(await pendingGovernance.json()).toMatchObject({
      runtime_cleanup_pending: true,
    });

    const retried = await routes.request(`/${profile.id}/runtime-cleanup`, {
      method: 'POST',
    });
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({
      success: true,
      runtime_cleanup_pending: false,
    });
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user'),
    ).toMatchObject({
      identity_prompt: 'new post-commit identity',
      version: profile.version + 1,
    });
    // Cleanup is owner-scoped and does not need to replay a potentially
    // privileged or stale configuration payload.
    expect(stopGroup).toHaveBeenCalledTimes(4);
    expect(runtimeSafetyBlocked).toBe(false);
    const repairedGovernance = await routes.request(
      `/${profile.id}/workspaces`,
    );
    expect(repairedGovernance.status).toBe(200);
    expect(await repairedGovernance.json()).toMatchObject({
      runtime_cleanup_pending: false,
    });
  });

  test('governance waits for an in-flight profile cleanup before reporting pending state', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Locked Governance Snapshot',
      identityPrompt: 'old locked identity',
    });
    db.setRegisteredGroup('web:locked-governance-snapshot', {
      name: 'Locked Governance Snapshot',
      folder: 'locked-governance-snapshot',
      added_at: '2026-07-10T00:00:00.000Z',
      created_by: 'routes-agent-user',
    });
    db.assignWorkspaceAgentProfile('locked-governance-snapshot', profile.id);

    let stopCalls = 0;
    let runtimeSafetyBlocked = false;
    let signalPostStop!: () => void;
    const postStopEntered = new Promise<void>((resolve) => {
      signalPostStop = resolve;
    });
    let releasePostStop!: () => void;
    const postStopRelease = new Promise<void>((resolve) => {
      releasePostStop = resolve;
    });
    const stopGroup = vi.fn(async () => {
      stopCalls += 1;
      if (stopCalls === 2) {
        signalPostStop();
        await postStopRelease;
        throw new Error('injected delayed post-commit cleanup failure');
      }
    });
    webContext.setWebDeps({
      queue: {
        pauseGroupsForMutation: () => ({ keys: ['locked-governance'] }),
        resumeGroupsAfterMutation: () => {},
        listDescendantJids: () => [],
        stopGroup,
        blockGroupsForRuntimeSafety: () => {
          runtimeSafetyBlocked = true;
        },
        unblockGroupsForRuntimeSafety: () => {
          runtimeSafetyBlocked = false;
        },
        isGroupRuntimeSafetyBlocked: () => runtimeSafetyBlocked,
      },
    } as unknown as Parameters<typeof webContext.setWebDeps>[0]);

    const patchPromise = routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ identity_prompt: 'new locked identity' }),
    });
    await postStopEntered;

    let governanceSettled = false;
    const governancePromise = routes
      .request(`/${profile.id}/workspaces`)
      .then((response) => {
        governanceSettled = true;
        return response;
      });
    await Promise.resolve();
    await Promise.resolve();
    expect(governanceSettled).toBe(false);

    releasePostStop();
    const failedPatch = await patchPromise;
    expect(failedPatch.status).toBe(503);
    const governance = await governancePromise;
    expect(governance.status).toBe(200);
    expect(await governance.json()).toMatchObject({
      runtime_cleanup_pending: true,
      profile: { identity_prompt: 'new locked identity' },
    });
  });

  test('emoji-only and normalized no-op PATCHes do not quiesce Agent workspaces', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Stable Runtime Agent',
      identityPrompt: 'Keep this runtime identity stable.',
      includeClaudePreset: true,
      runtimePolicy: {
        skills: { mode: 'inherit', ids: [] },
        mcp: { mode: 'inherit', ids: [] },
      },
    });
    const folder = 'stable-runtime-workspace';
    db.setRegisteredGroup('web:stable-runtime-workspace', {
      name: 'Stable Runtime Workspace',
      folder,
      added_at: '2026-07-10T00:00:00.000Z',
      created_by: 'routes-agent-user',
    });
    db.assignWorkspaceAgentProfile(folder, profile.id);

    const stopGroup = vi.fn(async () => {});
    webContext.setWebDeps({
      queue: {
        pauseGroupsForMutation: () => ({ id: 1 }),
        resumeGroupsAfterMutation: () => {},
        listDescendantJids: () => [],
        stopGroup,
      },
    } as unknown as Parameters<typeof webContext.setWebDeps>[0]);

    const emojiResponse = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: profile.name,
        identity_prompt: profile.identity_prompt,
        include_claude_preset: profile.include_claude_preset,
        avatar_emoji: '🧭',
        runtime_policy: {
          skills: { mode: 'inherit', ids: [] },
          mcp: { mode: 'inherit', ids: [] },
        },
      }),
    });
    expect(emojiResponse.status).toBe(200);
    expect((await emojiResponse.json()).profile).toMatchObject({
      avatar_emoji: '🧭',
      version: profile.version,
    });

    const noOpResponse = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: profile.name }),
    });
    expect(noOpResponse.status).toBe(200);
    expect((await noOpResponse.json()).profile.version).toBe(profile.version);
    expect(stopGroup).not.toHaveBeenCalled();
  });

  test('effort PATCH invalidates warm workspaces and advances runtime identity', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Warm Effort Agent',
      runtimePolicy: { reasoning: { effort: 'low' } },
    });
    const folder = 'warm-effort-workspace';
    db.setRegisteredGroup('web:warm-effort-workspace', {
      name: 'Warm Effort Workspace',
      folder,
      added_at: '2026-08-01T00:00:00.000Z',
      created_by: 'routes-agent-user',
    });
    db.assignWorkspaceAgentProfile(folder, profile.id);
    db.setSession(folder, 'sdk-warm-effort', '', {
      agentProfileId: profile.id,
      agentProfileVersion: profile.version,
      identityHash: profile.identity_hash,
    });

    const stopGroup = vi.fn(async () => {});
    webContext.setWebDeps({
      queue: {
        pauseGroupsForMutation: () => ({ id: 1 }),
        resumeGroupsAfterMutation: () => {},
        listDescendantJids: () => [],
        stopGroup,
      },
    } as unknown as Parameters<typeof webContext.setWebDeps>[0]);

    const response = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        runtime_policy: { reasoning: { effort: 'max' } },
      }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      invalidated_runtime_jids: 1,
      profile: {
        version: profile.version + 1,
        runtime_policy: { reasoning: { effort: 'max' } },
      },
    });
    expect(body.profile.identity_hash).not.toBe(profile.identity_hash);
    expect(stopGroup).toHaveBeenCalledTimes(2);
  });

  test('name-only PATCH bumps identity version/hash, quiesces twice, and leaves the old session hash mismatched', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Old Prompt Name',
      identityPrompt: 'Name is part of the injected identity.',
    });
    const folder = 'name-identity-workspace';
    db.setRegisteredGroup('web:name-identity-workspace', {
      name: 'Name Identity Workspace',
      folder,
      added_at: '2026-07-10T00:00:00.000Z',
      created_by: 'routes-agent-user',
    });
    db.assignWorkspaceAgentProfile(folder, profile.id);
    db.setSession(folder, 'sdk-name-identity', '', {
      agentProfileId: profile.id,
      agentProfileVersion: profile.version,
      identityHash: profile.identity_hash,
    });
    const stopGroup = vi.fn(async () => {});
    webContext.setWebDeps({
      queue: {
        pauseGroupsForMutation: () => ({ id: 1 }),
        resumeGroupsAfterMutation: () => {},
        listDescendantJids: () => [],
        stopGroup,
      },
    } as unknown as Parameters<typeof webContext.setWebDeps>[0]);

    const res = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'New Prompt Name' }),
    });

    expect(res.status).toBe(200);
    const updated = (await res.json()).profile;
    expect(updated).toMatchObject({
      name: 'New Prompt Name',
      version: profile.version + 1,
    });
    expect(updated.identity_hash).not.toBe(profile.identity_hash);
    expect(stopGroup).toHaveBeenCalledTimes(2);
    expect(db.getSessionAgentIdentity(folder)).toMatchObject({
      agent_profile_version: profile.version,
      identity_hash: profile.identity_hash,
    });
    expect(db.getSessionAgentIdentity(folder)?.identity_hash).not.toBe(
      updated.identity_hash,
    );
  });

  test('persists four-part prompt history and restores an old version as a new version', async () => {
    const createResponse = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Four Part Agent',
        identity_prompt: '\nIdentity\n',
        soul_prompt: 'Soul',
        agents_prompt: 'Agents v1',
        tools_prompt: 'Tools v1',
        prompt_mode: 'append',
      }),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()).profile;
    expect(created).toMatchObject({
      identity_prompt: '\nIdentity\n',
      soul_prompt: 'Soul',
      agents_prompt: 'Agents v1',
      tools_prompt: 'Tools v1',
      prompt_mode: 'append',
      include_claude_preset: true,
      version: 1,
    });

    const patchResponse = await routes.request(`/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tools_prompt: 'Tools v2',
        prompt_mode: 'replace',
      }),
    });
    expect(patchResponse.status).toBe(200);
    expect((await patchResponse.json()).profile).toMatchObject({
      identity_prompt: '\nIdentity\n',
      tools_prompt: 'Tools v2',
      prompt_mode: 'replace',
      include_claude_preset: false,
      version: 2,
    });

    const historyResponse = await routes.request(
      `/${created.id}/prompt-versions`,
    );
    expect(historyResponse.status).toBe(200);
    const history = (await historyResponse.json()).versions;
    expect(history.map((item: { version: number }) => item.version)).toEqual([
      2, 1,
    ]);
    expect(history[0]).toMatchObject({
      tools_prompt: 'Tools v2',
      prompt_mode: 'replace',
      change_source: 'update',
    });

    const restoreResponse = await routes.request(
      `/${created.id}/prompt-versions/1/restore`,
      { method: 'POST' },
    );
    expect(restoreResponse.status).toBe(200);
    expect(await restoreResponse.json()).toMatchObject({
      restored_from_version: 1,
      profile: {
        identity_prompt: '\nIdentity\n',
        tools_prompt: 'Tools v1',
        prompt_mode: 'append',
        include_claude_preset: true,
        version: 3,
      },
    });

    const restoredHistory = await routes.request(
      `/${created.id}/prompt-versions`,
    );
    const restoredVersions = (await restoredHistory.json()).versions;
    expect(restoredVersions[0]).toMatchObject({
      version: 3,
      change_source: 'restore',
      restored_from_version: 1,
    });
  });

  test('keeps prompt-restore workspaces fail-closed until teardown retry succeeds', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Restore Safety Agent',
      identityPrompt: 'Restore v1',
    });
    const updated = db.updateAgentProfile(profile.id, 'routes-agent-user', {
      identityPrompt: 'Restore v2',
    })!;
    const workspaceJid = 'web:prompt-restore-safety';
    db.setRegisteredGroup(workspaceJid, {
      name: 'Prompt Restore Safety',
      folder: 'prompt-restore-safety',
      added_at: '2026-07-10T00:00:00.000Z',
      created_by: 'routes-agent-user',
    });
    db.assignWorkspaceAgentProfile('prompt-restore-safety', profile.id);

    let stopCalls = 0;
    let runtimeSafetyBlocked = false;
    webContext.setWebDeps({
      queue: {
        pauseGroupsForMutation: () => ({ keys: ['prompt-restore-safety'] }),
        resumeGroupsAfterMutation: () => {},
        listDescendantJids: () => [],
        stopGroup: async () => {
          stopCalls += 1;
          if (stopCalls === 2) {
            throw new Error('injected restore post-commit cleanup failure');
          }
        },
        blockGroupsForRuntimeSafety: () => {
          runtimeSafetyBlocked = true;
        },
        unblockGroupsForRuntimeSafety: () => {
          runtimeSafetyBlocked = false;
        },
        isGroupRuntimeSafetyBlocked: () => runtimeSafetyBlocked,
      },
    } as unknown as Parameters<typeof webContext.setWebDeps>[0]);

    const restore = () =>
      routes.request(`/${profile.id}/prompt-versions/1/restore`, {
        method: 'POST',
      });
    const failed = await restore();
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({
      persisted: true,
      profile: { identity_prompt: 'Restore v1', version: updated.version + 1 },
    });
    expect(runtimeSafetyBlocked).toBe(true);

    const retried = await restore();
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({
      profile: { identity_prompt: 'Restore v1', version: updated.version + 1 },
      restored_from_version: 1,
    });
    expect(stopCalls).toBe(4);
    expect(runtimeSafetyBlocked).toBe(false);

    const historyResponse = await routes.request(
      `/${profile.id}/prompt-versions`,
    );
    expect(
      (await historyResponse.json()).versions.map(
        (item: { version: number }) => item.version,
      ),
    ).toEqual([updated.version + 1, updated.version, profile.version]);
  });

  test('DELETE waits for membership publication and then refuses to archive the target', async () => {
    const profile = db.createAgentProfile({
      ownerUserId: 'routes-agent-user',
      name: 'Delete Membership Race',
    });
    const folder = 'delete-membership-race';
    let entered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const publisher = agentProfileRuntime.withAgentProfileLocks(
      [profile.id],
      async () => {
        entered();
        await gate;
        db.setRegisteredGroup('web:delete-membership-race', {
          name: 'Delete Membership Race',
          folder,
          added_at: '2026-07-10T00:00:00.000Z',
          created_by: 'routes-agent-user',
        });
        db.assignWorkspaceAgentProfile(folder, profile.id);
      },
    );
    await enteredPromise;

    const deleteResponsePromise = routes.request(`/${profile.id}`, {
      method: 'DELETE',
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(db.getWorkspaceAgentProfileId(folder)).toBeUndefined();

    release();
    await publisher;
    const deleteResponse = await deleteResponsePromise;
    expect(deleteResponse.status).toBe(409);
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user'),
    ).toBeDefined();
    expect(db.getWorkspaceAgentProfileId(folder)).toBe(profile.id);
  });
});

describe('模型配置续接准入', () => {
  type Provider = ReturnType<typeof runtimeConfig.createProvider>;

  function createTestProvider(name: string, slug: string): Provider {
    return runtimeConfig.createProvider({
      name,
      type: 'third_party',
      anthropicBaseUrl: `https://${slug}.models.example.test`,
      anthropicAuthToken: `synthetic-${slug}-token`,
      anthropicModel: `model-${slug}`,
      enabled: true,
    });
  }

  function writeBaseline(provider: Provider, pass: boolean): void {
    const fingerprint = continuity.providerContinuityFingerprint(provider);
    const checks = {
      resumed: pass,
      recalledToolResult: pass,
      toolCallAfterResume: pass,
      streamed: pass,
    };
    continuity.writeResumeMatrixEntries([
      {
        fromFingerprint: fingerprint,
        toFingerprint: fingerprint,
        fromName: provider.name,
        toName: provider.name,
        checks,
        resume: continuity.resumeChecksPass(checks),
        checkedAt: '2026-11-01T00:00:00.000Z',
      },
    ]);
  }

  test('GET 暴露续接状态且不泄露 endpoint 或密钥', async () => {
    const verified = createTestProvider('Verified upstream', 'verified');
    const failed = createTestProvider('Failed upstream', 'failed');
    const unverified = createTestProvider('Unverified upstream', 'unverified');
    writeBaseline(verified, true);
    writeBaseline(failed, false);

    const res = await routes.request('/', { method: 'GET' });
    expect(res.status).toBe(200);
    const body = await res.json();
    const byId = Object.fromEntries(
      (body.model_configs as Array<Record<string, unknown>>).map((item) => [
        item.id,
        item,
      ]),
    );

    expect(byId[verified.id].session_continuity).toEqual({
      status: 'verified',
      checkedAt: '2026-11-01T00:00:00.000Z',
      bidirectionalProviderIds: [],
    });
    expect(byId[failed.id].session_continuity).toMatchObject({
      status: 'failed',
    });
    expect(byId[unverified.id].session_continuity).toEqual({
      status: 'unverified',
      checkedAt: null,
      bidirectionalProviderIds: [],
    });
    for (const config of body.model_configs) {
      const serialized = JSON.stringify(config.session_continuity);
      expect(serialized).not.toContain('models.example.test');
      expect(serialized).not.toContain('synthetic-');
    }
  });

  test('POST 拒绝续接基线失败的上游', async () => {
    const failed = createTestProvider(
      'Failed baseline upstream',
      'failed-base',
    );
    writeBaseline(failed, false);

    const res = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Blocked Agent',
        model_config_id: failed.id,
      }),
    });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe('session_continuity_failed');
    expect(body.error).toContain('Failed baseline upstream');
    expect(body.session_continuity.status).toBe('failed');
  });

  test('POST 允许未验证的上游并返回提示', async () => {
    const unverified = createTestProvider(
      'Never probed upstream',
      'never-probed',
    );

    const res = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Unverified model Agent',
        model_config_id: unverified.id,
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.profile.model_config_id).toBe(unverified.id);
    expect(body.warnings).toEqual([
      expect.objectContaining({ code: 'session_continuity_unverified' }),
    ]);
    expect(body.warnings[0].message).toContain('Never probed upstream');

    const patchRes = await routes.request(`/${body.profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model_config_id: unverified.id, name: 'Renamed' }),
    });
    expect(patchRes.status).toBe(200);
    expect((await patchRes.json()).warnings).toEqual([
      expect.objectContaining({ code: 'session_continuity_unverified' }),
    ]);
  });

  test('严格模式下拒绝未验证的上游', async () => {
    const unverified = createTestProvider('Strict upstream', 'strict-mode');
    runtimeConfig.saveSystemSettings({ blockUnverifiedModelConfigs: true });
    try {
      const res = await routes.request('/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Strict Agent',
          model_config_id: unverified.id,
        }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe('session_continuity_unverified');
      expect(body.error).toContain('Strict upstream');
    } finally {
      runtimeConfig.saveSystemSettings({ blockUnverifiedModelConfigs: false });
    }
  });

  test('PATCH 拒绝把已有智能体改到不可续接的上游', async () => {
    const verified = createTestProvider('Verified for patch', 'patch-ok');
    const failed = createTestProvider('Failed for patch', 'patch-failed');
    writeBaseline(verified, true);
    writeBaseline(failed, false);

    const created = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Patch target Agent',
        model_config_id: verified.id,
      }),
    });
    expect(created.status).toBe(201);
    const profile = (await created.json()).profile;

    const res = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model_config_id: failed.id }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('session_continuity_failed');
    expect(
      db.getAgentProfileForUser(profile.id, 'routes-agent-user')
        ?.model_config_id,
    ).toBe(verified.id);
  });
});

describe('organization run identity on AgentProfile routes', () => {
  const userId = 'routes-agent-user';
  const orgId = `personal:${userId}`;

  beforeAll(() => {
    const skillDir = path.join(tmpDataDir, 'skills', userId, 'writer');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: writer\ndescription: writer\n---\n',
    );
    db.getOrgStore().createOrgCapability(orgId, {
      kind: 'skill',
      ref: 'skill:writer',
      risk: 'read',
    });
  });

  test('accepts registered service grants and rejects unregistered ones', async () => {
    const accepted = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Service Agent',
        runtime_policy: { skills: { mode: 'custom', ids: ['writer'] } },
        service_grants: ['skill:writer'],
      }),
    });
    expect(accepted.status).toBe(201);
    const created = (await accepted.json()).profile;
    expect(created.run_as).toBe('service');
    expect(created.service_grants).toEqual(['skill:writer']);

    const rejected = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Bad Agent',
        service_grants: ['skill:missing'],
      }),
    });
    expect(rejected.status).toBe(400);
  });

  test('member profiles carry no service grants', async () => {
    const rejected = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Member Agent',
        run_as: 'member',
        service_grants: ['skill:writer'],
      }),
    });
    expect(rejected.status).toBe(400);

    const created = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Member Agent', run_as: 'member' }),
    });
    expect(created.status).toBe(201);
    const profile = (await created.json()).profile;
    expect(profile.run_as).toBe('member');
    expect(profile.service_grants).toEqual([]);

    // Switching back to service derives grants from the policy instead of
    // keeping the empty member list.
    const patched = await routes.request(`/${profile.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        run_as: 'service',
        service_grants: ['skill:writer'],
      }),
    });
    expect(patched.status).toBe(200);
    expect((await patched.json()).profile.run_as).toBe('service');
  });

  test('the capability preview annotates the organization ceiling', async () => {
    const created = await routes.request('/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Preview Agent',
        runtime_policy: {
          skills: { mode: 'custom', ids: ['writer'] },
        },
        service_grants: [],
      }),
    });
    expect(created.status).toBe(201);
    const profile = (await created.json()).profile;

    const preview = await routes.request(
      `/${profile.id}/effective-capabilities`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      },
    );
    expect(preview.status).toBe(200);
    const body = await preview.json();
    expect(body.preview.org).toMatchObject({
      active: true,
      managedKinds: ['skill'],
      runAs: 'service',
    });
    const writer = body.preview.skills.entries.find(
      (entry: { id: string; source: string }) =>
        entry.id === 'writer' && entry.source === 'managed',
    );
    expect(writer).toMatchObject({
      available: false,
      unavailableReason: 'not_granted',
    });
  });
});
