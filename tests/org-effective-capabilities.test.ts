import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'org-effective-'));

vi.mock('../src/config.js', () => ({
  STORE_DIR: path.join(tmp, 'db'),
  GROUPS_DIR: path.join(tmp, 'groups'),
  DATA_DIR: path.join(tmp, 'data'),
}));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
const { computeOrgEffectiveCapabilities, computeOrgEffectiveIdentityHash } =
  await import('../src/org-effective-capabilities.js');

import type { AgentProfile, AgentProfileRuntimePolicy } from '../src/types.js';

beforeAll(() => {
  fs.mkdirSync(path.join(tmp, 'data', 'skills', 'u1', 'alpha'), {
    recursive: true,
  });
  fs.mkdirSync(path.join(tmp, 'data', 'skills', 'u1', 'beta'), {
    recursive: true,
  });
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function policy(
  overrides: Partial<AgentProfileRuntimePolicy> = {},
): AgentProfileRuntimePolicy {
  return {
    ...db.normalizeAgentProfileRuntimePolicy(undefined),
    ...overrides,
  };
}

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: 'profile-1',
    owner_user_id: 'u1',
    name: 'Analyst',
    identity_prompt: '',
    soul_prompt: '',
    agents_prompt: 'Do analysis',
    tools_prompt: '',
    prompt_mode: 'append',
    include_claude_preset: true,
    avatar_emoji: null,
    avatar_color: null,
    avatar_url: null,
    model_config_id: null,
    run_as: 'service',
    service_grants: [],
    runtime_policy: policy(),
    identity_hash: '',
    version: 1,
    is_default: false,
    status: 'active',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

const catalogue = {
  skills: ['alpha', 'beta'],
  hostSkills: ['host-one'],
  mcp: [
    { scope: 'system' as const, id: 'orders' },
    { scope: 'user' as const, id: 'crm' },
  ],
};

function compute(
  input: Partial<Parameters<typeof computeOrgEffectiveCapabilities>[0]> & {
    profile: AgentProfile;
  },
) {
  return computeOrgEffectiveCapabilities({
    runAs: input.profile.run_as,
    registeredRefs: [],
    grants: [],
    catalogue,
    teamOrganization: false,
    ...input,
  });
}

describe('organization capability ceiling', () => {
  test('an organization with no registration leaves everything byte-identical', () => {
    const subject = profile({
      runtime_policy: policy({
        skills: { mode: 'custom', ids: ['alpha', 'beta'] },
        mcp: { mode: 'custom', ids: ['crm'] },
      }),
      service_grants: ['skill:alpha'],
    });
    const capabilities = compute({ profile: subject });

    expect(capabilities.active).toBe(false);
    expect(capabilities.managedKinds).toEqual([]);
    expect(capabilities.blocked).toEqual([]);
    expect(capabilities.disallowedTools).toEqual([]);
    expect(capabilities.managedMcpServers).toBeNull();
    expect(capabilities.resolvedPolicy).toEqual(subject.runtime_policy);
    expect(computeOrgEffectiveIdentityHash(subject, capabilities)).toBe(
      db.computeAgentProfileIdentityHash(
        subject,
        subject.runtime_policy,
        subject.name,
        subject.model_config_id,
      ),
    );
  });

  test('service runs intersect the ceiling with service_grants', () => {
    const subject = profile({
      runtime_policy: policy({
        skills: { mode: 'custom', ids: ['alpha', 'beta'] },
      }),
      service_grants: ['skill:alpha'],
    });
    const capabilities = compute({
      profile: subject,
      registeredRefs: ['skill:alpha', 'skill:beta'],
      grants: ['skill:alpha'],
    });
    expect(capabilities.active).toBe(true);
    expect(capabilities.managedKinds).toEqual(['skill']);
    expect(capabilities.resolvedPolicy.skills).toMatchObject({
      mode: 'custom',
      ids: ['alpha'],
    });
    expect(capabilities.blocked).toEqual([
      {
        ref: 'skill:beta',
        kind: 'skill',
        reason: 'not_granted',
        id: 'beta',
      },
    ]);
  });

  test('inherited selections are capped to registered and granted items', () => {
    const subject = profile({
      runtime_policy: policy({
        skills: { mode: 'inherit', ids: [] },
      }),
    });
    const capabilities = compute({
      profile: subject,
      registeredRefs: ['skill:beta'],
      grants: ['skill:*'],
    });
    expect(capabilities.resolvedPolicy.skills.ids).toEqual(['beta']);
  });

  test('member runs use role grants and produce a distinct identity', () => {
    const subject = profile({
      run_as: 'member',
      runtime_policy: policy({
        skills: { mode: 'custom', ids: ['alpha', 'beta'] },
      }),
    });
    const capabilities = compute({
      profile: subject,
      runAs: 'member',
      registeredRefs: ['skill:alpha', 'skill:beta'],
      grants: ['skill:alpha'],
      actorRole: { key: 'operator', name: '运营', version: 3 },
    });
    expect(capabilities.resolvedPolicy.skills.ids).toEqual(['alpha']);
    expect(capabilities.actorRole).toMatchObject({
      key: 'operator',
      version: 3,
    });

    const memberHash = computeOrgEffectiveIdentityHash(subject, capabilities);
    const serviceCapabilities = compute({
      profile: profile({
        runtime_policy: subject.runtime_policy,
      }),
      registeredRefs: ['skill:alpha', 'skill:beta'],
      grants: ['skill:alpha'],
    });
    expect(memberHash).not.toBe(
      computeOrgEffectiveIdentityHash(
        profile({ runtime_policy: subject.runtime_policy }),
        serviceCapabilities,
      ),
    );
  });

  test('team organizations never receive host skills', () => {
    const subject = profile({
      runtime_policy: policy({
        skills: {
          mode: 'custom',
          ids: [],
          host: { mode: 'inherit', ids: [] },
        },
      }),
    });
    const capabilities = compute({
      profile: subject,
      registeredRefs: ['host_skill:host-one'],
      grants: ['host_skill:*'],
      teamOrganization: true,
    });
    expect(capabilities.managedKinds).not.toContain('host_skill');
    expect(capabilities.resolvedPolicy.skills.host).toMatchObject({
      mode: 'disabled',
    });
    expect(capabilities.resolvedPolicy.skills.host?.ids ?? []).toEqual([]);
  });

  test('ungranted MCP tools become disallowed SDK tools', () => {
    const subject = profile({
      runtime_policy: policy({ mcp: { mode: 'inherit', ids: [] } }),
    });
    const capabilities = compute({
      profile: subject,
      registeredRefs: [
        'mcp:user:crm',
        'mcp:user:crm#list',
        'mcp:user:crm#delete_all',
        'mcp:system:orders',
      ],
      // A granted tool mounts its server; sibling tools stay blocked.
      grants: ['mcp:user:crm#list'],
    });
    expect(capabilities.managedMcpServers).toEqual({
      system: [],
      user: ['crm'],
    });
    expect(capabilities.disallowedTools).toEqual(['mcp__crm__delete_all']);
    expect(capabilities.blocked).toEqual(
      expect.arrayContaining([
        {
          ref: 'mcp:system:orders',
          kind: 'mcp_server',
          reason: 'not_granted',
          scope: 'system',
          id: 'orders',
        },
        {
          ref: 'mcp:user:crm#delete_all',
          kind: 'mcp_tool',
          reason: 'not_granted',
          scope: 'user',
          id: 'crm',
          toolName: 'delete_all',
        },
      ]),
    );
  });

  test('mcp:* grants cover servers and their tools', () => {
    const subject = profile({
      runtime_policy: policy({ mcp: { mode: 'inherit', ids: [] } }),
    });
    const capabilities = compute({
      profile: subject,
      registeredRefs: ['mcp:user:crm', 'mcp:user:crm#delete_all'],
      grants: ['mcp:*'],
    });
    expect(capabilities.disallowedTools).toEqual([]);
    expect(capabilities.managedMcpServers).toEqual({
      system: [],
      user: ['crm'],
    });
  });

  test('the identity hash follows the effective MCP mount set', () => {
    const subject = profile({
      runtime_policy: policy({ mcp: { mode: 'inherit', ids: [] } }),
    });
    // Inherit mode keeps `resolvedPolicy.mcp` unchanged, so the mount set and
    // blocked catalogue must enter the fingerprint on their own.
    const before = compute({
      profile: subject,
      registeredRefs: ['mcp:user:crm', 'mcp:system:orders'],
      grants: ['mcp:*'],
    });
    const afterDisable = compute({
      profile: subject,
      registeredRefs: ['mcp:user:crm'],
      grants: ['mcp:*'],
    });

    expect(afterDisable.resolvedPolicy).toEqual(before.resolvedPolicy);
    expect(afterDisable.managedMcpServers).not.toEqual(
      before.managedMcpServers,
    );
    expect(computeOrgEffectiveIdentityHash(subject, afterDisable)).not.toBe(
      computeOrgEffectiveIdentityHash(subject, before),
    );
  });

  test('custom MCP selections drop servers outside the ceiling', () => {
    const subject = profile({
      runtime_policy: policy({
        mcp: { mode: 'custom', ids: ['system:orders', 'crm'] },
      }),
    });
    const capabilities = compute({
      profile: subject,
      registeredRefs: ['mcp:user:crm'],
      grants: ['mcp:user:crm'],
    });
    expect(capabilities.managedMcpServers).toEqual({
      system: [],
      user: ['crm'],
    });
    expect(capabilities.resolvedPolicy.mcp).toMatchObject({
      mode: 'custom',
      ids: ['crm'],
    });
  });
});
