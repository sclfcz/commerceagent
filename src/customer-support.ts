import crypto from 'node:crypto';

/**
 * Durable customer-service side effects requested by an Agent at runtime:
 * refund requests that wait for human review, and handoffs that ask a human to
 * take over a conversation.
 *
 * Both are recorded per Workspace (`registered_groups.folder`) together with
 * the Workspace's organization (`org_id`). The IPC adapter never accepts a
 * Workspace or organization from the request body: `src/index.ts` passes the
 * identity it derived from the IPC directory, so a runner can only write into
 * its own Workspace. Reads for the Web API filter by the (Workspace,
 * organization) pairs the signed-in user can access through the org ACL.
 *
 * This module owns persistence, validation and the IPC result shape only. It
 * never talks to a provider, moves money, or decides policy.
 */

interface SqliteRunResult {
  changes: number;
  lastInsertRowid?: number | bigint;
}

interface SqliteStatement {
  run(...params: unknown[]): SqliteRunResult;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
}

let database: SqliteDatabase | null = null;

export const REFUND_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'cancelled',
] as const;
export type RefundRequestStatus = (typeof REFUND_REQUEST_STATUSES)[number];

export const HANDOFF_STATUSES = [
  'queued',
  'claimed',
  'resolved',
  'cancelled',
] as const;
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

export interface RefundRequestRecord {
  request_id: string;
  group_folder: string;
  org_id: string | null;
  agent_id: string | null;
  session_id: string | null;
  chat_jid: string | null;
  created_by: string | null;
  order_id: string;
  amount: number;
  currency: string;
  status: RefundRequestStatus;
  created_at: string;
  updated_at: string;
}

export interface HandoffRecord {
  handoff_id: string;
  group_folder: string;
  org_id: string | null;
  agent_id: string | null;
  session_id: string | null;
  chat_jid: string | null;
  created_by: string | null;
  order_id: string;
  reason: string;
  status: HandoffStatus;
  created_at: string;
  updated_at: string;
}

/** Fields every Agent-authored side effect carries for audit. */
export interface CustomerSupportActor {
  groupFolder: string;
  /** Organization of the Workspace, resolved by the host. Required to write. */
  orgId: string | null;
  agentId?: string | null;
  sessionId?: string | null;
  createdBy?: string | null;
  /** Verified source conversation, already resolved by the host. */
  chatJid?: string | null;
}

export type OpenRefundRequestResult =
  | { ok: true; request: RefundRequestRecord }
  | {
      ok: false;
      code: 'refund_request_invalid' | 'workspace_org_unresolved';
      detail: string;
    }
  | {
      ok: false;
      code: 'duplicate_refund_request';
      existing: RefundRequestRecord;
    };

export type RecordHandoffResult =
  | { ok: true; handoff: HandoffRecord; created: boolean }
  | {
      ok: false;
      code: 'handoff_invalid' | 'workspace_org_unresolved';
      detail: string;
    };

/** One readable Workspace: rows must match both its folder and its org. */
export interface CustomerSupportScope {
  groupFolder: string;
  orgId: string;
}

export interface CustomerSupportListOptions {
  /** Workspaces the caller may read. Omitted means every Workspace. */
  scopes?: CustomerSupportScope[];
  status?: string;
  limit?: number;
}

export const MAX_REFUND_AMOUNT = 1_000_000_000_000;
export const MAX_ORDER_ID_LENGTH = 128;
export const MAX_HANDOFF_REASON_LENGTH = 2_000;
export const MAX_SUPPORT_LIST_LIMIT = 200;
const DEFAULT_SUPPORT_LIST_LIMIT = 50;

