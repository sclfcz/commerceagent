import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { Database } from 'better-sqlite3';

import {
  capabilityGrantCovers,
  normalizeCapabilityGrantList,
  parseOrgCapabilityRef,
} from './org-capability-refs.js';

const PERSONAL_ORG_PREFIX = 'personal:';
export const ORG_INVITE_CODE_PREFIX = 'org-';
const ORG_INVITE_STATE_PREFIX = 'org-invite:';
const ORG_INVITE_CODE_PATTERN = /^org-[A-Za-z0-9_-]{43}$/;

const USE_PERMISSIONS = ['workspace.use', 'agent.use'] as const;
export const ORG_PERMISSIONS = [
  'org.manage',
  'org.members.manage',
  'org.billing.view',
  'org.billing.manage',
  'workspace.create',
  'workspace.edit',
  'workspace.delete',
  'agent.edit',
  'agent.publish',
  'channel.manage',
  'task.manage',
  'memory.manage',
  'usage.view',
  ...USE_PERMISSIONS,
] as const;
export type OrgPermission = (typeof ORG_PERMISSIONS)[number];

const BUILTIN_ROLES = [
  ['owner', '店长', ORG_PERMISSIONS],
  ['admin', '租户管理员', ORG_PERMISSIONS],
  ['operator', '运营', [...USE_PERMISSIONS, 'usage.view']],
  ['support', '客服', USE_PERMISSIONS],
] as const;

export interface Organization {
  id: string;
  name: string;
  owner_user_id: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface OrgRole {
  id: string;
  org_id: string;
  key: string;
  name: string;
  permissions: string[];
  capability_grants: string[];
  version: number;
  is_builtin: boolean;
}

export interface OrgMember {
  org_id: string;
  user_id: string;
  role_id: string;
  status: string;
  created_at: string;
  updated_at: string;
}

/**
 * Member row joined with the account and role the management page displays.
 * The raw `org_members` row only carries ids; resolving names here keeps the
 * roster in one query instead of one lookup per member.
 */
export interface OrgMemberDetail extends OrgMember {
  username: string;
  display_name: string;
  avatar_emoji: string | null;
  avatar_color: string | null;
  avatar_url: string | null;
  user_status: string;
  role_key: string;
  role_name: string;
}

export type OrgCapabilityKind = 'mcp_server' | 'mcp_tool' | 'skill';
export type OrgCapabilityRisk = 'read' | 'write' | 'money';
export type OrgCapabilityStatus = 'active' | 'disabled';

export interface OrgCapability {
  id: string;
  org_id: string;
  kind: OrgCapabilityKind;
  ref: string;
  risk: OrgCapabilityRisk;
  status: OrgCapabilityStatus;
}

export interface OrgMemberImIdentity {
  org_id: string;
  user_id: string;
  channel_account_id: string;
  native_sender_id: string;
}

const CAPABILITY_COLUMNS = 'id, org_id, kind, ref, risk, status';

function kindForCapabilityRef(
  ref: string,
): 'mcp_server' | 'mcp_tool' | 'skill' | null {
  const parsed = parseOrgCapabilityRef(ref);
  if (!parsed || parsed.wildcard) return null;
  // The table's kind check has three values; host skills share `skill`.
  if (parsed.kind === 'host_skill') return 'skill';
  return parsed.kind;
}

type OrgRoleRow = Omit<
  OrgRole,
  'permissions' | 'capability_grants' | 'is_builtin'
> & {
  permissions: string;
  capability_grants: string;
  is_builtin: number;
};

const ORG_COLUMNS = 'id, name, owner_user_id, status, created_at, updated_at';
const ROLE_COLUMNS =
  'id, org_id, key, name, permissions, capability_grants, version, is_builtin';
const MEMBER_COLUMNS =
  'org_id, user_id, role_id, status, created_at, updated_at';

const ACTIVE_MEMBERSHIP = `FROM org_members m
  JOIN users u ON u.id = m.user_id AND u.status = 'active'
  JOIN organizations o ON o.id = m.org_id AND o.status = 'active'
  JOIN org_roles r ON r.org_id = m.org_id AND r.id = m.role_id
  WHERE m.status = 'active' AND m.user_id = ?
    AND (o.id NOT GLOB '${PERSONAL_ORG_PREFIX}*'
      OR (o.id = '${PERSONAL_ORG_PREFIX}' || m.user_id AND o.owner_user_id = m.user_id))
    AND CASE WHEN o.owner_user_id = m.user_id THEN r.key = 'owner' AND r.is_builtin = 1
             ELSE r.key <> 'owner' END`;

const INVITE_HOUR_MS = 60 * 60 * 1000;

type OrgInviteMetadata = { orgId: string; roleId: string; roleVersion: number };

function isStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  );
}

function parseRoleGrants(rawPermissions: string, rawGrants: string) {
  try {
    const permissions: unknown = JSON.parse(rawPermissions);
    const capabilityGrants: unknown = JSON.parse(rawGrants);
    if (isStringList(permissions) && isStringList(capabilityGrants)) {
      return { permissions, capability_grants: capabilityGrants };
    }
  } catch {
    return undefined;
  }
}

