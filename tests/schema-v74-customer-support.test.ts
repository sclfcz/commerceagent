import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, describe, expect, test, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-v74-support-'));
const storeDir = path.join(root, 'db');
const groupsDir = path.join(root, 'groups');
fs.mkdirSync(storeDir, { recursive: true });
fs.mkdirSync(groupsDir, { recursive: true });

vi.mock('../src/config.js', () => ({
  STORE_DIR: storeDir,
  GROUPS_DIR: groupsDir,
  DATA_DIR: path.join(root, 'data'),
}));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const dbPath = path.join(storeDir, 'messages.db');
const backupDir = path.join(storeDir, 'migration-backups');

const db = await import('../src/db.js');

afterAll(() => {
  try {
    db.closeDatabase();
  } catch {
    // The migration may already have closed the connection.
  }
  fs.rmSync(root, { recursive: true, force: true });
});

function columns(probe: Database.Database, table: string): string[] {
  return (
    probe.prepare(`PRAGMA table_info(${table})`).all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);
}

function listBackups(): string[] {
  return fs.existsSync(backupDir) ? fs.readdirSync(backupDir) : [];
}

describe('v74 customer-support migration', () => {
  test('backs up v73, creates org-scoped tables, and reaches head', () => {
    // Build a real v73 database: a head database without the v74 tables and
    // with the version marker rolled back.
    db.initDatabase();
    db.closeDatabase();
    const seed = new Database(dbPath);
    seed.exec(`
      DROP TABLE refund_requests;
      DROP TABLE human_handoffs;
    `);
    seed
      .prepare("UPDATE router_state SET value = '73' WHERE key = ?")
      .run('schema_version');
    seed
      .prepare('INSERT INTO router_state (key, value) VALUES (?, ?)')
      .run('seeded_marker', 'keep-me');
    seed.close();
    const backupsBefore = listBackups();

    db.initDatabase();
    db.closeDatabase();

    const probe = new Database(dbPath, { readonly: true });
    expect(
      probe
        .prepare('SELECT value FROM router_state WHERE key = ?')
        .get('schema_version'),
    ).toEqual({ value: String(db.CURRENT_SCHEMA_VERSION) });
    expect(
      probe
        .prepare('SELECT value FROM router_state WHERE key = ?')
        .get('seeded_marker'),
    ).toEqual({ value: 'keep-me' });

    expect(columns(probe, 'refund_requests')).toEqual(
      expect.arrayContaining([
        'request_id',
        'group_folder',
        'org_id',
        'agent_id',
        'session_id',
        'chat_jid',
        'created_by',
        'order_id',
        'amount',
        'currency',
        'status',
        'created_at',
        'updated_at',
      ]),
    );
    expect(columns(probe, 'human_handoffs')).toEqual(
      expect.arrayContaining([
        'handoff_id',
        'group_folder',
        'org_id',
        'agent_id',
        'session_id',
        'chat_jid',
        'created_by',
        'order_id',
        'reason',
        'status',
        'created_at',
        'updated_at',
      ]),
    );
    // org_id references organizations like the v72 resource columns.
    for (const table of ['refund_requests', 'human_handoffs']) {
      const fks = probe
        .prepare(`PRAGMA foreign_key_list(${table})`)
        .all() as Array<{ table: string; from: string; to: string }>;
      expect(fks).toEqual([
        expect.objectContaining({
          table: 'organizations',
          from: 'org_id',
          to: 'id',
        }),
      ]);
    }
    const indexes = probe
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type = 'index' AND name IN (
           'idx_refund_requests_open_order',
           'idx_human_handoffs_open_order'
         )
         ORDER BY name`,
      )
      .all() as Array<{ name: string; sql: string }>;
    expect(indexes.map((row) => row.name)).toEqual([
      'idx_human_handoffs_open_order',
      'idx_refund_requests_open_order',
    ]);
    // The idempotency boundary must stay a partial unique index, not a plain
    // one: resolved requests may be re-applied.
    for (const index of indexes) {
      expect(index.sql).toContain('UNIQUE INDEX');
      expect(index.sql).toContain("WHERE status = '");
    }
    probe.close();

    const created = listBackups().filter(
      (name) => !backupsBefore.includes(name),
    );
    expect(created).toHaveLength(1);
    expect(created[0]).toContain(
      `messages-v73-to-v${db.CURRENT_SCHEMA_VERSION}-`,
    );
  });

  test('re-running init is idempotent and creates no second backup', () => {
    const backupsBefore = listBackups();
    db.initDatabase();
    expect(db.getRouterState('schema_version')).toBe(
      String(db.CURRENT_SCHEMA_VERSION),
    );
    db.closeDatabase();
    expect(listBackups()).toEqual(backupsBefore);
  });

  test('refuses to open a database newer than head', () => {
    const raw = new Database(dbPath);
    raw
      .prepare('UPDATE router_state SET value = ? WHERE key = ?')
      .run(String(db.CURRENT_SCHEMA_VERSION + 1), 'schema_version');
    raw.close();
    expect(() => db.initDatabase()).toThrow(/refusing downgrade/);
  });
});
