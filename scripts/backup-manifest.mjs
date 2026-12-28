#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

export const MANAGED_BACKUP_COMPONENTS = [
  'config',
  'groups',
  'sessions',
  'skills',
  'mcp-servers',
  'plugins',
  'memory',
  'avatars',
  'extra',
  'builtin-skills',
  'db',
];

const [, , dataDirArg] = process.argv;
if (!dataDirArg) {
  console.error('Usage: node scripts/backup-manifest.mjs <staged-data-dir>');
  process.exit(2);
}

const dataDir = path.resolve(dataDirArg);
// Workspace Memory (PGlite) is only managed by a backup that captured it.
// Leaving it out of `managedComponents` otherwise keeps an authoritative
// restore from deleting the live memory store it never snapshotted.
const OPTIONAL_BACKUP_COMPONENTS = ['memory-pg'];
const isStagedDir = (component) =>
  fs
    .statSync(path.join(dataDir, component), { throwIfNoEntry: false })
    ?.isDirectory();
const managedComponents = [
  ...MANAGED_BACKUP_COMPONENTS,
  ...OPTIONAL_BACKUP_COMPONENTS.filter(isStagedDir),
];
const presentComponents = managedComponents.filter(isStagedDir);

fs.writeFileSync(
  path.join(dataDir, 'backup-manifest.json'),
  `${JSON.stringify(
    {
      formatVersion: 2,
      managedComponents,
      presentComponents,
      excludedTransientComponents: ['ipc', 'env', 'streaming-buffer', 'logs'],
    },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);
