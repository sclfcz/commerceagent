/**
 * A failed versioned migration step must leave the recorded schema version at
 * the last step that committed, so the next start resumes there. Before this
 * fix every step wrote the head version, so a restart after a failed later
 * step skipped it for good.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, describe, expect, test, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schema-step-resume-'));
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
const db = await import('../src/db.js');

afterAll(() => {
  try {
    db.closeDatabase();
  } catch {
    // initDatabase closes the connection itself when a step throws.
  }
  fs.rmSync(root, { recursive: true, force: true });
});

function readVersion(): string | undefined {
  const probe = new Database(dbPath, { readonly: true });
  try {
    return (
      probe
        .prepare('SELECT value FROM router_state WHERE key = ?')
        .get('schema_version') as { value: string } | undefined
    )?.value;
  } finally {
    probe.close();
  }
}

function tableExists(name: string): boolean {
  const probe = new Database(dbPath, { readonly: true });
  try {
    return Boolean(
      probe
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .get(name),
    );
  } finally {
    probe.close();
  }
}

describe('versioned migration steps', () => {
  test('a failed v74 step keeps v73 recorded and reruns on the next start', () => {
    db.initDatabase();
    db.closeDatabase();
    expect(readVersion()).toBe(String(db.CURRENT_SCHEMA_VERSION));

    // Roll back to v72 and make the v74 step fail: a view named like the
    // table makes CREATE TABLE IF NOT EXISTS a no-op and the index fail.
    const seed = new Database(dbPath);
    seed.exec(`
      DROP TABLE refund_requests;
      DROP TABLE human_handoffs;
      CREATE VIEW refund_requests AS SELECT 1 AS id;
    `);
    seed
      .prepare("UPDATE router_state SET value = '72' WHERE key = ?")
      .run('schema_version');
    seed.close();

    expect(() => db.initDatabase()).toThrow();
    // v73 committed, v74 did not.
    expect(readVersion()).toBe('73');
    expect(tableExists('refund_requests')).toBe(false);

    const fix = new Database(dbPath);
    fix.exec('DROP VIEW refund_requests;');
    fix.close();

    db.initDatabase();
    db.closeDatabase();
    expect(readVersion()).toBe(String(db.CURRENT_SCHEMA_VERSION));
    expect(tableExists('refund_requests')).toBe(true);
    expect(tableExists('human_handoffs')).toBe(true);
  });
});
