// Customer-service queue routes: refund requests and human handoffs recorded
// by an Agent at runtime. Read-only for now; review/resolution workflows are
// intentionally out of scope until a policy owner defines them.

import { Hono } from 'hono';
import type { Variables } from '../web-context.js';
import { authMiddleware } from '../middleware/auth.js';
import { getAllRegisteredGroups, readResourceOrgId } from '../db.js';
import type { AuthUser } from '../types.js';
import { canAccessGroup } from '../web-context.js';
import {
  type CustomerSupportScope,
  isHandoffStatus,
  isRefundRequestStatus,
  listHandoffs,
  listRefundRequests,
  MAX_SUPPORT_LIST_LIMIT,
} from '../customer-support.js';

const supportRoutes = new Hono<{ Variables: Variables }>();

/** (Workspace, organization) pairs the signed-in user may read. A Workspace
 * registration (Web, IM, Home) is readable when the org ACL grants
 * `workspace.use` on it; rows are then matched on both folder and the
 * registration's org_id, so a user never reads rows written under an
 * organization they are not an active member of. */
function accessibleScopes(authUser: AuthUser): CustomerSupportScope[] {
  const user = { id: authUser.id, role: authUser.role };
  const scopes = new Map<string, CustomerSupportScope>();
  for (const [jid, group] of Object.entries(getAllRegisteredGroups())) {
    if (!canAccessGroup(user, { ...group, jid })) continue;
    const orgId = readResourceOrgId('group', jid);
    if (!orgId) continue;
    scopes.set(`${group.folder}\0${orgId}`, {
      groupFolder: group.folder,
      orgId,
    });
  }
  return [...scopes.values()];
}

function scopesForRequest(
  authUser: AuthUser,
  folder: string | undefined,
): CustomerSupportScope[] | null {
  const scopes = accessibleScopes(authUser);
  if (folder === undefined) return scopes;
  const selected = scopes.filter((scope) => scope.groupFolder === folder);
  return selected.length > 0 ? selected : null;
}

function requestLimit(
  value: string | undefined,
): { ok: true; limit?: number } | { ok: false } {
  if (value === undefined) return { ok: true };
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return { ok: false };
  return { ok: true, limit: Math.min(parsed, MAX_SUPPORT_LIST_LIMIT) };
}

// --- Refund requests ---

supportRoutes.get('/refund-requests', authMiddleware, (c) => {
  const authUser = c.get('user') as AuthUser;
  const scopes = scopesForRequest(authUser, c.req.query('folder'));
  if (!scopes) {
    return c.json({ error: 'Workspace not found' }, 404);
  }
  const status = c.req.query('status');
  if (status !== undefined && !isRefundRequestStatus(status)) {
    return c.json({ error: 'Invalid status filter' }, 400);
  }
  const limit = requestLimit(c.req.query('limit'));
  if (!limit.ok) {
    return c.json({ error: 'Invalid limit' }, 400);
  }
  const refundRequests = listRefundRequests({
    scopes,
    status: status || undefined,
    limit: limit.limit,
  });
  return c.json({
    refund_requests: refundRequests,
    count: refundRequests.length,
  });
});

// --- Human handoffs ---

supportRoutes.get('/handoffs', authMiddleware, (c) => {
  const authUser = c.get('user') as AuthUser;
  const scopes = scopesForRequest(authUser, c.req.query('folder'));
  if (!scopes) {
    return c.json({ error: 'Workspace not found' }, 404);
  }
  const status = c.req.query('status');
  if (status !== undefined && !isHandoffStatus(status)) {
    return c.json({ error: 'Invalid status filter' }, 400);
  }
  const limit = requestLimit(c.req.query('limit'));
  if (!limit.ok) {
    return c.json({ error: 'Invalid limit' }, 400);
  }
  const handoffs = listHandoffs({
    scopes,
    status: status || undefined,
    limit: limit.limit,
  });
  return c.json({ handoffs, count: handoffs.length });
});

export default supportRoutes;