function mapRole(row: OrgRoleRow): OrgRole | undefined {
  const grants = parseRoleGrants(row.permissions, row.capability_grants);
  return grants && { ...row, ...grants, is_builtin: row.is_builtin === 1 };
}

export function isPersonalOrganization(id: string): boolean {
  return id.startsWith(PERSONAL_ORG_PREFIX);
}

function qualifyColumns(columns: string, alias: string): string {
  return columns
    .split(', ')
    .map((column) => `${alias}.${column}`)
    .join(', ');
}

function coversRole(grantor: OrgRole, role: OrgRole): boolean {
  return (
    role.permissions.every((permission) =>
      grantor.permissions.includes(permission),
    ) &&
    role.capability_grants.every((grant) =>
      grantor.capability_grants.includes(grant),
    )
  );
}

function inviteStorageKey(code: string): string {
  return (
    ORG_INVITE_CODE_PREFIX + createHash('sha256').update(code).digest('hex')
  );
}

function parseInviteMetadata(value: string): OrgInviteMetadata | undefined {
  try {
    const metadata: Partial<OrgInviteMetadata> | null = JSON.parse(value);
    if (
      metadata &&
      typeof metadata.orgId === 'string' &&
      typeof metadata.roleId === 'string' &&
      typeof metadata.roleVersion === 'number'
    ) {
      return {
        orgId: metadata.orgId,
        roleId: metadata.roleId,
        roleVersion: metadata.roleVersion,
      };
    }
  } catch {
    return undefined;
  }
}

/** Resolve only the user's personal organization, not another org they own. */
export function personalOrgIdSql(userIdExpression: string): string {
  return `(SELECT id FROM organizations
    WHERE id = '${PERSONAL_ORG_PREFIX}' || (${userIdExpression})
      AND id = '${PERSONAL_ORG_PREFIX}' || owner_user_id)`;
}

