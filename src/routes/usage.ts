import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';

import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import {
  getOrgStore,
  getUsageAnalytics,
  getUsageDateWindow,
  getUserById,
  getUsageModelsForFilters,
  getUsageRecordsPage,
  getUsageUsers,
  type UsageQueryFilters,
} from '../db.js';
import { isBillingEnabled } from '../billing.js';
import { can } from '../org-acl.js';

type UsageContext = Context<{ Variables: Variables }>;

const usage = new Hono<{ Variables: Variables }>();
usage.use('*', authMiddleware);

function resolveUsageScope(c: UsageContext) {
  const user = c.get('user');
  const requestedOrgId = c.req.query('orgId');
  const requestedUserId = c.req.query('userId') || undefined;
  if (requestedOrgId === undefined && user.role === 'admin') {
    // The existing platform report is independent of tenant permissions.
    return { orgId: undefined, userId: requestedUserId, isPersonal: false };
  }
  const orgId = requestedOrgId ?? getOrgStore().getPersonalOrgId(user.id);
  if (!orgId || !can(user, { type: 'org', id: orgId }, 'usage.view')) {
    throw new HTTPException(404, { res: c.json({ error: 'Not found' }, 404) });
  }
  const isPersonal = requestedOrgId === undefined;
  return { orgId, userId: isPersonal ? user.id : requestedUserId, isPersonal };
}

function parseDays(raw?: string): number {
  return Math.min(Math.max(parseInt(raw || '7', 10) || 7, 1), 365);
}

function isDate(value?: string): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function queryContext(c: UsageContext): {
  window: ReturnType<typeof getUsageDateWindow>;
  filters: UsageQueryFilters;
} {
  const { orgId, userId } = resolveUsageScope(c);
  const days = parseDays(c.req.query('days'));
  const defaultWindow = getUsageDateWindow(days);
  const requestedFrom = c.req.query('from');
  const requestedTo = c.req.query('to');
  if (Boolean(requestedFrom) !== Boolean(requestedTo)) {
    throw new HTTPException(400, {
      message: 'from and to must be provided together',
    });
  }
  if (requestedFrom && !isDate(requestedFrom)) {
    throw new HTTPException(400, {
      message: 'Invalid from date; expected YYYY-MM-DD',
    });
  }
  if (requestedTo && !isDate(requestedTo)) {
    throw new HTTPException(400, {
      message: 'Invalid to date; expected YYYY-MM-DD',
    });
  }
  const from = isDate(requestedFrom) ? requestedFrom : defaultWindow.from;
  const to = isDate(requestedTo) ? requestedTo : defaultWindow.to;
  if (from > to) {
    throw new HTTPException(400, { message: 'from must be on or before to' });
  }
  const explicitDays =
    requestedFrom || requestedTo
      ? Math.floor(
          (new Date(`${to}T00:00:00.000Z`).getTime() -
            new Date(`${from}T00:00:00.000Z`).getTime()) /
            86_400_000,
        ) + 1
      : defaultWindow.days;
  if (explicitDays > 365) {
    throw new HTTPException(400, {
      message: 'Usage date range cannot exceed 365 days',
    });
  }
  const window = { ...defaultWindow, from, to, days: explicitDays };
  return {
    window,
    filters: {
      from,
      to,
      orgId,
      userId,
      model: c.req.query('model') || undefined,
      agentId: c.req.query('agentId') || undefined,
      groupFolder: c.req.query('groupFolder') || undefined,
      source: c.req.query('source') || undefined,
    },
  };
}

