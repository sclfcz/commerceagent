import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
  bindCustomerSupportDatabase,
  createCustomerSupportSchema,
  handleCreateRefundRequestIpc,
  handleEscalateToHumanIpc,
  listHandoffs,
  listRefundRequests,
  openRefundRequest,
  recordHandoff,
  type CustomerSupportActor,
} from '../src/customer-support.js';

let db: Database.Database;

const workspaceA: CustomerSupportActor = {
  groupFolder: 'workspace-a',
  orgId: 'personal:user-a',
  agentId: 'agent-a',
  sessionId: 'session-a',
  createdBy: 'user-a',
  chatJid: 'web:workspace-a',
};

const workspaceB: CustomerSupportActor = {
  groupFolder: 'workspace-b',
  orgId: 'org-team-b',
  agentId: null,
  sessionId: null,
  createdBy: 'user-b',
  chatJid: null,
};

const scopeA = { groupFolder: 'workspace-a', orgId: 'personal:user-a' };
const scopeB = { groupFolder: 'workspace-b', orgId: 'org-team-b' };

beforeEach(() => {
  db = new Database(':memory:');
  // org_id references organizations; the real table lives in org-store.
  db.exec(`
    CREATE TABLE organizations (id TEXT PRIMARY KEY);
    INSERT INTO organizations (id) VALUES ('personal:user-a'), ('org-team-b');
  `);
  createCustomerSupportSchema(db);
  bindCustomerSupportDatabase(db);
});

afterEach(() => {
  bindCustomerSupportDatabase(null);
  db.close();
});

