import { Hono, type Context } from 'hono';
import { z } from 'zod';

import { WorkspaceRuntimeQuiesceError } from '../agent-profile-runtime.js';
import { getOrgStore } from '../db.js';
import { logger } from '../logger.js';
import { authMiddleware } from '../middleware/auth.js';
import { getOrgIdForRequest } from '../org-acl.js';
import {
  normalizeCapabilityGrantList,
  parseOrgCapabilityRef,
} from '../org-capability-refs.js';
import { loadOrgCapabilityCatalogue } from '../org-effective-capabilities.js';
import {
  mutateOrgAroundRuntimeQuiesce,
  type OrgRuntimeFactOverrides,
} from '../org-runtime-mutation.js';
import { disconnectWebSocketsForUser } from '../web-context.js';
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

function runtimeMutationFailure(error: unknown, action: string) {
  if (!(error instanceof WorkspaceRuntimeQuiesceError)) return null;
  return {
    error: error.persisted
      ? `${action}已提交，但运行时清理失败；请重试相同请求`
      : `无法停止受影响的会话；${action}未提交`,
    persisted: error.persisted,
    retryable: true,
  };
}

async function disconnectRemovedMember(userId: string, orgId: string) {
  // The member lost access to this organization; stop pushing organization
  // events to their open sockets immediately. HTTP reads fall back to the
  // organization ACL and return 404 on the next request.
  const closed = disconnectWebSocketsForUser(
    userId,
    'Organization membership changed',
  );
  if (closed > 0) {
    logger.info(
      { orgId, userId, closed },
      'Disconnected organization member WebSockets',
    );
  }
}

orgRoutes.use('*', authMiddleware);

orgRoutes.get('/', (c) => {
  const orgs = getOrgStore().listActiveOrganizations(c.get('user').id);
  return c.json({ orgs: orgs.map(publicOrg) });
});

orgRoutes.get('/current', (c) => {
  const user = c.get('user');
  const store = getOrgStore();
  // `?orgId=` is the organization transport shared with the rest of the API:
  // `getOrgIdForRequest` resolves the requested organization or falls back to
  // the caller's personal one, and rejects organizations the caller cannot
  // use. The management page also needs the caller's own role, the roles it
  // may assign, and (when it may edit Agents) the registered capabilities.
  const orgId = getOrgIdForRequest(
    user,
    c.req.query('orgId') || undefined,
    'workspace.use',
  );
  const org = orgId && store.getOrganization(orgId);
  const role = orgId && store.getActiveMemberRole(orgId, user.id);
  if (!org || !role) return notFound(c);

  const canEditAgents = role.permissions.includes('agent.edit');
  const canManageOrg = role.permissions.includes('org.manage');
  return c.json({
    org: publicOrg(org),
    member: store.getOrgMember(orgId, user.id) ?? null,
    role: publicRole(role),
    permissions: role.permissions,
    available_permissions: [...ORG_PERMISSIONS],
    grantable_role_ids: store
      .listGrantableRoles(orgId, user.id)
      .map((grantable) => grantable.id),
    capability_options:
      canEditAgents || canManageOrg
        ? store.listActiveOrgCapabilities(orgId).map((capability) => ({
            ref: capability.ref,
            kind: capability.kind,
            risk: capability.risk,
          }))
        : [],
  });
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
  return c.json({ members: store.listOrgMembersDetailed(orgId) });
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

  const existingMember = store.getOrgMember(orgId, userId);
  if (!existingMember) return notFound(c);
  const afterStatus = input.data.status ?? existingMember.status;
  const afterRoleId = input.data.role_id ?? existingMember.role_id;
  // Role/status changes move the member run identity; a deactivation removes
  // the actor entirely, which also invalidates that member's sessions.
  const overrides: OrgRuntimeFactOverrides = {
    members: new Map<string, { roleId: string } | null>([
      [userId, afterStatus === 'active' ? { roleId: afterRoleId } : null],
    ]),
  };

  try {
    const result = await mutateOrgAroundRuntimeQuiesce(
      orgId,
      overrides,
      `Organization member ${userId} role/status changed`,
      () => store.updateOrgMemberAsActor(orgId, actorId, userId, input.data),
    );
    const member = result.value;
    if (!member) return notFound(c);
    if (existingMember.status === 'active' && afterStatus !== 'active') {
      await disconnectRemovedMember(userId, orgId);
    }
    return c.json({
      member,
      invalidated_runtime_jids: result.invalidatedRuntimeJids,
    });
  } catch (error) {
    const failure = runtimeMutationFailure(error, '成员变更');
    if (failure) return c.json(failure, 503);
    throw error;
  }
});