export function createOrgSchema(database: Database): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      owner_user_id TEXT NOT NULL REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_organizations_owner ON organizations(owner_user_id);

    CREATE TABLE IF NOT EXISTS org_roles (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      permissions TEXT NOT NULL,
      capability_grants TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      is_builtin INTEGER NOT NULL DEFAULT 0,
      UNIQUE (org_id, key),
      UNIQUE (org_id, id)
    );

    CREATE TABLE IF NOT EXISTS org_members (
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      role_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (org_id, user_id),
      FOREIGN KEY (org_id, role_id) REFERENCES org_roles(org_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_org_members_user ON org_members(user_id);
    CREATE INDEX IF NOT EXISTS idx_org_members_role ON org_members(org_id, role_id);

    CREATE TABLE IF NOT EXISTS org_capabilities (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('mcp_server', 'mcp_tool', 'skill')),
      ref TEXT NOT NULL,
      risk TEXT NOT NULL CHECK (risk IN ('read', 'write', 'money')),
      status TEXT NOT NULL DEFAULT 'active',
      UNIQUE (org_id, kind, ref)
    );

    CREATE TABLE IF NOT EXISTS org_member_im_identities (
      org_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      channel_account_id TEXT NOT NULL REFERENCES channel_accounts(id) ON DELETE CASCADE,
      native_sender_id TEXT NOT NULL,
      PRIMARY KEY (channel_account_id, native_sender_id),
      FOREIGN KEY (org_id, user_id) REFERENCES org_members(org_id, user_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_org_member_im_identities_member
      ON org_member_im_identities(org_id, user_id);
  `);
}

function insertBuiltinRoles(database: Database, orgId?: string): void {
  const filter =
    orgId === undefined
      ? `WHERE o.id = '${PERSONAL_ORG_PREFIX}' || o.owner_user_id`
      : 'WHERE o.id = ?';
  const params = orgId === undefined ? [] : [orgId];
  database
    .prepare(
      `WITH templates(key, name, permissions, grants) AS (VALUES (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?))
     INSERT INTO org_roles (id, org_id, key, name, permissions, capability_grants, is_builtin)
     SELECT o.id || ':' || r.key, o.id, r.key, r.name, r.permissions, r.grants, 1
     FROM organizations o CROSS JOIN templates r
     ${filter}
     ON CONFLICT (org_id, key) DO NOTHING`,
    )
    .run(
      ...BUILTIN_ROLES.flatMap(([key, name, permissions]) => [
        key,
        name,
        JSON.stringify(permissions),
        JSON.stringify(
          key === 'owner' || key === 'admin'
            ? ['host_skill:*', 'mcp:*', 'skill:*']
            : [],
        ),
      ]),
      ...params,
    );
}

function insertOwnerMembership(database: Database, orgId?: string): void {
  const filter =
    orgId === undefined
      ? `o.id = '${PERSONAL_ORG_PREFIX}' || o.owner_user_id`
      : 'o.id = ?';
  const params = orgId === undefined ? [] : [orgId];
  database
    .prepare(
      `INSERT INTO org_members (org_id, user_id, role_id, created_at, updated_at)
     SELECT o.id, o.owner_user_id, r.id, o.created_at, o.created_at
     FROM organizations o JOIN org_roles r ON r.org_id = o.id AND r.key = 'owner'
     WHERE ${filter}
     ON CONFLICT (org_id, user_id) DO NOTHING`,
    )
    .run(...params);
}

/** Called inside the upgrade transaction or the user-creation transaction. */
export function seedPersonalOrganizations(
  database: Database,
  userId?: string,
): void {
  const filter = userId === undefined ? 'WHERE TRUE' : 'WHERE u.id = ?';
  const params = userId === undefined ? [] : [userId];
  database
    .prepare(
      `INSERT INTO organizations (id, name, owner_user_id, created_at, updated_at)
     SELECT '${PERSONAL_ORG_PREFIX}' || u.id,
            COALESCE(NULLIF(TRIM(u.display_name), ''), u.username),
            u.id, u.created_at, u.created_at
     FROM users u ${filter}
     ON CONFLICT (id) DO NOTHING`,
    )
    .run(...params);
  const orgId =
    userId === undefined ? undefined : `${PERSONAL_ORG_PREFIX}${userId}`;
  insertBuiltinRoles(database, orgId);
  insertOwnerMembership(database, orgId);
}

export function createOrgStore(database: Database) {
  function getOrganization(id: string): Organization | undefined {
    return database
      .prepare(`SELECT ${ORG_COLUMNS} FROM organizations WHERE id = ?`)
      .get(id) as Organization | undefined;
  }

  function getOrgRole(orgId: string, roleId: string): OrgRole | undefined {
    const row = database
      .prepare(
        `SELECT ${ROLE_COLUMNS} FROM org_roles WHERE org_id = ? AND id = ?`,
      )
      .get(orgId, roleId) as OrgRoleRow | undefined;
    return row && mapRole(row);
  }

  function getOrgMember(orgId: string, userId: string): OrgMember | undefined {
    return database
      .prepare(
        `SELECT ${MEMBER_COLUMNS} FROM org_members WHERE org_id = ? AND user_id = ?`,
      )
      .get(orgId, userId) as OrgMember | undefined;
  }

  function isActiveUser(userId: string): boolean {
    return (
      database
        .prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'")
        .get(userId) !== undefined
    );
  }

  function getActiveMemberRole(
    orgId: string,
    userId: string,
  ): OrgRole | undefined {
    const row = database
      .prepare(
        `SELECT ${qualifyColumns(ROLE_COLUMNS, 'r')} ${ACTIVE_MEMBERSHIP} AND o.id = ?`,
      )
      .get(userId, orgId) as OrgRoleRow | undefined;
    return row && mapRole(row);
  }

  function listActiveOrganizations(userId: string): Organization[] {
    const rows = database
      .prepare(
        `SELECT ${qualifyColumns(ORG_COLUMNS, 'o')}, r.permissions, r.capability_grants
       ${ACTIVE_MEMBERSHIP}
       ORDER BY (o.id = '${PERSONAL_ORG_PREFIX}' || m.user_id) DESC, o.name, o.id`,
      )
      .all(userId) as Array<
      Organization & Pick<OrgRoleRow, 'permissions' | 'capability_grants'>
    >;
    return rows.flatMap(({ permissions, capability_grants, ...org }) =>
      parseRoleGrants(permissions, capability_grants) ? [org] : [],
    );
  }

  function getAuthorizedRole(
    orgId: string,
    userId: string,
    permission: OrgPermission,
  ): OrgRole | undefined {
    const role = getActiveMemberRole(orgId, userId);
    return role?.permissions.includes(permission) ? role : undefined;
  }

  function getInviteGrantor(
    orgId: string,
    actorId: string,
  ): OrgRole | undefined {
    if (isPersonalOrganization(orgId)) return;
    return getAuthorizedRole(orgId, actorId, 'org.members.manage');
  }

  function getManageableMemberRole(
    orgId: string,
    actorId: string,
    userId: string,
  ): OrgRole | undefined {
    const grantor = getInviteGrantor(orgId, actorId);
    if (!grantor || userId === getOrganization(orgId)?.owner_user_id) return;
    const member = getOrgMember(orgId, userId);
    const role = member && getOrgRole(orgId, member.role_id);
    return role && role.key !== 'owner' && coversRole(grantor, role)
      ? role
      : undefined;
  }

  function getManageableRole(
    orgId: string,
    actorId: string,
    roleId: string,
  ): OrgRole | undefined {
    const grantor = getAuthorizedRole(orgId, actorId, 'org.manage');
    const role = grantor && getOrgRole(orgId, roleId);
    return grantor && role && coversRole(grantor, role) ? role : undefined;
  }

  /**
   * Roles the actor may assign to another member (invite or role change):
   * non-owner roles fully covered by the actor's own permissions and grants.
   */
  function listGrantableRoles(orgId: string, actorId: string): OrgRole[] {
    const grantor = getInviteGrantor(orgId, actorId);
    if (!grantor) return [];
    return store
      .listOrgRoles(orgId)
      .filter((role) => role.key !== 'owner' && coversRole(grantor, role));
  }

  function canTransferOwnership(orgId: string, actorId: string): boolean {
    return (
      !isPersonalOrganization(orgId) &&
      getActiveMemberRole(orgId, actorId)?.key === 'owner'
    );
  }

  const store = {
    getPersonalOrgId(userId: string): string | null {
      return (
        database
          .prepare(`SELECT ${personalOrgIdSql('@userId')} AS id`)
          .get({ userId }) as { id: string | null }
      ).id;
    },
    getOrganization,
    createOrganization(name: string, ownerUserId: string): Organization {
      const id = randomUUID();
      const now = new Date().toISOString();
      return database.transaction(() => {
        database
          .prepare(
            'INSERT INTO organizations (id, name, owner_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run(id, name, ownerUserId, now, now);
        insertBuiltinRoles(database, id);
        insertOwnerMembership(database, id);
        return getOrganization(id)!;
      })();
    },
    updateOrganization(
      id: string,
      patch: { name?: string; status?: string },
    ): Organization | undefined {
      const result = database
        .prepare(
          `UPDATE organizations SET name = COALESCE(?, name), status = COALESCE(?, status), updated_at = ?
         WHERE id = ?`,
        )
        .run(
          patch.name ?? null,
          patch.status ?? null,
          new Date().toISOString(),
          id,
        );
      return result.changes ? getOrganization(id) : undefined;
    },
    deleteOrganization(id: string): boolean {
      return (
        !isPersonalOrganization(id) &&
        database.prepare('DELETE FROM organizations WHERE id = ?').run(id)
          .changes > 0
      );
    },
    getOrgRole,
    listOrgRoles(orgId: string): OrgRole[] {
      const rows = database
        .prepare(
          `SELECT ${ROLE_COLUMNS} FROM org_roles WHERE org_id = ? ORDER BY key`,
        )
        .all(orgId) as OrgRoleRow[];
      return rows.flatMap((row) => {
        const role = mapRole(row);
        return role ? [role] : [];
      });
    },
    createOrgRole(
      orgId: string,
      input: Pick<
        OrgRole,
        'key' | 'name' | 'permissions' | 'capability_grants'
      >,
    ): OrgRole {
      const id = randomUUID();
      database
        .prepare(
          'INSERT INTO org_roles (id, org_id, key, name, permissions, capability_grants) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          id,
          orgId,
          input.key,
          input.name,
          JSON.stringify(input.permissions),
          JSON.stringify(input.capability_grants),
        );
      return getOrgRole(orgId, id)!;
    },
    updateOrgRole(
      orgId: string,
      roleId: string,
      patch: Partial<
        Pick<OrgRole, 'name' | 'permissions' | 'capability_grants'>
      >,
    ): OrgRole | undefined {
      const result = database
        .prepare(
          `UPDATE org_roles SET name = COALESCE(?, name), permissions = COALESCE(?, permissions),
         capability_grants = COALESCE(?, capability_grants), version = version + 1
         WHERE org_id = ? AND id = ? AND is_builtin = 0`,
        )
        .run(
          patch.name ?? null,
          patch.permissions === undefined
            ? null
            : JSON.stringify(patch.permissions),
          patch.capability_grants === undefined
            ? null
            : JSON.stringify(patch.capability_grants),
          orgId,
          roleId,
        );
      return result.changes ? getOrgRole(orgId, roleId) : undefined;
    },
    deleteOrgRole(orgId: string, roleId: string): boolean {
      return (
        database
          .prepare(
            'DELETE FROM org_roles WHERE org_id = ? AND id = ? AND is_builtin = 0',
          )
          .run(orgId, roleId).changes > 0
      );
    },
    getOrgMember,
    listOrgMembers(orgId: string): OrgMember[] {
      return database
        .prepare(
          `SELECT ${MEMBER_COLUMNS} FROM org_members WHERE org_id = ? ORDER BY user_id`,
        )
        .all(orgId) as OrgMember[];
    },
    listOrgMembersDetailed(orgId: string): OrgMemberDetail[] {
      return database
        .prepare(
          `SELECT m.org_id, m.user_id, m.role_id, m.status, m.created_at, m.updated_at,
                  u.username, u.display_name, u.avatar_emoji, u.avatar_color,
                  u.avatar_url, u.status AS user_status,
                  r.key AS role_key, r.name AS role_name
             FROM org_members m
             JOIN users u ON u.id = m.user_id
             JOIN org_roles r ON r.org_id = m.org_id AND r.id = m.role_id
            WHERE m.org_id = @orgId
            ORDER BY CASE WHEN m.user_id =
                            (SELECT owner_user_id FROM organizations WHERE id = @orgId)
                          THEN 0 ELSE 1 END,
                     m.created_at, m.user_id`,
        )
        .all({ orgId }) as OrgMemberDetail[];
    },
    addOrgMember(
      orgId: string,
      userId: string,
      roleId: string,
    ): OrgMember | undefined {
      if (isPersonalOrganization(orgId)) return;
      const now = new Date().toISOString();
      const result = database
        .prepare(
          `INSERT INTO org_members (org_id, user_id, role_id, created_at, updated_at)
         SELECT org_id, ?, id, ?, ? FROM org_roles WHERE org_id = ? AND id = ? AND key <> 'owner'`,
        )
        .run(userId, now, now, orgId, roleId);
      return result.changes ? getOrgMember(orgId, userId) : undefined;
    },
    updateOrgMember(
      orgId: string,
      userId: string,
      patch: { role_id?: string; status?: string },
    ): OrgMember | undefined {
      const result = database
        .prepare(
          `UPDATE org_members SET role_id = COALESCE(@roleId, role_id), status = COALESCE(@status, status), updated_at = @now
         WHERE org_id = @orgId AND user_id = @userId
           AND user_id <> (SELECT owner_user_id FROM organizations WHERE id = @orgId)
           AND (@roleId IS NULL OR EXISTS (SELECT 1 FROM org_roles WHERE org_id = @orgId AND id = @roleId AND key <> 'owner'))`,
        )
        .run({
          roleId: patch.role_id ?? null,
          status: patch.status ?? null,
          now: new Date().toISOString(),
          orgId,
          userId,
        });
      return result.changes ? getOrgMember(orgId, userId) : undefined;
    },
    removeOrgMember(orgId: string, userId: string): boolean {
      return (
        database
          .prepare(
            `DELETE FROM org_members WHERE org_id = @orgId AND user_id = @userId
           AND user_id <> (SELECT owner_user_id FROM organizations WHERE id = @orgId)`,
          )
          .run({ orgId, userId }).changes > 0
      );
    },
    listOrgCapabilities(orgId: string): OrgCapability[] {
      return database
        .prepare(
          `SELECT ${CAPABILITY_COLUMNS} FROM org_capabilities
           WHERE org_id = ? ORDER BY ref`,
        )
        .all(orgId) as OrgCapability[];
    },
    listActiveOrgCapabilities(orgId: string): OrgCapability[] {
      return database
        .prepare(
          `SELECT ${CAPABILITY_COLUMNS} FROM org_capabilities
           WHERE org_id = ? AND status = 'active' ORDER BY ref`,
        )
        .all(orgId) as OrgCapability[];
    },
    getOrgCapability(id: string): OrgCapability | undefined {
      return database
        .prepare(
          `SELECT ${CAPABILITY_COLUMNS} FROM org_capabilities WHERE id = ?`,
        )
        .get(id) as OrgCapability | undefined;
    },
    createOrgCapability(
      orgId: string,
      input: {
        kind: OrgCapabilityKind;
        ref: string;
        risk: OrgCapabilityRisk;
      },
    ): OrgCapability | 'capability_exists' | 'invalid_ref' {
      const parsed = parseOrgCapabilityRef(input.ref);
      if (!parsed || parsed.wildcard) return 'invalid_ref';
      const expectedKind = kindForCapabilityRef(parsed.ref);
      if (!expectedKind || expectedKind !== input.kind) return 'invalid_ref';
      const id = randomUUID();
      const result = database
        .prepare(
          `INSERT INTO org_capabilities (id, org_id, kind, ref, risk)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (org_id, kind, ref) DO NOTHING`,
        )
        .run(id, orgId, input.kind, parsed.ref, input.risk);
      if (!result.changes) return 'capability_exists';
      return store.getOrgCapability(id)!;
    },
    updateOrgCapability(
      orgId: string,
      id: string,
      patch: { risk?: OrgCapabilityRisk; status?: OrgCapabilityStatus },
    ): OrgCapability | undefined {
      const result = database
        .prepare(
          `UPDATE org_capabilities
           SET risk = COALESCE(?, risk), status = COALESCE(?, status)
           WHERE org_id = ? AND id = ?`,
        )
        .run(patch.risk ?? null, patch.status ?? null, orgId, id);
      return result.changes ? store.getOrgCapability(id) : undefined;
    },
    deleteOrgCapability(orgId: string, id: string): boolean {
      return (
        database
          .prepare('DELETE FROM org_capabilities WHERE org_id = ? AND id = ?')
          .run(orgId, id).changes > 0
      );
    },
    listActiveOrgMemberIdsWithPermission(
      orgId: string,
      permission: string,
    ): string[] {
      return (
        database
          .prepare(
            `SELECT m.user_id FROM org_members m
             JOIN org_roles r ON r.org_id = m.org_id AND r.id = m.role_id
             JOIN users u ON u.id = m.user_id AND u.status = 'active'
             JOIN organizations o ON o.id = m.org_id AND o.status = 'active'
             WHERE m.org_id = ? AND m.status = 'active'
               AND EXISTS (
                 SELECT 1 FROM json_each(r.permissions) WHERE value = ?
               )
             ORDER BY m.user_id`,
          )
          .all(orgId, permission) as Array<{ user_id: string }>
      ).map((row) => row.user_id);
    },
    listOrgMemberImIdentities(
      orgId: string,
      userId?: string,
    ): OrgMemberImIdentity[] {
      if (userId) {
        return database
          .prepare(
            `SELECT org_id, user_id, channel_account_id, native_sender_id
             FROM org_member_im_identities
             WHERE org_id = ? AND user_id = ?
             ORDER BY channel_account_id, native_sender_id`,
          )
          .all(orgId, userId) as OrgMemberImIdentity[];
      }
      return database
        .prepare(
          `SELECT org_id, user_id, channel_account_id, native_sender_id
           FROM org_member_im_identities
           WHERE org_id = ?
           ORDER BY user_id, channel_account_id, native_sender_id`,
        )
        .all(orgId) as OrgMemberImIdentity[];
    },
    bindOrgMemberImIdentity(
      orgId: string,
      userId: string,
      input: { channel_account_id: string; native_sender_id: string },
    ):
      | OrgMemberImIdentity
      | 'identity_exists'
      | 'account_org_mismatch'
      | undefined {
      const member = store.getOrgMember(orgId, userId);
      if (!member || member.status !== 'active') return;
      const account = database
        .prepare('SELECT org_id FROM channel_accounts WHERE id = ?')
        .get(input.channel_account_id) as { org_id: string | null } | undefined;
      if (!account || account.org_id !== orgId) return 'account_org_mismatch';
      const result = database
        .prepare(
          `INSERT INTO org_member_im_identities (
             org_id, user_id, channel_account_id, native_sender_id
           ) VALUES (?, ?, ?, ?)
           ON CONFLICT (channel_account_id, native_sender_id) DO NOTHING`,
        )
        .run(orgId, userId, input.channel_account_id, input.native_sender_id);
      if (!result.changes) return 'identity_exists';
      return {
        org_id: orgId,
        user_id: userId,
        channel_account_id: input.channel_account_id,
        native_sender_id: input.native_sender_id,
      };
    },
    removeOrgMemberImIdentity(
      orgId: string,
      channelAccountId: string,
      nativeSenderId: string,
    ): boolean {
      return (
        database
          .prepare(
            `DELETE FROM org_member_im_identities
             WHERE org_id = ? AND channel_account_id = ? AND native_sender_id = ?`,
          )
          .run(orgId, channelAccountId, nativeSenderId).changes > 0
      );
    },
  };

  return {
    ...store,
    isActiveUser,
    getActiveMemberRole,
    listActiveOrganizations,
    getAuthorizedRole,
    getManageableMemberRole,
    getManageableRole,
    listGrantableRoles,
    canTransferOwnership,

    createTeamOrganization(
      name: string,
      actorId: string,
    ): Organization | undefined {
      return database
        .transaction(() => {
          if (!isActiveUser(actorId)) return;
          return store.createOrganization(name, actorId);
        })
        .immediate();
    },

    issueOrgInvite(
      orgId: string,
      actorId: string,
      roleId: string,
      expiresInHours: number,
    ) {
      return database
        .transaction(() => {
          const grantor = getInviteGrantor(orgId, actorId);
          const role = grantor && getOrgRole(orgId, roleId);
          if (
            !grantor ||
            !role ||
            role.key === 'owner' ||
            !coversRole(grantor, role)
          )
            return;

          const code =
            ORG_INVITE_CODE_PREFIX + randomBytes(32).toString('base64url');
          const key = inviteStorageKey(code);
          const now = Date.now();
          const expiresAt = new Date(
            now + expiresInHours * INVITE_HOUR_MS,
          ).toISOString();
          const invite = database
            .prepare(
              `INSERT INTO invite_codes (code, created_by, max_uses, expires_at, created_at)
           VALUES (?, ?, 1, ?, ?)`,
            )
            .run(key, actorId, expiresAt, new Date(now).toISOString());
          const metadata: OrgInviteMetadata = {
            orgId,
            roleId,
            roleVersion: role.version,
          };
          const state = database
            .prepare('INSERT INTO router_state (key, value) VALUES (?, ?)')
            .run(ORG_INVITE_STATE_PREFIX + key, JSON.stringify(metadata));
          if (invite.changes !== 1 || state.changes !== 1)
            throw new Error('Failed to persist organization invitation');
          return { code, expires_at: expiresAt };
        })
        .immediate();
    },

    redeemOrgInvite(
      code: string,
      userId: string,
    ): OrgMember | 'already_member' | undefined {
      if (!ORG_INVITE_CODE_PATTERN.test(code)) return;
      const key = inviteStorageKey(code);
      return database
        .transaction(() => {
          if (!isActiveUser(userId)) return;
          const invite = database
            .prepare(
              `SELECT i.created_by, i.expires_at, s.value FROM invite_codes i
           JOIN router_state s ON s.key = ?
           WHERE i.code = ? AND i.max_uses = 1 AND i.used_count = 0`,
            )
            .get(ORG_INVITE_STATE_PREFIX + key, key) as
            | { created_by: string; expires_at: string | null; value: string }
            | undefined;
          if (
            !invite?.expires_at ||
            !(Date.parse(invite.expires_at) > Date.now())
          )
            return;

          const metadata = parseInviteMetadata(invite.value);
          if (!metadata) return;
          const { orgId, roleId, roleVersion } = metadata;
          const grantor = getInviteGrantor(orgId, invite.created_by);
          const role = grantor && getOrgRole(orgId, roleId);
          if (
            !grantor ||
            !role ||
            role.key === 'owner' ||
            role.version !== roleVersion ||
            !coversRole(grantor, role)
          )
            return;
          if (getOrgMember(orgId, userId)) return 'already_member';

          const consumed = database
            .prepare(
              'UPDATE invite_codes SET used_count = 1 WHERE code = ? AND max_uses = 1 AND used_count = 0',
            )
            .run(key);
          if (consumed.changes !== 1) return;
          const member = store.addOrgMember(orgId, userId, roleId);
          if (!member) throw new Error('Failed to add organization member');
          return member;
        })
        .immediate();
    },

    // Callers must wrap this in `mutateOrgAroundRuntimeQuiesce()` so warm
    // Runners whose member identity changed stop before the commit.
    updateOrgMemberAsActor(
      orgId: string,
      actorId: string,
      userId: string,
      patch: { role_id?: string; status?: 'active' | 'inactive' },
    ): OrgMember | undefined {
      return database
        .transaction(() => {
          if (!getManageableMemberRole(orgId, actorId, userId)) return;
          if (patch.role_id !== undefined) {
            const grantor = getInviteGrantor(orgId, actorId);
            const role = getOrgRole(orgId, patch.role_id);
            if (
              !grantor ||
              !role ||
              role.key === 'owner' ||
              !coversRole(grantor, role)
            )
              return;
          }
          return store.updateOrgMember(orgId, userId, patch);
        })
        .immediate();
    },

    removeOrgMemberAsActor(
      orgId: string,
      actorId: string,
      userId: string,
    ): boolean {
      return database
        .transaction(() => {
          return (
            !!getManageableMemberRole(orgId, actorId, userId) &&
            store.removeOrgMember(orgId, userId)
          );
        })
        .immediate();
    },

    transferOwnership(
      orgId: string,
      actorId: string,
      userId: string,
    ): Organization | undefined {
      return database
        .transaction(() => {
          if (actorId === userId || !canTransferOwnership(orgId, actorId))
            return;
          if (!getActiveMemberRole(orgId, userId)) return;
          const timestamp = new Date().toISOString();
          const members = database
            .prepare(
              `UPDATE org_members
           SET role_id = (SELECT id FROM org_roles WHERE org_id = @orgId AND is_builtin = 1
             AND key = CASE WHEN user_id = @actorId THEN 'admin' ELSE 'owner' END),
             updated_at = @timestamp
           WHERE org_id = @orgId AND user_id IN (@actorId, @userId)`,
            )
            .run({ orgId, actorId, userId, timestamp });
          const organization = database
            .prepare(
              `UPDATE organizations SET owner_user_id = ?, updated_at = ? WHERE id = ? AND owner_user_id = ?`,
            )
            .run(userId, timestamp, orgId, actorId);
          if (members.changes !== 2 || organization.changes !== 1)
            throw new Error('Failed to transfer organization ownership');
          return getOrganization(orgId);
        })
        .immediate();
    },

    createOrgRoleAsActor(
      orgId: string,
      actorId: string,
      input: { key: string; name: string; permissions: OrgPermission[] },
    ): OrgRole | 'role_key_exists' | undefined {
      return database
        .transaction(() => {
          const grantor = getAuthorizedRole(orgId, actorId, 'org.manage');
          if (
            !grantor ||
            !input.permissions.every((permission) =>
              grantor.permissions.includes(permission),
            )
          )
            return;
          const existing = database
            .prepare('SELECT 1 FROM org_roles WHERE org_id = ? AND key = ?')
            .get(orgId, input.key);
          if (existing) return 'role_key_exists';
          return store.createOrgRole(orgId, {
            ...input,
            capability_grants: [],
          });
        })
        .immediate();
    },

    updateOrgRoleAsActor(
      orgId: string,
      actorId: string,
      roleId: string,
      patch: { name?: string; permissions?: OrgPermission[] },
    ): OrgRole | 'builtin_role' | undefined {
      return database
        .transaction(() => {
          const grantor = getAuthorizedRole(orgId, actorId, 'org.manage');
          const role = grantor && getOrgRole(orgId, roleId);
          if (!grantor || !role || !coversRole(grantor, role)) return;
          if (role.is_builtin) return 'builtin_role';
          if (
            patch.permissions?.some(
              (permission) => !grantor.permissions.includes(permission),
            )
          )
            return;
          return store.updateOrgRole(orgId, roleId, patch);
        })
        .immediate();
    },

    deleteOrgRoleAsActor(
      orgId: string,
      actorId: string,
      roleId: string,
    ): 'deleted' | 'builtin_role' | 'role_in_use' | undefined {
      return database
        .transaction(() => {
          const role = getManageableRole(orgId, actorId, roleId);
          if (!role) return;
          if (role.is_builtin) return 'builtin_role';
          if (
            database
              .prepare(
                'SELECT 1 FROM org_members WHERE org_id = ? AND role_id = ? LIMIT 1',
              )
              .get(orgId, roleId)
          )
            return 'role_in_use';
          return store.deleteOrgRole(orgId, roleId) ? 'deleted' : undefined;
        })
        .immediate();
    },

    createOrgCapabilityAsActor(
      orgId: string,
      actorId: string,
      input: { kind: OrgCapabilityKind; ref: string; risk: OrgCapabilityRisk },
    ): OrgCapability | 'capability_exists' | 'invalid_ref' | undefined {
      return database
        .transaction(() => {
          if (!getAuthorizedRole(orgId, actorId, 'org.manage')) return;
          const parsed = parseOrgCapabilityRef(input.ref);
          if (!parsed || parsed.wildcard) return 'invalid_ref';
          if (
            parsed.managedKind === 'host_skill' &&
            !isPersonalOrganization(orgId)
          ) {
            // Team organizations never receive host capabilities.
            return 'invalid_ref';
          }
          return store.createOrgCapability(orgId, input);
        })
        .immediate();
    },

    updateOrgCapabilityAsActor(
      orgId: string,
      actorId: string,
      capabilityId: string,
      patch: { risk?: OrgCapabilityRisk; status?: OrgCapabilityStatus },
    ): OrgCapability | undefined {
      return database
        .transaction(() => {
          if (!getAuthorizedRole(orgId, actorId, 'org.manage')) return;
          return store.updateOrgCapability(orgId, capabilityId, patch);
        })
        .immediate();
    },

    deleteOrgCapabilityAsActor(
      orgId: string,
      actorId: string,
      capabilityId: string,
    ): boolean {
      return database
        .transaction(() => {
          if (!getAuthorizedRole(orgId, actorId, 'org.manage')) return false;
          return store.deleteOrgCapability(orgId, capabilityId);
        })
        .immediate();
    },

    /**
     * Replace a role's capability grants. Built-in roles keep their permission
     * set but may be granted capabilities; custom roles are limited to what the
     * grantor itself holds. Every non-wildcard grant must name an active
     * capability registered in the same organization.
     */
    setRoleCapabilityGrantsAsActor(
      orgId: string,
      actorId: string,
      roleId: string,
      grants: readonly string[],
    ): OrgRole | 'unknown_capability' | 'beyond_grantor' | undefined {
      return database
        .transaction(() => {
          const grantor = getAuthorizedRole(orgId, actorId, 'org.manage');
          const role = grantor && getOrgRole(orgId, roleId);
          if (!grantor || !role) return;
          const parsedGrants = grants.map((grant) =>
            parseOrgCapabilityRef(grant),
          );
          if (parsedGrants.some((parsed) => !parsed))
            return 'unknown_capability';
          const normalized = normalizeCapabilityGrantList(
            parsedGrants.map((parsed) => parsed!.ref),
          );
          for (const grant of normalized) {
            const parsed = parseOrgCapabilityRef(grant)!;
            if (
              parsed.managedKind === 'host_skill' &&
              !isPersonalOrganization(orgId)
            )
              return 'unknown_capability';
            if (!parsed.wildcard) {
              const registered = database
                .prepare(
                  `SELECT 1 FROM org_capabilities
                   WHERE org_id = ? AND ref = ? AND status = 'active' LIMIT 1`,
                )
                .get(orgId, grant);
              if (!registered) return 'unknown_capability';
            }
            if (
              !grantor.capability_grants.some((held) =>
                capabilityGrantCovers(held, grant),
              )
            )
              return 'beyond_grantor';
          }
          const result = database
            .prepare(
              `UPDATE org_roles
               SET capability_grants = ?, version = version + 1
               WHERE org_id = ? AND id = ?`,
            )
            .run(JSON.stringify(normalized), orgId, roleId);
          return result.changes ? getOrgRole(orgId, roleId) : undefined;
        })
        .immediate();
    },

    bindOrgMemberImIdentityAsActor(
      orgId: string,
      actorId: string,
      userId: string,
      input: { channel_account_id: string; native_sender_id: string },
    ):
      | OrgMemberImIdentity
      | 'identity_exists'
      | 'account_org_mismatch'
      | undefined {
      return database
        .transaction(() => {
          if (!getAuthorizedRole(orgId, actorId, 'org.members.manage')) return;
          return store.bindOrgMemberImIdentity(orgId, userId, input);
        })
        .immediate();
    },

    removeOrgMemberImIdentityAsActor(
      orgId: string,
      actorId: string,
      channelAccountId: string,
      nativeSenderId: string,
    ): boolean {
      return database
        .transaction(() => {
          if (!getAuthorizedRole(orgId, actorId, 'org.members.manage'))
            return false;
          return store.removeOrgMemberImIdentity(
            orgId,
            channelAccountId,
            nativeSenderId,
          );
        })
        .immediate();
    },
  };
}