export function createCustomerSupportSchema(connection: SqliteDatabase): void {
  connection.exec(`
    CREATE TABLE IF NOT EXISTS refund_requests (
      request_id TEXT PRIMARY KEY,
      group_folder TEXT NOT NULL,
      org_id TEXT REFERENCES organizations(id),
      agent_id TEXT,
      session_id TEXT,
      chat_jid TEXT,
      created_by TEXT,
      order_id TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    -- Idempotency boundary: one open (pending) request per order per
    -- Workspace. A later re-application after human resolution stays possible.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_refund_requests_open_order
      ON refund_requests(group_folder, order_id)
      WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS idx_refund_requests_workspace_created
      ON refund_requests(group_folder, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_refund_requests_org_id
      ON refund_requests(org_id);

    CREATE TABLE IF NOT EXISTS human_handoffs (
      handoff_id TEXT PRIMARY KEY,
      group_folder TEXT NOT NULL,
      org_id TEXT REFERENCES organizations(id),
      agent_id TEXT,
      session_id TEXT,
      chat_jid TEXT,
      created_by TEXT,
      order_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    -- A queued handoff is idempotent per order: repeat escalations return the
    -- same record instead of flooding the operator queue.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_human_handoffs_open_order
      ON human_handoffs(group_folder, order_id)
      WHERE status = 'queued';
    CREATE INDEX IF NOT EXISTS idx_human_handoffs_workspace_created
      ON human_handoffs(group_folder, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_human_handoffs_org_id
      ON human_handoffs(org_id);
  `);
}

export function bindCustomerSupportDatabase(
  connection: SqliteDatabase | null,
): void {
  database = connection;
}

function requireDatabase(): SqliteDatabase {
  if (!database) throw new Error('Customer support store is not bound');
  return database;
}

function isUniqueConstraintError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' && code.startsWith('SQLITE_CONSTRAINT');
}

function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
}

export function normalizeOrderId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ORDER_ID_LENGTH) return null;
  return trimmed;
}

export function normalizeAmount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value <= 0 || value > MAX_REFUND_AMOUNT) return null;
  return value;
}

export function normalizeCurrency(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(trimmed) ? trimmed : null;
}

export function normalizeHandoffReason(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_HANDOFF_REASON_LENGTH) return null;
  return trimmed;
}

function toRefundRequest(row: unknown): RefundRequestRecord {
  return row as RefundRequestRecord;
}

function toHandoff(row: unknown): HandoffRecord {
  return row as HandoffRecord;
}

function findOpenRefundRequest(
  connection: SqliteDatabase,
  groupFolder: string,
  orderId: string,
): RefundRequestRecord | undefined {
  const row = connection
    .prepare(
      `SELECT * FROM refund_requests
       WHERE group_folder = ? AND order_id = ? AND status = 'pending'
       LIMIT 1`,
    )
    .get(groupFolder, orderId);
  return row ? toRefundRequest(row) : undefined;
}

function findQueuedHandoff(
  connection: SqliteDatabase,
  groupFolder: string,
  orderId: string,
): HandoffRecord | undefined {
  const row = connection
    .prepare(
      `SELECT * FROM human_handoffs
       WHERE group_folder = ? AND order_id = ? AND status = 'queued'
       LIMIT 1`,
    )
    .get(groupFolder, orderId);
  return row ? toHandoff(row) : undefined;
}

/** Create a pending refund request. A second pending request for the same
 * order in the same Workspace is rejected rather than duplicated. */
