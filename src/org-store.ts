import { randomUUID } from 'node:crypto';

import type { Database } from 'better-sqlite3';

const PERSONAL_ORG_PREFIX = 'personal:';

const USE_PERMISSIONS = ['workspace.use', 'agent.use'];
const MANAGE_PERMISSIONS = [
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
];
const BUILTIN_ROLES = [
  ['owner', '店长', MANAGE_PERMISSIONS],
  ['admin', '租户管理员', MANAGE_PERMISSIONS],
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

function mapRole(row: OrgRoleRow): OrgRole {
  return {
    ...row,
    permissions: JSON.parse(row.permissions) as string[],
    capability_grants: JSON.parse(row.capability_grants) as string[],
    is_builtin: row.is_builtin === 1,
  };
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
      `WITH templates(key, name, permissions) AS (VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?), (?, ?, ?))
     INSERT INTO org_roles (id, org_id, key, name, permissions, capability_grants, is_builtin)
     SELECT o.id || ':' || r.key, o.id, r.key, r.name, r.permissions, '[]', 1
     FROM organizations o CROSS JOIN templates r
     ${filter}
     ON CONFLICT (org_id, key) DO NOTHING`,
    )
    .run(
      ...BUILTIN_ROLES.flatMap(([key, name, permissions]) => [
        key,
        name,
        JSON.stringify(permissions),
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

  return {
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
        !id.startsWith(PERSONAL_ORG_PREFIX) &&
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
      return rows.map(mapRole);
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
         WHERE org_id = ? AND id = ?`,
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
    addOrgMember(
      orgId: string,
      userId: string,
      roleId: string,
    ): OrgMember | undefined {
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
  };
}
