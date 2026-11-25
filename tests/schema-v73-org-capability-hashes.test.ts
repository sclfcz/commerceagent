import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-v73-'));
const store = path.join(tmp, 'db');
const groups = path.join(tmp, 'groups');
const dbPath = path.join(store, 'messages.db');
fs.mkdirSync(store, { recursive: true });
fs.mkdirSync(groups, { recursive: true });

vi.mock('../src/config.js', () => ({
  STORE_DIR: store,
  GROUPS_DIR: groups,
  DATA_DIR: path.join(tmp, 'data'),
}));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
const { planAgentProfileSessionContinuity } =
  await import('../src/session-continuity.js');

const now = '2026-08-01T00:00:00.000Z';

afterAll(() => {
  try {
    db.closeDatabase();
  } catch {
    // A failed migration deliberately closes its connection.
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('v72 -> v73 re-projects identity hashes without a refresh notice', () => {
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
  const profile = db.createAgentProfile({
    orgId: db.getOrgStore().getPersonalOrgId('owner')!,
    ownerUserId: 'owner',
    name: 'Legacy Agent',
    runtimePolicy: { skills: { mode: 'custom', ids: ['writer'] } },
  });
  const realHash = profile.identity_hash;
  // Simulate a stored projection from before the format changed.
  db.setSession('legacy-folder', 'session-1', null, {
    agentProfileId: profile.id,
    agentProfileVersion: profile.version,
    identityHash: 'old-format-hash',
  });
  db.setSession('legacy-folder', 'runtime-1', 'runtime-agent', {
    agentProfileId: profile.id,
    agentProfileVersion: profile.version,
    identityHash: 'old-format-hash',
  });
  db.closeDatabase();

  const raw = new Database(dbPath);
  raw
    .prepare(
      "UPDATE router_state SET value = '72' WHERE key = 'schema_version'",
    )
    .run();
  raw
    .prepare('UPDATE agent_profiles SET identity_hash = ? WHERE id = ?')
    .run('old-format-hash', profile.id);
  raw
    .prepare(
      "UPDATE org_roles SET capability_grants = '[]' WHERE key IN ('owner', 'admin')",
    )
    .run();
  raw.close();

  db.initDatabase();

  const migrated = db.getAgentProfile(profile.id)!;
  expect(migrated.identity_hash).toBe(realHash);
  const session = db.getSessionAgentIdentity('legacy-folder', null);
  expect(session?.identity_hash).toBe(realHash);
  const runtime = db.getSessionAgentIdentity('legacy-folder', 'runtime-agent');
  expect(runtime?.identity_hash).toBe(realHash);

  expect(
    planAgentProfileSessionContinuity(
      db.getSessionAgentIdentity('legacy-folder', null),
      migrated,
    ),
  ).toEqual({ kind: 'unchanged' });

  const ownerRole = db
    .getOrgStore()
    .listOrgRoles(db.getOrgStore().getPersonalOrgId('owner')!)
    .find((role) => role.key === 'owner')!;
  expect(ownerRole.capability_grants).toEqual(
    expect.arrayContaining(['skill:*', 'host_skill:*', 'mcp:*']),
  );

  // The migration is idempotent.
  db.closeDatabase();
  db.initDatabase();
  expect(db.getAgentProfile(profile.id)?.identity_hash).toBe(realHash);
});