usage.get('/stats', (c) => {
  const user = c.get('user');
  const { window, filters } = queryContext(c);
  const data = getUsageAnalytics(filters);
  const summary = {
    ...data.summary,
    // Backwards-compatible aliases. totalMessages now has the precise
    // semantics of logical Agent runs, never per-model database rows.
    totalInputTokens: data.summary.inputTokens,
    totalOutputTokens: data.summary.outputTokens,
    totalCacheReadTokens: data.summary.cacheReadTokens,
    totalCacheCreationTokens: data.summary.cacheCreationTokens,
    totalReasoningTokens: data.summary.reasoningTokens,
    totalCostUSD: data.summary.providerEstimatedCostUSD,
    totalMessages: data.summary.runCount,
    totalActiveDays: data.summary.activeDays,
  };
  const billingEnabled = isBillingEnabled();
  const billingApplicable = (() => {
    if (!billingEnabled) return false;
    if (!filters.userId) return true;
    if (filters.userId === user.id) return user.role !== 'admin';
    // A tenant report cannot look up platform roles for arbitrary user IDs.
    if (filters.orgId !== undefined) return true;
    return getUserById(filters.userId)?.role === 'member';
  })();
  return c.json({
    window,
    generatedAt: new Date().toISOString(),
    billing: {
      enabled: billingEnabled,
      applicable: billingApplicable,
      providerCostSemantics: 'kaboo-utc-30m-rounded-estimate',
      billedCostSemantics: 'actual-charge',
    },
    scope: {
      orgId: filters.orgId ?? null,
      userId: filters.userId || null,
      model: filters.model || null,
      agentId: filters.agentId || null,
      groupFolder: filters.groupFolder || null,
      source: filters.source || null,
    },
    summary,
    breakdown: data.breakdown,
    daily: data.daily,
    attributions: data.attributions,
    days: window.days,
    dataRange: {
      from: window.from,
      to: window.to,
      activeDays: data.summary.activeDays,
    },
  });
});

usage.get('/models', (c) => {
  const { filters } = queryContext(c);
  return c.json({ models: getUsageModelsForFilters(filters) });
});

usage.get('/filters', (c) => {
  const { window, filters } = queryContext(c);
  const data = getUsageAnalytics(filters);
  return c.json({ window, ...data.attributions });
});

usage.get('/records', (c) => {
  const { window, filters } = queryContext(c);
  const page = Math.max(1, parseInt(c.req.query('page') || '1', 10) || 1);
  const pageSize = Math.min(
    Math.max(1, parseInt(c.req.query('pageSize') || '50', 10) || 50),
    500,
  );
  const result = getUsageRecordsPage(filters, page, pageSize);
  return c.json({
    ...result,
    page,
    pageSize,
    totalPages: Math.ceil(result.total / pageSize),
    window,
  });
});

function csvCell(value: unknown): string {
  let text = value == null ? '' : String(value);
  // Spreadsheet applications interpret these prefixes as formulas. Prefixing
  // a quote preserves the visible text and prevents CSV injection.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

usage.get('/export.csv', (c) => {
  const { window, filters } = queryContext(c);
  const count = getUsageRecordsPage(filters, 1, 1).total;
  const exportLimit = 10_000;
  if (count > exportLimit) {
    throw new HTTPException(413, {
      message: `Export contains ${count} rows; narrow filters below ${exportLimit} rows`,
    });
  }
  const result = getUsageRecordsPage(filters, 1, Math.max(1, count));
  const columns = [
    'eventId',
    'createdAt',
    'userId',
    'agentId',
    'groupFolder',
    'source',
    'model',
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheCreationTokens',
    'reasoningTokens',
    'providerEstimatedCostUSD',
    'billedCostUSD',
    'durationMs',
    'numTurns',
    'messageId',
  ];
  const csv = [
    columns.join(','),
    ...result.records.map((row) =>
      columns.map((column) => csvCell(row[column])).join(','),
    ),
  ].join('\r\n');
  c.header('Content-Type', 'text/csv; charset=utf-8');
  c.header(
    'Content-Disposition',
    `attachment; filename="commerceagent-usage-${window.from}-${window.to}.csv"`,
  );
  return c.body(`\uFEFF${csv}`);
});

usage.get('/users', (c) => {
  const { orgId, isPersonal } = resolveUsageScope(c);
  if (isPersonal) {
    const user = c.get('user');
    return c.json({ users: [{ id: user.id, username: user.username }] });
  }
  return c.json({ users: getUsageUsers(orgId) });
});

export { usage };