export function openRefundRequest(input: {
  actor: CustomerSupportActor;
  orderId: unknown;
  amount: unknown;
  currency: unknown;
  now?: string;
}): OpenRefundRequestResult {
  const orderId = normalizeOrderId(input.orderId);
  const amount = normalizeAmount(input.amount);
  const currency = normalizeCurrency(input.currency);
  if (!orderId || amount === null || !currency) {
    return {
      ok: false,
      code: 'refund_request_invalid',
      detail: !orderId
        ? 'order_id_invalid'
        : amount === null
          ? 'amount_invalid'
          : 'currency_invalid',
    };
  }
  if (!input.actor.orgId) {
    return {
      ok: false,
      code: 'workspace_org_unresolved',
      detail: 'workspace_org_unresolved',
    };
  }

  const connection = requireDatabase();
  const existing = findOpenRefundRequest(
    connection,
    input.actor.groupFolder,
    orderId,
  );
  if (existing) {
    return { ok: false, code: 'duplicate_refund_request', existing };
  }

  const now = input.now ?? new Date().toISOString();
  const request: RefundRequestRecord = {
    request_id: newId('REFUND'),
    group_folder: input.actor.groupFolder,
    org_id: input.actor.orgId,
    agent_id: input.actor.agentId ?? null,
    session_id: input.actor.sessionId ?? null,
    chat_jid: input.actor.chatJid ?? null,
    created_by: input.actor.createdBy ?? null,
    order_id: orderId,
    amount,
    currency,
    status: 'pending',
    created_at: now,
    updated_at: now,
  };
  try {
    connection
      .prepare(
        `INSERT INTO refund_requests (
           request_id, group_folder, org_id, agent_id, session_id, chat_jid,
           created_by, order_id, amount, currency, status, created_at,
           updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        request.request_id,
        request.group_folder,
        request.org_id,
        request.agent_id,
        request.session_id,
        request.chat_jid,
        request.created_by,
        request.order_id,
        request.amount,
        request.currency,
        request.status,
        request.created_at,
        request.updated_at,
      );
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const raced = findOpenRefundRequest(
        connection,
        input.actor.groupFolder,
        orderId,
      );
      if (raced) {
        return { ok: false, code: 'duplicate_refund_request', existing: raced };
      }
    }
    throw error;
  }
  return { ok: true, request };
}

/** Queue a human handoff. Repeating the same order returns the existing queued
 * handoff so the operator queue stays deduplicated. */
export function recordHandoff(input: {
  actor: CustomerSupportActor;
  orderId: unknown;
  reason: unknown;
  now?: string;
}): RecordHandoffResult {
  const orderId = normalizeOrderId(input.orderId);
  const reason = normalizeHandoffReason(input.reason);
  if (!orderId || !reason) {
    return {
      ok: false,
      code: 'handoff_invalid',
      detail: !orderId ? 'order_id_invalid' : 'reason_invalid',
    };
  }
  if (!input.actor.orgId) {
    return {
      ok: false,
      code: 'workspace_org_unresolved',
      detail: 'workspace_org_unresolved',
    };
  }

  const connection = requireDatabase();
  const existing = findQueuedHandoff(
    connection,
    input.actor.groupFolder,
    orderId,
  );
  if (existing) return { ok: true, handoff: existing, created: false };

  const now = input.now ?? new Date().toISOString();
  const handoff: HandoffRecord = {
    handoff_id: newId('HANDOFF'),
    group_folder: input.actor.groupFolder,
    org_id: input.actor.orgId,
    agent_id: input.actor.agentId ?? null,
    session_id: input.actor.sessionId ?? null,
    chat_jid: input.actor.chatJid ?? null,
    created_by: input.actor.createdBy ?? null,
    order_id: orderId,
    reason,
    status: 'queued',
    created_at: now,
    updated_at: now,
  };
  try {
    connection
      .prepare(
        `INSERT INTO human_handoffs (
           handoff_id, group_folder, org_id, agent_id, session_id, chat_jid,
           created_by, order_id, reason, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        handoff.handoff_id,
        handoff.group_folder,
        handoff.org_id,
        handoff.agent_id,
        handoff.session_id,
        handoff.chat_jid,
        handoff.created_by,
        handoff.order_id,
        handoff.reason,
        handoff.status,
        handoff.created_at,
        handoff.updated_at,
      );
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const raced = findQueuedHandoff(
        connection,
        input.actor.groupFolder,
        orderId,
      );
      if (raced) return { ok: true, handoff: raced, created: false };
    }
    throw error;
  }
  return { ok: true, handoff, created: true };
}

