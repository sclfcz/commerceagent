import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { getOrgStore } from '../db.js';
import { authMiddleware } from '../middleware/auth.js';
import { parseOrgCapabilityRef } from '../org-capability-refs.js';
import { loadOrgCapabilityCatalogue } from '../org-effective-capabilities.js';
import {
  isPersonalOrganization,
  ORG_PERMISSIONS,
  type Organization,
  type OrgCapability,
  type OrgMemberImIdentity,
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
const capabilityKindSchema = z.enum(['mcp_server', 'mcp_tool', 'skill']);
const createCapabilitySchema = z.strictObject({
  kind: capabilityKindSchema,
  ref: z.string().trim().min(1).max(256),
  risk: z.enum(['read', 'write', 'money']),
});
const updateCapabilitySchema = z
  .strictObject({
    risk: z.enum(['read', 'write', 'money']).optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .refine(({ risk, status }) => risk !== undefined || status !== undefined);
const capabilityGrantsSchema = z.strictObject({
  grants: z.array(z.string().trim().min(1).max(256)).max(200),
});
const imIdentitySchema = z.strictObject({
  channel_account_id: z.string().min(1).max(128),
  native_sender_id: z.string().trim().min(1).max(256),
});

function publicOrg(org: Organization) {
  return { ...org, is_personal: isPersonalOrganization(org.id) };
}

function publicRole({
  id,
  org_id,
  key,
  name,
  permissions,
  capability_grants,
  version,
  is_builtin,
}: OrgRole) {
  return {
    id,
    org_id,
    key,
    name,
    permissions,
    capability_grants,
    version,
    is_builtin,
  };
}

function publicCapability(capability: OrgCapability) {
  return capability;
}

function publicImIdentity(identity: OrgMemberImIdentity) {
  return identity;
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

function catalogueHasRef(ownerUserId: string, ref: string): boolean {
  const parsed = parseOrgCapabilityRef(ref);
  if (!parsed || parsed.wildcard) return false;
  const catalogue = loadOrgCapabilityCatalogue(ownerUserId);
  if (parsed.kind === 'skill') {
    return catalogue.skills.includes(parsed.id ?? '');
  }
  if (parsed.kind === 'host_skill') {
    return catalogue.hostSkills.includes(parsed.id ?? '');
  }
  return catalogue.mcp.some(
    (entry) => entry.scope === parsed.scope && entry.id === parsed.id,
  );
}

orgRoutes.get('/:orgId/capabilities', (c) => {
  const orgId = c.req.param('orgId');
  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, c.get('user').id, 'org.manage'))
    return notFound(c);
  return c.json({
    capabilities: store.listOrgCapabilities(orgId).map(publicCapability),
  });
});

orgRoutes.post('/:orgId/capabilities', async (c) => {
  const orgId = c.req.param('orgId');
  const actorId = c.get('user').id;
  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, actorId, 'org.manage'))
    return notFound(c);

  const input = createCapabilitySchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const parsed = parseOrgCapabilityRef(input.data.ref);
  if (!parsed || parsed.wildcard) return invalidRequest(c);
  if (parsed.managedKind === 'host_skill' && !isPersonalOrganization(orgId)) {
    return c.json(
      { error: 'Host skills are not available to team organizations' },
      400,
    );
  }
  const org = store.getOrganization(orgId);
  if (!org || !catalogueHasRef(org.owner_user_id, parsed.ref)) {
    return c.json({ error: 'Unknown capability' }, 400);
  }

  const result = store.createOrgCapabilityAsActor(orgId, actorId, {
    kind: input.data.kind,
    ref: parsed.ref,
    risk: input.data.risk,
  });
  if (!result) return notFound(c);
  if (result === 'capability_exists')
    return c.json({ error: 'Capability already registered' }, 409);
  if (result === 'invalid_ref') return invalidRequest(c);
  return c.json({ capability: publicCapability(result) }, 201);
});

orgRoutes.patch('/:orgId/capabilities/:capabilityId', async (c) => {
  const { orgId, capabilityId } = c.req.param();
  const input = updateCapabilitySchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  // TODO(P3): disabling a capability must invalidate warm Runners that already
  // hold the previous capability snapshot.
  const capability = getOrgStore().updateOrgCapabilityAsActor(
    orgId,
    c.get('user').id,
    capabilityId,
    input.data,
  );
  return capability
    ? c.json({ capability: publicCapability(capability) })
    : notFound(c);
});

orgRoutes.delete('/:orgId/capabilities/:capabilityId', (c) => {
  const { orgId, capabilityId } = c.req.param();
  // TODO(P3): deleting a capability must invalidate warm Runners as well.
  if (
    !getOrgStore().deleteOrgCapabilityAsActor(
      orgId,
      c.get('user').id,
      capabilityId,
    )
  )
    return notFound(c);
  return c.json({ success: true });
});

orgRoutes.put('/:orgId/roles/:roleId/capability-grants', async (c) => {
  const { orgId, roleId } = c.req.param();
  const input = capabilityGrantsSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const role = getOrgStore().setRoleCapabilityGrantsAsActor(
    orgId,
    c.get('user').id,
    roleId,
    input.data.grants,
  );
  if (!role) return notFound(c);
  if (role === 'unknown_capability')
    return c.json(
      { error: 'Grants must name active capabilities of this organization' },
      400,
    );
  if (role === 'beyond_grantor')
    return c.json(
      { error: 'Cannot grant a capability you do not hold yourself' },
      403,
    );
  return c.json({ role: publicRole(role) });
});

orgRoutes.get('/:orgId/members/:userId/im-identities', (c) => {
  const { orgId, userId } = c.req.param();
  const actorId = c.get('user').id;
  const store = getOrgStore();
  if (
    actorId !== userId &&
    !store.getAuthorizedRole(orgId, actorId, 'org.members.manage')
  )
    return notFound(c);
  return c.json({
    identities: store
      .listOrgMemberImIdentities(orgId, userId)
      .map(publicImIdentity),
  });
});

orgRoutes.post('/:orgId/members/:userId/im-identities', async (c) => {
  const { orgId, userId } = c.req.param();
  const input = imIdentitySchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);
  const identity = getOrgStore().bindOrgMemberImIdentityAsActor(
    orgId,
    c.get('user').id,
    userId,
    input.data,
  );
  if (!identity) return notFound(c);
  if (identity === 'identity_exists')
    return c.json({ error: 'Identity already bound' }, 409);
  if (identity === 'account_org_mismatch')
    return c.json(
      { error: 'Channel account belongs to another organization' },
      400,
    );
  return c.json({ identity: publicImIdentity(identity) }, 201);
});

orgRoutes.delete(
  '/:orgId/members/:userId/im-identities/:channelAccountId/:nativeSenderId',
  (c) => {
    const { orgId, channelAccountId, nativeSenderId } = c.req.param();
    if (
      !getOrgStore().removeOrgMemberImIdentityAsActor(
        orgId,
        c.get('user').id,
        channelAccountId,
        nativeSenderId,
      )
    )
      return notFound(c);
    return c.json({ success: true });
  },
);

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
