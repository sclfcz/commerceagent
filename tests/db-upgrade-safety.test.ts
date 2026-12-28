import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'db-upgrade-safety-'));
const store = path.join(tmp, 'db');
const groups = path.join(tmp, 'groups');
const dbPath = path.join(store, 'messages.db');
const migrationBackups = path.join(tmp, 'migration-backups');
fs.mkdirSync(store, { recursive: true });
fs.mkdirSync(groups, { recursive: true });

vi.mock('../src/config.js', () => ({ STORE_DIR: store, GROUPS_DIR: groups }));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');

beforeEach(() => {
  if (db.isDatabaseInitialized()) db.closeDatabase();
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(dbPath + suffix, { force: true });
  }
  fs.rmSync(migrationBackups, { recursive: true, force: true });
  delete process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR;
});

afterAll(() => {
  delete process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR;
  try {
    db.closeDatabase();
  } catch {
    // A failed migration deliberately closes its connection.
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

function tableExists(probe: Database.Database, table: string): boolean {
  return Boolean(
    probe
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table),
  );
}

describe('database upgrade safety gate', () => {
  test('backs up before destructive migration, preserves audit orphans, and aborts when backup fails', () => {
    db.initDatabase();
    db.closeDatabase();
    expect(fs.existsSync(migrationBackups)).toBe(false);

    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE group_members (
        group_folder TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member',
        added_at TEXT NOT NULL,
        added_by TEXT,
        PRIMARY KEY (group_folder, user_id)
      );
      INSERT INTO group_members VALUES (
        'audit-workspace', 'legacy-member', 'member',
        '2026-07-16T00:00:00.000Z', 'operator'
      );
      INSERT INTO balance_transactions (
        user_id, type, amount_usd, balance_after, description,
        source, operator_type, created_at
      ) VALUES (
        'deleted-user', 'adjustment', 12.5, 12.5, 'retained audit evidence',
        'system_adjustment', 'system', '2026-07-16T00:00:00.000Z'
      );
      UPDATE router_state SET value = '39' WHERE key = 'schema_version';
    `);
    legacy.close();

    process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR = migrationBackups;
    db.initDatabase();
    expect(db.getRouterState('schema_version')).toBe(
      String(db.CURRENT_SCHEMA_VERSION),
    );
    db.closeDatabase();

    const backupNames = fs.readdirSync(migrationBackups);
    expect(backupNames).toHaveLength(1);
    const backup = new Database(path.join(migrationBackups, backupNames[0]), {
      readonly: true,
    });
    expect(
      (
        backup
          .prepare(
            "SELECT value FROM router_state WHERE key = 'schema_version'",
          )
          .get() as { value: string }
      ).value,
    ).toBe('39');
    expect(tableExists(backup, 'group_members')).toBe(true);
    expect(
      (
        backup
          .prepare(
            "SELECT COUNT(*) AS count FROM balance_transactions WHERE user_id = 'deleted-user'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(1);
    backup.close();

    const migrated = new Database(dbPath);
    expect(tableExists(migrated, 'group_members')).toBe(false);
    expect(
      (
        migrated
          .prepare(
            "SELECT COUNT(*) AS count FROM balance_transactions WHERE user_id = 'deleted-user'",
          )
          .get() as { count: number }
      ).count,
    ).toBe(1);
    migrated.exec(`
      CREATE TABLE group_members (
        group_folder TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'member',
        added_at TEXT NOT NULL,
        added_by TEXT,
        PRIMARY KEY (group_folder, user_id)
      );
      INSERT INTO group_members VALUES (
        'must-survive', 'legacy-member', 'member',
        '2026-07-16T00:00:00.000Z', 'operator'
      );
      UPDATE router_state SET value = '50' WHERE key = 'schema_version';
    `);
    migrated.close();

    const invalidBackupDir = path.join(tmp, 'not-a-directory');
    fs.writeFileSync(invalidBackupDir, 'blocks mkdir');
    process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR = invalidBackupDir;
    expect(() => db.initDatabase()).toThrow(/pre-migration backup failed/);

    const afterFailure = new Database(dbPath, { readonly: true });
    expect(tableExists(afterFailure, 'group_members')).toBe(true);
    expect(
      (
        afterFailure
          .prepare(
            "SELECT value FROM router_state WHERE key = 'schema_version'",
          )
          .get() as { value: string }
      ).value,
    ).toBe('50');
    afterFailure.close();

    process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR = migrationBackups;
    db.initDatabase();
    db.closeDatabase();
    const backupCountAfterRetry = fs.readdirSync(migrationBackups).length;
    db.initDatabase();
    expect(db.getRouterState('schema_version')).toBe(
      String(db.CURRENT_SCHEMA_VERSION),
    );
    db.closeDatabase();
    expect(fs.readdirSync(migrationBackups)).toHaveLength(
      backupCountAfterRetry,
    );
  });
});

function seedV71Balance(): void {
  const old = new Database(dbPath);
  try {
    old.exec(
      fs.readFileSync(
        new URL('./fixtures/org-schema-v71.sql', import.meta.url),
        'utf8',
      ),
    );
    old.exec(`
      INSERT INTO users (id, username, password_hash, created_at, updated_at)
      VALUES ('legacy', 'legacy', 'hash', '2026-08-01', '2026-08-01');
      INSERT INTO user_balances (user_id, balance_usd, updated_at)
      VALUES ('legacy', 31.25, '2026-08-01');
    `);
  } finally {
    old.close();
  }
}

function expectOriginalV71(file: string): void {
  const probe = new Database(file, { readonly: true });
  try {
    expect(tableExists(probe, 'organizations')).toBe(false);
    expect(
      probe.prepare('PRAGMA table_info(user_balances)').all(),
    ).not.toContainEqual(expect.objectContaining({ name: 'org_id' }));
    expect(
      probe
        .prepare("SELECT value FROM router_state WHERE key = 'schema_version'")
        .get(),
    ).toEqual({ value: '71' });
    expect(
      probe
        .prepare('SELECT balance_usd FROM user_balances WHERE user_id = ?')
        .get('legacy'),
    ).toEqual({ balance_usd: 31.25 });
  } finally {
    probe.close();
  }
}

describe('v72 organization upgrade safety', () => {
  test('keeps the original v71 data in the backup and aborts before adding org columns if backup fails', () => {
    seedV71Balance();
    const invalidDir = path.join(tmp, 'v72-backup-blocked');
    fs.writeFileSync(invalidDir, 'blocks mkdir');
    process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR = invalidDir;
    expect(() => db.initDatabase()).toThrow(
      `migration v71→v${db.CURRENT_SCHEMA_VERSION}: pre-migration backup failed`,
    );
    expectOriginalV71(dbPath);

    process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR = migrationBackups;
    db.initDatabase();
    expect(db.getRouterState('schema_version')).toBe(
      String(db.CURRENT_SCHEMA_VERSION),
    );
    expect(db.getUserBalance('legacy').balance_usd).toBe(31.25);
    db.closeDatabase();
    const backups = fs.readdirSync(migrationBackups);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(
      new RegExp(`^messages-v71-to-v${db.CURRENT_SCHEMA_VERSION}-`),
    );
    expectOriginalV71(path.join(migrationBackups, backups[0]));

    db.initDatabase();
    expect(fs.readdirSync(migrationBackups)).toEqual(backups);
  });

  test('rolls back v72 schema and backfill if writing the version fails', () => {
    seedV71Balance();
    const probe = new Database(dbPath);
    // The v72 step commits its own version number, not the head version.
    probe.exec(`CREATE TRIGGER fail_v72_version BEFORE INSERT ON router_state
      WHEN NEW.key = 'schema_version' AND NEW.value = '72'
      BEGIN SELECT RAISE(ABORT, 'injected upgrade failure'); END`);
    probe.close();
    process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR = migrationBackups;
    expect(() => db.initDatabase()).toThrow('injected upgrade failure');
    expectOriginalV71(dbPath);
  });

  test('rejects a newer-than-head database before creating tables or writing a backup', () => {
    const futureVersion = db.CURRENT_SCHEMA_VERSION + 1;
    const future = new Database(dbPath);
    future.exec(`CREATE TABLE router_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO router_state (key, value) VALUES ('schema_version', '${futureVersion}');`);
    future.close();
    process.env.COMMERCEAGENT_MIGRATION_BACKUP_DIR = migrationBackups;
    expect(() => db.initDatabase()).toThrow(
      `schema v${futureVersion} is newer than supported v${db.CURRENT_SCHEMA_VERSION}; refusing downgrade`,
    );
    expect(fs.existsSync(migrationBackups)).toBe(false);
    const probe = new Database(dbPath, { readonly: true });
    try {
      expect(tableExists(probe, 'organizations')).toBe(false);
      expect(tableExists(probe, 'users')).toBe(false);
      expect(
        probe
          .prepare(
            "SELECT value FROM router_state WHERE key = 'schema_version'",
          )
          .get(),
      ).toEqual({ value: String(futureVersion) });
    } finally {
      probe.close();
    }
  });
});

describe('schema version head', () => {
  test('pins the head version so a bump stays a reviewed decision', () => {
    // Deliberately a literal. The migration tests above compare against
    // CURRENT_SCHEMA_VERSION, which makes each of them tautological on its
    // own: initDatabase stores the very constant they assert on. This is the
    // one assertion that fails when the head moves, forcing whoever bumps it
    // to confirm the matching migration block — and a test covering it —
    // actually landed. Update the literal in the same commit as the migration.
    // v74: adds refund_requests and human_handoffs; see
    // tests/schema-v74-customer-support.test.ts for migration coverage.
    expect(db.CURRENT_SCHEMA_VERSION).toBe(74);
  });
});
