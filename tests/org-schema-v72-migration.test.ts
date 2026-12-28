import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'org-schema-v72-'));
const store = path.join(tmp, 'db');
const groups = path.join(tmp, 'groups');
const dbPath = path.join(store, 'messages.db');
fs.mkdirSync(store);
fs.mkdirSync(groups);

vi.mock('../src/config.js', () => ({ STORE_DIR: store, GROUPS_DIR: groups }));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
const { logger } = await import('../src/logger.js');
const time = '2026-08-01T00:00:00.000Z';

function seedV71() {
  const legacy = new Database(dbPath);
  legacy.exec(
    fs.readFileSync(
      new URL('./fixtures/org-schema-v71.sql', import.meta.url),
      'utf8',
    ),
  );
  legacy.exec(`
    INSERT INTO users (id, username, password_hash, display_name, status, created_at, updated_at)
    VALUES ('a', 'legacy-a', 'hash', 'Legacy A', 'active', '${time}', '${time}'),
           ('b', 'legacy-b', 'hash', '', 'active', '${time}', '${time}'),
           ('c', 'legacy-c', 'hash', '', 'disabled', '${time}', '${time}');
    INSERT INTO registered_groups (jid, name, folder, added_at, created_by, is_home)
    VALUES ('web:home-a', 'Home A', 'shared-legacy-folder', '${time}', 'a', 1),
           ('discord:home-b', 'Home B', 'shared-legacy-folder', '${time}', 'b', 1),
           ('discord:fallback', 'Fallback', 'shared-legacy-folder', '${time}', NULL, 0),
           ('discord:explicit', 'Explicit', 'shared-legacy-folder', '${time}', 'b', 0),
           ('discord:dangling', 'Dangling', 'shared-legacy-folder', '${time}', 'deleted', 0),
           ('discord:no-sibling', 'Unassigned', 'unassigned', '${time}', NULL, 0),
           ('discord:ownerless-home', 'Ownerless home', 'shared-legacy-folder', '${time}', NULL, 1),
           ('web:ownerless-workspace', 'Ownerless workspace', 'shared-legacy-folder', '${time}', NULL, 0);
    INSERT INTO workspaces (jid, folder, owner_user_id, name, is_home, created_at, updated_at)
    VALUES ('web:home-a', 'shared-legacy-folder', 'a', 'Home A', 1, '${time}', '${time}');
    INSERT INTO channel_accounts (id, owner_user_id, provider, name, secret_ref, created_at, updated_at)
    VALUES ('channel-b', 'b', 'discord', 'Channel B', 'test-secret-ref', '${time}', '${time}');
    INSERT INTO scheduled_tasks (id, group_folder, chat_jid, prompt, schedule_type, schedule_value, created_at, created_by)
    VALUES ('task-explicit', 'shared-legacy-folder', 'discord:fallback', 'Prompt', 'cron', '0 9 * * *', '${time}', 'b'),
           ('task-fallback', 'shared-legacy-folder', 'discord:fallback', 'Prompt', 'cron', '0 9 * * *', '${time}', NULL),
           ('task-orphan', 'unassigned', 'discord:no-sibling', 'Prompt', 'cron', '0 9 * * *', '${time}', NULL);
    INSERT INTO agent_builder_drafts (id, owner_user_id, source_group, source_chat_jid, definition_json, created_at, updated_at)
    VALUES ('draft-b', 'b', 'shared-legacy-folder', 'web:home-a', '{}', '${time}', '${time}');
    INSERT INTO billing_plans (id, name, created_at, updated_at) VALUES ('plan-a', 'Plan', '${time}', '${time}');
    INSERT INTO user_balances (user_id, balance_usd, total_deposited_usd, total_consumed_usd, updated_at)
    VALUES ('b', 12.5, 15, 2.5, '${time}');
    INSERT INTO balance_transactions (user_id, type, amount_usd, balance_after, actor_id, created_at)
    VALUES ('b', 'adjustment', 12.5, 12.5, 'a', '${time}'), ('deleted', 'adjustment', 5, 5, 'a', '${time}');
    INSERT INTO user_subscriptions (id, user_id, plan_id, started_at, created_at)
    VALUES ('sub-b', 'b', 'plan-a', '${time}', '${time}');
    INSERT INTO redeem_code_usage (code, user_id, redeemed_at) VALUES ('code-b', 'b', '${time}');
    INSERT INTO billing_audit_log (event_type, user_id, actor_id, created_at) VALUES ('test', 'b', 'a', '${time}');
    INSERT INTO daily_usage (user_id, date) VALUES ('b', '2026-08-01');
    INSERT INTO monthly_usage (user_id, month, updated_at) VALUES ('b', '2026-08', '${time}');
    INSERT INTO usage_events (event_id, user_id, group_folder) VALUES ('event-b', 'b', 'shared-legacy-folder');
    INSERT INTO usage_records (id, event_id, user_id, group_folder) VALUES ('usage-b', 'event-b', 'b', 'shared-legacy-folder');
    INSERT INTO usage_daily_summary (user_id, model, date) VALUES ('b', 'test-model', '2026-08-01');
  `);

  const profiles = [
    {
      id: 'custom',
      owner: 'a',
      model: 'model-v71',
      expected: [
        'host_skill:host-skill',
        'mcp:user:shop',
        'skill:managed-skill',
      ],
      policy: {
        skills: {
          mode: 'custom',
          ids: [' managed-skill ', 'managed-skill'],
          host: { mode: 'custom', ids: ['host-skill'] },
        },
        mcp: { mode: 'custom', ids: ['user:shop'] },
      },
    },
    {
      id: 'inherit',
      owner: 'b',
      model: null,
      expected: ['mcp:*', 'skill:*'],
      policy: {},
    },
    {
      id: 'legacy-host-inherit',
      owner: 'a',
      model: null,
      expected: ['host_skill:*', 'mcp:*', 'skill:*'],
      policy: { context: { source: 'host_claude' } },
    },
    {
      id: 'disabled',
      owner: 'b',
      model: null,
      expected: [],
      policy: {
        skills: { mode: 'disabled', ids: ['stale-skill'] },
        mcp: { mode: 'disabled', ids: ['user:stale'] },
      },
    },
    {
      id: 'mixed',
      owner: 'a',
      model: null,
      expected: ['mcp:system:catalog', 'skill:*'],
      policy: {
        mcp: { mode: 'custom', ids: ['system:catalog'] },
      },
    },
    {
      id: 'same-name-skills',
      owner: 'b',
      model: null,
      expected: ['host_skill:shop', 'skill:shop'],
      policy: {
        skills: {
          mode: 'custom',
          ids: ['shop'],
          host: { mode: 'custom', ids: ['shop'] },
        },
        mcp: { mode: 'disabled', ids: [] },
      },
    },
    {
      id: 'legacy-bare-mcp',
      owner: 'b',
      model: null,
      expected: ['mcp:user:shop', 'skill:shop'],
      policy: {
        skills: { mode: 'custom', ids: ['shop'] },
        mcp: { mode: 'custom', ids: ['shop', 'user:shop'] },
      },
    },
  ] as const;
  const insertProfile = legacy.prepare(`
    INSERT INTO agent_profiles (id, owner_user_id, name, model_config_id, runtime_policy, identity_hash, version, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 4, ?, ?)`);
  const expectedProfiles = profiles.map(
    ({ id, owner, model, expected, policy }) => {
      const normalized = db.normalizeAgentProfileRuntimePolicy(
        JSON.parse(JSON.stringify(policy)),
      );
      const hash = db.computeAgentProfileIdentityHash(
        '',
        true,
        normalized,
        id,
        model,
      );
      insertProfile.run(
        id,
        owner,
        id,
        model,
        JSON.stringify(normalized),
        hash,
        time,
        time,
      );
      return { id, owner, hash, grants: expected };
    },
  );
  legacy.close();
  return expectedProfiles;
}

