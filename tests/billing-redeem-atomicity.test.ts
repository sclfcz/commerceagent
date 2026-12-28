/**
 * Redeeming a code consumes it and applies its value in one transaction. If
 * the apply step fails, the code must stay unused so the user can retry.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'billing-redeem-'));
const storeDir = path.join(root, 'store');
const groupsDir = path.join(root, 'groups');
const dataDir = path.join(root, 'data');

vi.mock('../src/config.js', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  STORE_DIR: storeDir,
  GROUPS_DIR: groupsDir,
  DATA_DIR: dataDir,
}));

const db = await import('../src/db.js');
const billing = await import('../src/billing.js');

const userId = 'redeem-user';

function seedCode(
  code: string,
  type: 'balance' | 'trial',
  valueUsd: number | null,
) {
  db.createRedeemCode({
    code,
    type,
    value_usd: valueUsd,
    plan_id: null,
    duration_days: type === 'trial' ? 7 : null,
    max_uses: 1,
    used_count: 0,
    expires_at: null,
    created_by: userId,
    notes: null,
    batch_id: null,
    created_at: new Date().toISOString(),
  });
}

beforeAll(() => {
  fs.mkdirSync(storeDir, { recursive: true });
  fs.mkdirSync(groupsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  db.initDatabase();
  const now = new Date().toISOString();
  db.createUser({
    id: userId,
    username: userId,
    password_hash: 'hash',
    display_name: 'Redeem User',
    role: 'member',
    status: 'active',
    permissions: [],
    must_change_password: false,
    created_at: now,
    updated_at: now,
  });
});

afterAll(() => {
  db.closeDatabase();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('redeemCode atomicity', () => {
  test('a balance code is consumed exactly once and credits the user', () => {
    seedCode('BAL-ONCE', 'balance', 5);
    const before = db.getUserBalance(userId).balance_usd;

    expect(billing.redeemCode(userId, 'BAL-ONCE').success).toBe(true);
    expect(db.getUserBalance(userId).balance_usd).toBeCloseTo(before + 5);
    expect(db.getRedeemCode('BAL-ONCE')!.used_count).toBe(1);

    expect(billing.redeemCode(userId, 'BAL-ONCE').success).toBe(false);
    expect(db.getUserBalance(userId).balance_usd).toBeCloseTo(before + 5);
  });

  test('a failed apply step leaves the code unused', () => {
    // With no subscription and no default plan, redeemTrial cannot apply.
    const raw = new Database(path.join(storeDir, 'messages.db'));
    raw.prepare('UPDATE billing_plans SET is_default = 0').run();
    raw.prepare('DELETE FROM user_subscriptions WHERE user_id = ?').run(userId);
    raw.close();
    expect(billing.getUserEffectivePlan(userId)).toBeNull();
    seedCode('TRIAL-NOPLAN', 'trial', null);

    const result = billing.redeemCode(userId, 'TRIAL-NOPLAN');
    expect(result.success).toBe(false);
    expect(db.getRedeemCode('TRIAL-NOPLAN')!.used_count).toBe(0);
    expect(db.hasUserRedeemedCode(userId, 'TRIAL-NOPLAN')).toBe(false);
  });
});
