/**
 * `make backup` must carry Workspace Memory (PGlite under data/memory-pg).
 * Before this, the directory was not in the backup list, so a restore brought
 * back workspaces with empty memory. A live PGlite directory cannot be copied
 * consistently, so the backup refuses while it is open unless the operator
 * opts out, and an opted-out backup must not wipe the memory store on restore.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import Database from 'better-sqlite3';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, describe, expect, test } from 'vitest';

const execFileAsync = promisify(execFile);
const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-memory-pg-'));

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (!address || typeof address === 'string') throw new Error('no port');
  return address.port;
}

function seedSqlite(dataDir: string): void {
  fs.mkdirSync(path.join(dataDir, 'db'), { recursive: true });
  const db = new Database(path.join(dataDir, 'db', 'messages.db'));
  db.exec('CREATE TABLE sample (id INTEGER PRIMARY KEY)');
  db.close();
}

async function seedMemory(dataDir: string, value: string): Promise<void> {
  const pg = await PGlite.create({ dataDir: path.join(dataDir, 'memory-pg') });
  await pg.exec(`CREATE TABLE IF NOT EXISTS notes (body text);`);
  await pg.query('INSERT INTO notes (body) VALUES ($1)', [value]);
  await pg.close();
}

async function readMemory(dataDir: string): Promise<string[]> {
  const pg = await PGlite.create({ dataDir: path.join(dataDir, 'memory-pg') });
  try {
    const result = await pg.query<{ body: string }>(
      'SELECT body FROM notes ORDER BY body',
    );
    return result.rows.map((row) => row.body);
  } finally {
    await pg.close();
  }
}

async function backup(
  dataDir: string,
  backupDir: string,
  extra: string[] = [],
): Promise<string> {
  await execFileAsync(
    'make',
    [
      'backup',
      `RUNTIME_DATA_DIR=${dataDir}`,
      `BACKUP_DIR=${backupDir}`,
      ...extra,
    ],
    { cwd: root },
  );
  const archive = fs
    .readdirSync(backupDir)
    .find((name) => name.endsWith('.tar.gz'));
  return path.join(backupDir, archive!);
}

async function restore(archive: string, dataDir: string): Promise<void> {
  await execFileAsync(
    'node',
    [
      'scripts/restore-backup.mjs',
      'restore',
      archive,
      dataDir,
      String(await freePort()),
    ],
    { cwd: root },
  );
}

describe('make backup with Workspace Memory', () => {
  test('captures a stopped PGlite store and restores it', async () => {
    const source = path.join(tmp, 'stopped-source');
    const target = path.join(tmp, 'stopped-target');
    seedSqlite(source);
    await seedMemory(source, 'remember-me');

    const archive = await backup(source, path.join(tmp, 'stopped-backups'));

    seedSqlite(target);
    await seedMemory(target, 'stale-target');
    await restore(archive, target);

    expect(await readMemory(target)).toEqual(['remember-me']);
  }, 60_000);

  test('refuses while the store is open, and an opted-out backup keeps the live store on restore', async () => {
    const source = path.join(tmp, 'live-source');
    const target = path.join(tmp, 'live-target');
    seedSqlite(source);
    await seedMemory(source, 'source-memory');
    // A running service leaves postmaster.pid in the PGlite directory.
    fs.writeFileSync(
      path.join(source, 'memory-pg', 'postmaster.pid'),
      '-42\n/pglite/data\n',
    );

    await expect(
      backup(source, path.join(tmp, 'live-backups-refused')),
    ).rejects.toThrow(/memory-pg/);

    const archive = await backup(source, path.join(tmp, 'live-backups-skip'), [
      'BACKUP_SKIP_MEMORY_PG=1',
    ]);

    seedSqlite(target);
    await seedMemory(target, 'target-memory');
    await restore(archive, target);

    expect(await readMemory(target)).toEqual(['target-memory']);
  }, 60_000);
});