orgRoutes.delete('/:orgId/members/:userId', async (c) => {
  const { orgId, userId } = c.req.param();
  const store = getOrgStore();
  if (!store.getManageableMemberRole(orgId, c.get('user').id, userId))
    return notFound(c);

  try {
    const result = await mutateOrgAroundRuntimeQuiesce(
      orgId,
      {
        members: new Map<string, { roleId: string } | null>([[userId, null]]),
      },
      `Organization member ${userId} removed`,
      () => store.removeOrgMemberAsActor(orgId, c.get('user').id, userId),
    );
    if (!result.value) return notFound(c);
    await disconnectRemovedMember(userId, orgId);
    return c.json({
      success: true,
      invalidated_runtime_jids: result.invalidatedRuntimeJids,
    });
  } catch (error) {
    const failure = runtimeMutationFailure(error, '移除成员');
    if (failure) return c.json(failure, 503);
    throw error;
  }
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

  const roles = store.listOrgRoles(orgId);
  const ownerRole = roles.find((role) => role.key === 'owner');
  const adminRole = roles.find((role) => role.key === 'admin');
  if (!ownerRole || !adminRole) return notFound(c);
  // Both members change role: the actor becomes admin, the target becomes owner.
  const overrides: OrgRuntimeFactOverrides = {
    members: new Map<string, { roleId: string } | null>([
      [actorId, { roleId: adminRole.id }],
      [input.data.user_id, { roleId: ownerRole.id }],
    ]),
  };
  try {
    const result = await mutateOrgAroundRuntimeQuiesce(
      orgId,
      overrides,
      'Organization ownership transferred',
      () => store.transferOwnership(orgId, actorId, input.data.user_id),
    );
    return result.value
      ? c.json({
          org: publicOrg(result.value),
          invalidated_runtime_jids: result.invalidatedRuntimeJids,
        })
      : notFound(c);
  } catch (error) {
    const failure = runtimeMutationFailure(error, '转让组织');
    if (failure) return c.json(failure, 503);
    throw error;
  }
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
  const currentRefs = store
    .listActiveOrgCapabilities(orgId)
    .map((capability) => capability.ref);
  if (currentRefs.includes(parsed.ref)) {
    return c.json({ error: 'Capability already registered' }, 409);
  }

  try {
    const result = await mutateOrgAroundRuntimeQuiesce(
      orgId,
      { registeredRefs: [...currentRefs, parsed.ref] },
      `Organization capability ${parsed.ref} registered`,
      () =>
        store.createOrgCapabilityAsActor(orgId, actorId, {
          kind: input.data.kind,
          ref: parsed.ref,
          risk: input.data.risk,
        }),
    );
    const capability = result.value;
    if (!capability) return notFound(c);
    if (capability === 'capability_exists')
      return c.json({ error: 'Capability already registered' }, 409);
    if (capability === 'invalid_ref') return invalidRequest(c);
    return c.json(
      {
        capability: publicCapability(capability),
        invalidated_runtime_jids: result.invalidatedRuntimeJids,
      },
      201,
    );
  } catch (error) {
    const failure = runtimeMutationFailure(error, '登记能力');
    if (failure) return c.json(failure, 503);
    throw error;
  }
});

