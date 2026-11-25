import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { getOrgStore } from '../db.js';
import { authMiddleware } from '../middleware/auth.js';
import {
  isPersonalOrganization,
  ORG_PERMISSIONS,
  type Organization,
  type OrgRole,
} from '../org-store.js';
import type { Variables } from '../web-context.js';

export const orgRoutes = new Hono<{ Variables: Variables }>();

const idSchema = z.string().min(1).max(128);
const nameSchema = z.string().trim().min(1).max(100);
const permissionsSchema = z
  .array(z.enum(ORG_PERMISSIONS))
  .max(ORG_PERMISSIONS.length)
  .transform((permissions) => [...new Set(permissions)]);
const createOrgSchema = z.strictObject({ name: nameSchema });
const issueInviteSchema = z.strictObject({
  role_id: idSchema,
  expires_in_hours: z.number().int().min(1).max(168).default(24),
});
const redeemInviteSchema = z.strictObject({ code: z.string().min(1).max(128) });
const transferOwnershipSchema = z.strictObject({ user_id: idSchema });
const updateMemberSchema = z
  .strictObject({
    role_id: idSchema.optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .refine(
    ({ role_id, status }) => role_id !== undefined || status !== undefined,
  );
const createRoleSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/),
  name: nameSchema,
  permissions: permissionsSchema,
});
const updateRoleSchema = z
  .strictObject({
    name: nameSchema.optional(),
    permissions: permissionsSchema.optional(),
  })
  .refine(
    ({ name, permissions }) => name !== undefined || permissions !== undefined,
  );

function publicOrg(org: Organization) {
  return { ...org, is_personal: isPersonalOrganization(org.id) };
}

function publicRole({
  id,
  org_id,
  key,
  name,
  permissions,
  version,
  is_builtin,
}: OrgRole) {
  return { id, org_id, key, name, permissions, version, is_builtin };
}

function notFound(c: Context) {
  return c.json({ error: 'Not found' }, 404);
}

function invalidRequest(c: Context) {
  return c.json({ error: 'Invalid request' }, 400);
}

orgRoutes.use('*', authMiddleware);

orgRoutes.get('/', (c) => {
  const orgs = getOrgStore().listActiveOrganizations(c.get('user').id);
  return c.json({ orgs: orgs.map(publicOrg) });
});

orgRoutes.get('/current', (c) => {
  const userId = c.get('user').id;
  const store = getOrgStore();
  const orgId = store.getPersonalOrgId(userId);
  const org =
    orgId &&
    store.getActiveMemberRole(orgId, userId) &&
    store.getOrganization(orgId);
  return org ? c.json({ org: publicOrg(org) }) : notFound(c);
});

orgRoutes.get('/:orgId', (c) => {
  const orgId = c.req.param('orgId');
  const store = getOrgStore();
  const org =
    store.getActiveMemberRole(orgId, c.get('user').id) &&
    store.getOrganization(orgId);
  return org ? c.json({ org: publicOrg(org) }) : notFound(c);
});

orgRoutes.post('/', async (c) => {
  const input = createOrgSchema.safeParse(await c.req.json().catch(() => null));
  if (!input.success) return invalidRequest(c);
  const org = getOrgStore().createTeamOrganization(
    input.data.name,
    c.get('user').id,
  );
  return org ? c.json({ org: publicOrg(org) }, 201) : notFound(c);
});

orgRoutes.get('/:orgId/members', (c) => {
  const orgId = c.req.param('orgId');
  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, c.get('user').id, 'org.members.manage'))
    return notFound(c);
  return c.json({ members: store.listOrgMembers(orgId) });
});

orgRoutes.post('/invites/redeem', async (c) => {
  const input = redeemInviteSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const member = getOrgStore().redeemOrgInvite(
    input.data.code,
    c.get('user').id,
  );
  if (!member) return notFound(c);
  if (member === 'already_member')
    return c.json({ error: 'Already a member' }, 409);
  return c.json({ member });
});

