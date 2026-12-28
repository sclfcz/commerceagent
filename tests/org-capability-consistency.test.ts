import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'org-consistency-'));

vi.mock('../src/config.js', () => ({
  STORE_DIR: path.join(tmp, 'db'),
  GROUPS_DIR: path.join(tmp, 'groups'),
  DATA_DIR: path.join(tmp, 'data'),
}));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
const { buildAgentCapabilityPreview } =
  await import('../src/agent-capability-preview.js');
const { toContainerAgentProfile } =
  await import('../src/container-agent-profile.js');
const { computeOrgEffectiveCapabilities, computeOrgEffectiveIdentityHash } =
  await import('../src/org-effective-capabilities.js');

import type { AgentProfile } from '../src/types.js';

beforeAll(() => {
  db.initDatabase();
  db.createUser({
    id: 'u1',
    username: 'u1',
    password_hash: 'hash',
    display_name: 'User One',
    role: 'admin',
    status: 'active',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  } as Parameters<typeof db.createUser>[0]);
  for (const id of ['alpha', 'beta']) {
    const root = path.join(tmp, 'data', 'skills', 'u1', id);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(
      path.join(root, 'SKILL.md'),
      `---\nname: ${id}\ndescription: ${id}\n---\n`,
    );
  }
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function profile(): AgentProfile {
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
    run_as: 'member',
    service_grants: [],
    runtime_policy: {
      ...db.normalizeAgentProfileRuntimePolicy(undefined),
      skills: { mode: 'custom', ids: ['alpha', 'beta'] },
    },
    identity_hash: '',
    version: 1,
    is_default: false,
    status: 'active',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

test('zero registration keeps ContainerInput byte-identical to the platform layer', () => {
  const base = profile();
  const capabilities = computeOrgEffectiveCapabilities({
    profile: base,
    runAs: 'service',
    registeredRefs: [],
    grants: [],
    catalogue: { skills: [], hostSkills: [], mcp: [] },
    teamOrganization: false,
  });
  const resolved: AgentProfile = {
    ...base,
    run_as: 'service',
    runtime_policy: capabilities.resolvedPolicy,
    identity_hash: computeOrgEffectiveIdentityHash(base, capabilities),
  };

  // The org layer passes the platform resolution through untouched; the
  // projector emits no organization-only keys.
  expect(capabilities.active).toBe(false);
  expect(toContainerAgentProfile(resolved)).toEqual(
    toContainerAgentProfile(resolved, capabilities),
  );
  expect(toContainerAgentProfile(resolved, capabilities)).not.toHaveProperty(
    'runAs',
  );
  expect(toContainerAgentProfile(resolved, capabilities)).not.toHaveProperty(
    'disallowedTools',
  );
  expect(toContainerAgentProfile(resolved, capabilities)).not.toHaveProperty(
    'orgManagedMcpServers',
  );
});

test('resolver, capability preview and ContainerInput agree', () => {
  const base = profile();
  const capabilities = computeOrgEffectiveCapabilities({
    profile: base,
    runAs: 'member',
    registeredRefs: ['skill:alpha', 'skill:beta', 'mcp:user:crm'],
    grants: ['skill:alpha', 'mcp:user:crm#list'],
    actorRole: { key: 'operator', name: '运营', version: 4 },
    catalogue: {
      skills: ['alpha', 'beta'],
      hostSkills: [],
      mcp: [{ scope: 'user', id: 'crm' }],
    },
    teamOrganization: false,
  });
  const resolved: AgentProfile = {
    ...base,
    runtime_policy: capabilities.resolvedPolicy,
    identity_hash: computeOrgEffectiveIdentityHash(base, capabilities),
  };

  const container = toContainerAgentProfile(resolved, capabilities)!;
  const preview = buildAgentCapabilityPreview({
    profile: resolved,
    ownerRole: 'admin',
    orgGate: capabilities,
  });

  // The runtime projects the same policy the resolver produced.
  expect(container.runtimePolicy).toEqual(capabilities.resolvedPolicy);
  expect(container.runAs).toBe('member');
  expect(container.identityHash).toBe(resolved.identity_hash);

  // The preview consumes the same object: blocked skills and servers are
  // annotated with the organization reason, never silently dropped.
  expect(preview.org).toMatchObject({
    active: true,
    runAs: 'member',
    actorRole: { key: 'operator', name: '运营', version: 4 },
    disallowedTools: container.disallowedTools ?? [],
  });
  const beta = preview.skills.entries.find(
    (entry) => entry.id === 'beta' && entry.source === 'managed',
  );
  expect(beta).toMatchObject({
    available: false,
    unavailableReason: 'not_granted',
  });
  expect(container.disallowedTools).toBeUndefined();

  // The preview manifest only contains the effective skill.
  expect(
    preview.skills.entries
      .filter((entry) => entry.available && entry.source === 'managed')
      .map((entry) => entry.id),
  ).toEqual(['alpha']);
});