orgRoutes.patch('/:orgId/capabilities/:capabilityId', async (c) => {
  const { orgId, capabilityId } = c.req.param();
  const actorId = c.get('user').id;
  const input = updateCapabilitySchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);

  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, actorId, 'org.manage'))
    return notFound(c);
  const existing = store.getOrgCapability(capabilityId);
  if (!existing || existing.org_id !== orgId) return notFound(c);

  const activeRefs = store
    .listActiveOrgCapabilities(orgId)
    .map((capability) => capability.ref);
  const refsAfter =
    input.data.status === undefined
      ? activeRefs
      : input.data.status === 'active'
        ? [...new Set([...activeRefs, existing.ref])]
        : activeRefs.filter((ref) => ref !== existing.ref);

  try {
    const result = await mutateOrgAroundRuntimeQuiesce(
      orgId,
      { registeredRefs: refsAfter },
      `Organization capability ${existing.ref} updated`,
      () =>
        store.updateOrgCapabilityAsActor(
          orgId,
          actorId,
          capabilityId,
          input.data,
        ),
    );
    return result.value
      ? c.json({
          capability: publicCapability(result.value),
          invalidated_runtime_jids: result.invalidatedRuntimeJids,
        })
      : notFound(c);
  } catch (error) {
    const failure = runtimeMutationFailure(error, '更新能力');
    if (failure) return c.json(failure, 503);
    throw error;
  }
});

orgRoutes.delete('/:orgId/capabilities/:capabilityId', async (c) => {
  const { orgId, capabilityId } = c.req.param();
  const actorId = c.get('user').id;
  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, actorId, 'org.manage'))
    return notFound(c);
  const existing = store.getOrgCapability(capabilityId);
  if (!existing || existing.org_id !== orgId) return notFound(c);

  const refsAfter = store
    .listActiveOrgCapabilities(orgId)
    .map((capability) => capability.ref)
    .filter((ref) => ref !== existing.ref);

  try {
    const result = await mutateOrgAroundRuntimeQuiesce(
      orgId,
      { registeredRefs: refsAfter },
      `Organization capability ${existing.ref} deleted`,
      () => store.deleteOrgCapabilityAsActor(orgId, actorId, capabilityId),
    );
    if (!result.value) return notFound(c);
    return c.json({
      success: true,
      invalidated_runtime_jids: result.invalidatedRuntimeJids,
    });
  } catch (error) {
    const failure = runtimeMutationFailure(error, '删除能力');
    if (failure) return c.json(failure, 503);
    throw error;
  }
});

orgRoutes.put('/:orgId/roles/:roleId/capability-grants', async (c) => {
  const { orgId, roleId } = c.req.param();
  const actorId = c.get('user').id;
  const input = capabilityGrantsSchema.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!input.success) return invalidRequest(c);

  const store = getOrgStore();
  if (!store.getAuthorizedRole(orgId, actorId, 'org.manage'))
    return notFound(c);
  const existingRole = store.getOrgRole(orgId, roleId);
  if (!existingRole) return notFound(c);

  const grantsAfter = normalizeCapabilityGrantList(input.data.grants);
  try {
    const result = await mutateOrgAroundRuntimeQuiesce(
      orgId,
      {
        roles: new Map([
          [roleId, { version: existingRole.version + 1, grants: grantsAfter }],
        ]),
      },
      `Organization role ${roleId} capability grants changed`,
      () =>
        store.setRoleCapabilityGrantsAsActor(
          orgId,
          actorId,
          roleId,
          input.data.grants,
        ),
    );
    const role = result.value;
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
    return c.json({
      role: publicRole(role),
      invalidated_runtime_jids: result.invalidatedRuntimeJids,
    });
  } catch (error) {
    const failure = runtimeMutationFailure(error, '更新岗位授权');
    if (failure) return c.json(failure, 503);
    throw error;
  }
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