describe('customer support schema', () => {
  test('is idempotent and keeps the per-order idempotency index', () => {
    createCustomerSupportSchema(db);
    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name IN ('refund_requests', 'human_handoffs')
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((row) => row.name)).toEqual([
      'human_handoffs',
      'refund_requests',
    ]);
    const indexes = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'index' AND name LIKE 'idx_%'
         ORDER BY name`,
      )
      .all() as Array<{ name: string }>;
    expect(indexes.map((row) => row.name)).toEqual([
      'idx_human_handoffs_open_order',
      'idx_human_handoffs_org_id',
      'idx_human_handoffs_workspace_created',
      'idx_refund_requests_open_order',
      'idx_refund_requests_org_id',
      'idx_refund_requests_workspace_created',
    ]);
  });
});

describe('refund requests', () => {
  test('records a pending request attributed to the calling workspace', () => {
    const result = openRefundRequest({
      actor: workspaceA,
      orderId: ' ORD-100 ',
      amount: 118.5,
      currency: ' usd ',
      now: '2026-11-17T00:00:00.000Z',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.request).toMatchObject({
      group_folder: 'workspace-a',
      agent_id: 'agent-a',
      session_id: 'session-a',
      created_by: 'user-a',
      chat_jid: 'web:workspace-a',
      order_id: 'ORD-100',
      amount: 118.5,
      currency: 'USD',
      status: 'pending',
      created_at: '2026-11-17T00:00:00.000Z',
    });
  });

  test('rejects a second pending request for the same order', () => {
    const first = openRefundRequest({
      actor: workspaceA,
      orderId: 'ORD-100',
      amount: 10,
      currency: 'USD',
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = openRefundRequest({
      actor: workspaceA,
      orderId: 'ORD-100',
      amount: 12,
      currency: 'USD',
    });
    expect(second.ok).toBe(false);
    if (second.ok || second.code !== 'duplicate_refund_request') return;
    expect(second.existing.request_id).toBe(first.request.request_id);
    expect(listRefundRequests()).toHaveLength(1);
  });

  test('allows a new request once the previous one is no longer pending', () => {
    const first = openRefundRequest({
      actor: workspaceA,
      orderId: 'ORD-100',
      amount: 10,
      currency: 'USD',
    });
    expect(first.ok).toBe(true);
    db.prepare(
      "UPDATE refund_requests SET status = 'approved' WHERE order_id = ?",
    ).run('ORD-100');
    const second = openRefundRequest({
      actor: workspaceA,
      orderId: 'ORD-100',
      amount: 10,
      currency: 'USD',
    });
    expect(second.ok).toBe(true);
    expect(listRefundRequests()).toHaveLength(2);
    expect(
      listRefundRequests({ status: 'pending' }).map((row) => row.request_id),
    ).toEqual([second.ok ? second.request.request_id : '']);
  });

  test('validates order, amount and currency before writing', () => {
    const invalid = [
      { orderId: '', amount: 10, currency: 'USD', detail: 'order_id_invalid' },
      {
        orderId: 'x'.repeat(129),
        amount: 10,
        currency: 'USD',
        detail: 'order_id_invalid',
      },
      {
        orderId: 'ORD-1',
        amount: 0,
        currency: 'USD',
        detail: 'amount_invalid',
      },
      {
        orderId: 'ORD-1',
        amount: -5,
        currency: 'USD',
        detail: 'amount_invalid',
      },
      {
        orderId: 'ORD-1',
        amount: Number.NaN,
        currency: 'USD',
        detail: 'amount_invalid',
      },
      {
        orderId: 'ORD-1',
        amount: 1_000_000_000_001,
        currency: 'USD',
        detail: 'amount_invalid',
      },
      {
        orderId: 'ORD-1',
        amount: 10,
        currency: 'US',
        detail: 'currency_invalid',
      },
      {
        orderId: 'ORD-1',
        amount: 10,
        currency: 'USDT',
        detail: 'currency_invalid',
      },
    ];
    for (const entry of invalid) {
      const result = openRefundRequest({
        actor: workspaceA,
        orderId: entry.orderId,
        amount: entry.amount,
        currency: entry.currency,
      });
      expect(result).toEqual({
        ok: false,
        code: 'refund_request_invalid',
        detail: entry.detail,
      });
    }
    expect(listRefundRequests()).toEqual([]);
  });

  test('scopes idempotency and reads per workspace', () => {
    const a = openRefundRequest({
      actor: workspaceA,
      orderId: 'ORD-100',
      amount: 10,
      currency: 'USD',
    });
    const b = openRefundRequest({
      actor: workspaceB,
      orderId: 'ORD-100',
      amount: 20,
      currency: 'EUR',
    });
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(listRefundRequests({ scopes: [scopeA] })).toHaveLength(1);
    expect(listRefundRequests({ scopes: [scopeB] })[0]?.amount).toBe(20);
    expect(listRefundRequests({ scopes: [] })).toEqual([]);
  });

  test('records the workspace org and reads only under that org', () => {
    const result = openRefundRequest({
      actor: workspaceA,
      orderId: 'ORD-200',
      amount: 10,
      currency: 'USD',
    });
    expect(result.ok && result.request.org_id).toBe('personal:user-a');
    // Same folder under another organization (for example after the
    // Workspace moved orgs) does not expose rows written for the old one.
    expect(
      listRefundRequests({
        scopes: [{ groupFolder: 'workspace-a', orgId: 'org-team-b' }],
      }),
    ).toEqual([]);
    expect(listRefundRequests({ scopes: [scopeA, scopeB] })).toHaveLength(1);
  });

  test('refuses to write when the workspace org cannot be resolved', () => {
    expect(
      openRefundRequest({
        actor: { ...workspaceA, orgId: null },
        orderId: 'ORD-201',
        amount: 10,
        currency: 'USD',
      }),
    ).toEqual({
      ok: false,
      code: 'workspace_org_unresolved',
      detail: 'workspace_org_unresolved',
    });
    expect(
      recordHandoff({
        actor: { ...workspaceA, orgId: null },
        orderId: 'ORD-201',
        reason: 'needs a human',
      }),
    ).toEqual({
      ok: false,
      code: 'workspace_org_unresolved',
      detail: 'workspace_org_unresolved',
    });
    expect(listRefundRequests()).toEqual([]);
    expect(listHandoffs()).toEqual([]);
  });
});

describe('human handoffs', () => {
  test('queues once per order and returns the existing record on retry', () => {
    const first = recordHandoff({
      actor: workspaceA,
      orderId: 'ORD-103',
      reason: '  policy window expired  ',
      now: '2026-11-17T00:00:00.000Z',
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.created).toBe(true);
    expect(first.handoff).toMatchObject({
      group_folder: 'workspace-a',
      order_id: 'ORD-103',
      reason: 'policy window expired',
      status: 'queued',
      created_by: 'user-a',
    });

    const second = recordHandoff({
      actor: workspaceA,
      orderId: 'ORD-103',
      reason: 'customer insists',
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.created).toBe(false);
    expect(second.handoff.handoff_id).toBe(first.handoff.handoff_id);
    expect(listHandoffs()).toHaveLength(1);
  });

  test('validates order id and reason', () => {
    expect(
      recordHandoff({ actor: workspaceA, orderId: '', reason: 'x' }),
    ).toEqual({
      ok: false,
      code: 'handoff_invalid',
      detail: 'order_id_invalid',
    });
    expect(
      recordHandoff({ actor: workspaceA, orderId: 'ORD-1', reason: '   ' }),
    ).toEqual({ ok: false, code: 'handoff_invalid', detail: 'reason_invalid' });
    expect(
      recordHandoff({
        actor: workspaceA,
        orderId: 'ORD-1',
        reason: 'x'.repeat(2_001),
      }),
    ).toEqual({ ok: false, code: 'handoff_invalid', detail: 'reason_invalid' });
    expect(listHandoffs()).toEqual([]);
  });

  test('keeps workspaces isolated and honours the list limit', () => {
    recordHandoff({
      actor: workspaceA,
      orderId: 'ORD-1',
      reason: 'a',
      now: '2026-11-17T00:00:00.000Z',
    });
    recordHandoff({
      actor: workspaceB,
      orderId: 'ORD-2',
      reason: 'b',
      now: '2026-11-17T00:00:01.000Z',
    });
    expect(
      listHandoffs({ scopes: [scopeB] }).map((row) => row.order_id),
    ).toEqual(['ORD-2']);
    expect(listHandoffs({ limit: 1 }).map((row) => row.order_id)).toEqual([
      'ORD-2',
    ]);
    expect(listHandoffs({ status: 'queued' })).toHaveLength(2);
    expect(listHandoffs({ status: 'resolved' })).toEqual([]);
  });
});

describe('IPC adapter', () => {
  test('never trusts a workspace supplied in the request body', () => {
    const payload = handleCreateRefundRequestIpc(workspaceA, {
      group_folder: 'workspace-b',
      order_id: 'ORD-100',
      amount: 10,
      currency: 'USD',
    });
    expect(payload.success).toBe(true);
    expect(listRefundRequests({ scopes: [scopeB] })).toEqual([]);
    expect(listRefundRequests({ scopes: [scopeA] })[0]?.group_folder).toBe(
      'workspace-a',
    );
  });

  test('returns a runner-safe projection without workspace identity', () => {
    const payload = handleCreateRefundRequestIpc(workspaceA, {
      order_id: 'ORD-100',
      amount: 10,
      currency: 'USD',
    });
    const request = payload.refund_request as Record<string, unknown>;
    expect(request).toMatchObject({
      order_id: 'ORD-100',
      amount: 10,
      currency: 'USD',
      status: 'pending',
      review_required: true,
    });
    expect(request.group_folder).toBeUndefined();
    expect(request.created_by).toBeUndefined();

    const handoffPayload = handleEscalateToHumanIpc(workspaceA, {
      order_id: 'ORD-103',
      reason: 'policy window expired',
    });
    expect(handoffPayload.success).toBe(true);
    expect(handoffPayload.created).toBe(true);
    expect(handoffPayload.handoff).toMatchObject({
      order_id: 'ORD-103',
      status: 'queued',
      reason: 'policy window expired',
    });
    expect(
      (handoffPayload.handoff as Record<string, unknown>).group_folder,
    ).toBeUndefined();
  });

  test('maps duplicate and invalid requests to stable error codes', () => {
    handleCreateRefundRequestIpc(workspaceA, {
      order_id: 'ORD-100',
      amount: 10,
      currency: 'USD',
    });
    const duplicate = handleCreateRefundRequestIpc(workspaceA, {
      order_id: 'ORD-100',
      amount: 10,
      currency: 'USD',
    });
    expect(duplicate).toMatchObject({
      success: false,
      code: 'duplicate_refund_request',
    });
    expect(duplicate.existing_request).toMatchObject({ order_id: 'ORD-100' });

    const invalid = handleCreateRefundRequestIpc(workspaceA, {
      order_id: 'ORD-100',
      amount: 'ten',
      currency: 'USD',
    });
    expect(invalid).toEqual({
      success: false,
      code: 'refund_request_invalid',
      error: 'Refund request rejected: amount_invalid.',
    });

    const invalidHandoff = handleEscalateToHumanIpc(workspaceA, {
      order_id: 'ORD-100',
      reason: '',
    });
    expect(invalidHandoff).toEqual({
      success: false,
      code: 'handoff_invalid',
      error: 'Human handoff rejected: reason_invalid.',
    });
  });
});