function listScope(options: CustomerSupportListOptions): {
  where: string;
  params: unknown[];
  limit: number;
} {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (options.scopes) {
    if (options.scopes.length === 0) {
      return { where: 'WHERE 0', params: [], limit: 0 };
    }
    // A row is readable only under the organization it was written for, so a
    // Workspace that later moves organizations does not expose older rows.
    clauses.push(
      `(${options.scopes.map(() => '(group_folder = ? AND org_id = ?)').join(' OR ')})`,
    );
    for (const scope of options.scopes) {
      params.push(scope.groupFolder, scope.orgId);
    }
  }
  if (options.status) {
    clauses.push('status = ?');
    params.push(options.status);
  }
  const requested = Math.trunc(options.limit ?? DEFAULT_SUPPORT_LIST_LIMIT);
  const limit = Math.min(
    Math.max(Number.isFinite(requested) ? requested : 0, 1),
    MAX_SUPPORT_LIST_LIMIT,
  );
  return {
    where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    limit,
  };
}

export function listRefundRequests(
  options: CustomerSupportListOptions = {},
): RefundRequestRecord[] {
  const { where, params, limit } = listScope(options);
  if (limit === 0) return [];
  const rows = requireDatabase()
    .prepare(
      `SELECT * FROM refund_requests
       ${where}
       ORDER BY created_at DESC, request_id DESC
       LIMIT ?`,
    )
    .all(...params, limit);
  return rows.map(toRefundRequest);
}

export function listHandoffs(
  options: CustomerSupportListOptions = {},
): HandoffRecord[] {
  const { where, params, limit } = listScope(options);
  if (limit === 0) return [];
  const rows = requireDatabase()
    .prepare(
      `SELECT * FROM human_handoffs
       ${where}
       ORDER BY created_at DESC, handoff_id DESC
       LIMIT ?`,
    )
    .all(...params, limit);
  return rows.map(toHandoff);
}

export function isRefundRequestStatus(value: string): boolean {
  return (REFUND_REQUEST_STATUSES as readonly string[]).includes(value);
}

export function isHandoffStatus(value: string): boolean {
  return (HANDOFF_STATUSES as readonly string[]).includes(value);
}

/** Agent-facing projection: no Workspace/owner identity crosses into the
 * runner, and the pending state is explicit so the model cannot report a
 * completed payout. */
export function refundRequestPayload(
  request: RefundRequestRecord,
): Record<string, unknown> {
  return {
    request_id: request.request_id,
    order_id: request.order_id,
    amount: request.amount,
    currency: request.currency,
    status: request.status,
    review_required: request.status === 'pending',
    created_at: request.created_at,
  };
}

export function handoffPayload(
  handoff: HandoffRecord,
): Record<string, unknown> {
  return {
    handoff_id: handoff.handoff_id,
    order_id: handoff.order_id,
    reason: handoff.reason,
    status: handoff.status,
    created_at: handoff.created_at,
  };
}

/** IPC result for `create_refund_request`. Written back verbatim by
 * `writeTaskResult`, so it must be plain JSON. */
export function handleCreateRefundRequestIpc(
  actor: CustomerSupportActor,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const result = openRefundRequest({
    actor,
    orderId: data.order_id,
    amount: data.amount,
    currency: data.currency,
  });
  if (result.ok) {
    return {
      success: true,
      refund_request: refundRequestPayload(result.request),
    };
  }
  if (result.code === 'duplicate_refund_request') {
    return {
      success: false,
      code: result.code,
      error: 'A pending refund request already exists for this order.',
      existing_request: refundRequestPayload(result.existing),
    };
  }
  return {
    success: false,
    code: result.code,
    error: `Refund request rejected: ${result.detail}.`,
  };
}

/** IPC result for `escalate_to_human`. */
export function handleEscalateToHumanIpc(
  actor: CustomerSupportActor,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const result = recordHandoff({
    actor,
    orderId: data.order_id,
    reason: data.reason,
  });
  if (result.ok) {
    return {
      success: true,
      created: result.created,
      handoff: handoffPayload(result.handoff),
    };
  }
  return {
    success: false,
    code: result.code,
    error: `Human handoff rejected: ${result.detail}.`,
  };
}