orgRoutes.post('/:orgId/invites', async (c) => {
  const orgId = c.req.param('orgId');
  const actorId = c.get('user').id;
  const store = getOrgStore();
  if (
    isPersonalOrganization(orgId) ||
    !store.getAuthorizedRole(orgId, actorId, 'org.members.manage')
  )
    return notFound(c);

  const input = issueInviteSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const invite = store.issueOrgInvite(
    orgId,
    actorId,
    input.data.role_id,
    input.data.expires_in_hours,
  );
  if (!invite) return notFound(c);
  c.header('Cache-Control', 'no-store');
  return c.json(invite, 201);
});

orgRoutes.patch('/:orgId/members/:userId', async (c) => {
  const { orgId, userId } = c.req.param();
  const actorId = c.get('user').id;
  const store = getOrgStore();
  if (!store.getManageableMemberRole(orgId, actorId, userId))
    return notFound(c);

  const input = updateMemberSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const member = store.updateOrgMemberAsActor(
    orgId,
    actorId,
    userId,
    input.data,
  );
  return member ? c.json({ member }) : notFound(c);
});

orgRoutes.delete('/:orgId/members/:userId', (c) => {
  const { orgId, userId } = c.req.param();
  if (!getOrgStore().removeOrgMemberAsActor(orgId, c.get('user').id, userId))
    return notFound(c);
  return c.json({ success: true });
});

orgRoutes.post('/:orgId/transfer-ownership', async (c) => {
  const orgId = c.req.param('orgId');
  const actorId = c.get('user').id;
  const store = getOrgStore();
  if (!store.canTransferOwnership(orgId, actorId)) return notFound(c);

  const input = transferOwnershipSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const org = store.transferOwnership(orgId, actorId, input.data.user_id);
  return org ? c.json({ org: publicOrg(org) }) : notFound(c);
});

orgRoutes.get('/:orgId/roles', (c) => {
  const orgId = c.req.param('orgId');
  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, c.get('user').id, 'org.members.manage'))
    return notFound(c);
  return c.json({ roles: store.listOrgRoles(orgId).map(publicRole) });
});

orgRoutes.get('/:orgId/roles/:roleId', (c) => {
  const { orgId, roleId } = c.req.param();
  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, c.get('user').id, 'org.members.manage'))
    return notFound(c);
  const role = store.getOrgRole(orgId, roleId);
  return role ? c.json({ role: publicRole(role) }) : notFound(c);
});

orgRoutes.post('/:orgId/roles', async (c) => {
  const orgId = c.req.param('orgId');
  const actorId = c.get('user').id;
  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, actorId, 'org.manage'))
    return notFound(c);

  const input = createRoleSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const role = store.createOrgRoleAsActor(orgId, actorId, input.data);
  if (!role) return notFound(c);
  if (role === 'role_key_exists')
    return c.json({ error: 'Role key already exists' }, 409);
  return c.json({ role: publicRole(role) }, 201);
});

orgRoutes.patch('/:orgId/roles/:roleId', async (c) => {
  const { orgId, roleId } = c.req.param();
  const actorId = c.get('user').id;
  const store = getOrgStore();
  if (!store.getManageableRole(orgId, actorId, roleId)) return notFound(c);

  const input = updateRoleSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const role = store.updateOrgRoleAsActor(orgId, actorId, roleId, input.data);
  if (!role) return notFound(c);
  if (role === 'builtin_role')
    return c.json({ error: 'Built-in roles cannot be changed' }, 409);
  return c.json({ role: publicRole(role) });
});

orgRoutes.delete('/:orgId/roles/:roleId', (c) => {
  const { orgId, roleId } = c.req.param();
  const result = getOrgStore().deleteOrgRoleAsActor(
    orgId,
    c.get('user').id,
    roleId,
  );
  if (!result) return notFound(c);
  if (result === 'builtin_role')
    return c.json({ error: 'Built-in roles cannot be deleted' }, 409);
  if (result === 'role_in_use') return c.json({ error: 'Role is in use' }, 409);
  return c.json({ success: true });
});