function expectOrg(
  probe: Database.Database,
  table: string,
  key: string,
  value: string,
  org: string | null,
) {
  expect(
    probe.prepare(`SELECT org_id FROM ${table} WHERE ${key} = ?`).get(value),
  ).toEqual({ org_id: org });
}

afterAll(() => {
  if (db.isDatabaseInitialized()) db.closeDatabase();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('v72 backfills real v71 tables without changing legacy ownership, balance or identity', () => {
  const expectedProfiles = seedV71();
  db.initDatabase();
  // The v72 backfill still runs; the chain now continues to the current head.
  expect(db.getRouterState('schema_version')).toBe(
    String(db.CURRENT_SCHEMA_VERSION),
  );
  const probe = new Database(dbPath, { readonly: true });
  try {
    for (const userId of ['a', 'b', 'c']) {
      const orgId = `personal:${userId}`;
      expect(
        probe
          .prepare('SELECT id FROM organizations WHERE owner_user_id = ?')
          .all(userId),
      ).toEqual([{ id: orgId }]);
      expect(
        probe
          .prepare(
            'SELECT key, is_builtin FROM org_roles WHERE org_id = ? ORDER BY key',
          )
          .all(orgId),
      ).toEqual(
        ['admin', 'operator', 'owner', 'support'].map((key) => ({
          key,
          is_builtin: 1,
        })),
      );
      expect(
        probe
          .prepare(
            `SELECT m.user_id, m.status, r.key FROM org_members m
        JOIN org_roles r ON r.id = m.role_id WHERE m.org_id = ?`,
          )
          .all(orgId),
      ).toEqual([{ user_id: userId, status: 'active', key: 'owner' }]);
    }
    expectOrg(probe, 'registered_groups', 'jid', 'web:home-a', 'personal:a');
    expectOrg(
      probe,
      'registered_groups',
      'jid',
      'discord:fallback',
      'personal:a',
    );
    expect(
      db.getRegisteredGroup('discord:fallback')?.created_by,
    ).toBeUndefined();
    expectOrg(
      probe,
      'registered_groups',
      'jid',
      'discord:explicit',
      'personal:b',
    );
    for (const jid of [
      'discord:dangling',
      'discord:no-sibling',
      'discord:ownerless-home',
      'web:ownerless-workspace',
    ]) {
      expectOrg(probe, 'registered_groups', 'jid', jid, null);
    }
    expectOrg(probe, 'workspaces', 'jid', 'web:home-a', 'personal:a');
    expectOrg(probe, 'workspaces', 'jid', 'web:ownerless-workspace', null);
    expectOrg(probe, 'channel_accounts', 'id', 'channel-b', 'personal:b');
    expectOrg(probe, 'scheduled_tasks', 'id', 'task-explicit', 'personal:b');
    expectOrg(probe, 'scheduled_tasks', 'id', 'task-fallback', 'personal:a');
    expectOrg(probe, 'scheduled_tasks', 'id', 'task-orphan', null);
    expectOrg(probe, 'agent_builder_drafts', 'id', 'draft-b', 'personal:b');
    for (const table of [
      'user_balances',
      'balance_transactions',
      'user_subscriptions',
      'redeem_code_usage',
      'billing_audit_log',
      'daily_usage',
      'monthly_usage',
      'usage_events',
      'usage_records',
      'usage_daily_summary',
    ]) {
      expectOrg(probe, table, 'user_id', 'b', 'personal:b');
    }
    expectOrg(probe, 'balance_transactions', 'user_id', 'deleted', null);
    expect(db.getUserBalance('b')).toEqual({
      user_id: 'b',
      balance_usd: 12.5,
      total_deposited_usd: 15,
      total_consumed_usd: 2.5,
      updated_at: time,
    });
    expect(
      probe
        .prepare(
          'SELECT amount_usd, balance_after FROM balance_transactions ORDER BY id',
        )
        .all(),
    ).toEqual([
      { amount_usd: 12.5, balance_after: 12.5 },
      { amount_usd: 5, balance_after: 5 },
    ]);
    for (const { id, owner, hash, grants } of expectedProfiles) {
      expect(
        probe
          .prepare(
            'SELECT org_id, run_as, service_grants, identity_hash, version, updated_at FROM agent_profiles WHERE id = ?',
          )
          .get(id),
      ).toEqual({
        org_id: `personal:${owner}`,
        run_as: 'service',
        service_grants: JSON.stringify(grants),
        identity_hash: hash,
        version: 4,
        updated_at: time,
      });
      expect(db.getAgentProfile(id)?.service_grants).toEqual(grants);
    }
    expect(probe.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      {
        unresolved: expect.objectContaining({
          registered_groups: 4,
          scheduled_tasks: 1,
          balance_transactions: 1,
        }),
      },
      expect.stringContaining('unassigned'),
    );
  } finally {
    probe.close();
  }

  db.closeDatabase();
  db.initDatabase();
  const reloaded = new Database(dbPath, { readonly: true });
  try {
    for (const [table, expected] of [
      ['organizations', 3],
      ['org_members', 3],
      ['org_roles', 12],
    ] as const) {
      expect(
        reloaded.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(),
      ).toEqual({ count: expected });
    }
    expectOrg(
      reloaded,
      'registered_groups',
      'jid',
      'discord:fallback',
      'personal:a',
    );
    expect(db.getAgentProfile('custom')?.identity_hash).toBe(
      expectedProfiles[0].hash,
    );
  } finally {
    reloaded.close();
  }
});
