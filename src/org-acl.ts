import {
  getAgent,
  getOrgStore,
  getRegisteredGroup,
  getTaskById,
  getWorkspaceRecord,
  readResourceOrgId,
  type OrgResourceType,
} from './db.js';
import type { OrgPermission } from './org-store.js';

export interface OrgResource {
  type: OrgResourceType | 'org';
  id: string;
}

type OrgActor = { id: string };

export function isPersonalOrgId(orgId: string): boolean {
  return orgId.startsWith('personal:');
}

export function getResourceOrgId(resource: OrgResource): string | null {
  return resource.type === 'org'
    ? (getOrgStore().getOrganization(resource.id)?.id ?? null)
    : readResourceOrgId(resource.type, resource.id);
}

export function can(
  user: OrgActor,
  resource: OrgResource,
  permission: OrgPermission,
): boolean {
  const orgId = getResourceOrgId(resource);
  if (!orgId) return false;
  if (isPersonalOrgId(orgId) && orgId !== `personal:${user.id}`) return false;

  if (resource.type === 'group' || resource.type === 'workspace') {
    const group = getRegisteredGroup(resource.id);
    if (!group) return false;
    if (group.is_home) {
      if (permission === 'workspace.delete' || group.created_by !== user.id) {
        return false;
      }
    }
    if (resource.type === 'workspace') {
      const workspace = getWorkspaceRecord(resource.id);
      if (
        workspace?.status !== 'active' ||
        readResourceOrgId('group', resource.id) !== orgId
      ) {
        return false;
      }
    }
    if (!isPersonalOrgId(orgId) && group.executionMode === 'host') return false;
  }

  if (resource.type === 'task') {
    const task = getTaskById(resource.id);
    if (!task || readResourceOrgId('group', task.chat_jid) !== orgId)
      return false;
  }

  return (
    getOrgStore()
      .getActiveMemberRole(orgId, user.id)
      ?.permissions.includes(permission) ?? false
  );
}

export function getOrgIdForRequest(
  user: OrgActor,
  requestedOrgId: string | undefined,
  permission: OrgPermission,
): string | null {
  const orgId = requestedOrgId ?? getOrgStore().getPersonalOrgId(user.id);
  return orgId && can(user, { type: 'org', id: orgId }, permission)
    ? orgId
    : null;
}

export function resourcesShareOrg(
  first: OrgResource,
  second: OrgResource,
): boolean {
  const orgId = getResourceOrgId(first);
  return orgId !== null && orgId === getResourceOrgId(second);
}

/** Resolve only stored workspace, runtime session, or task addresses. */
export function resolveAuthorizedGroupJid(jid: string): string | null {
  const virtual = /^(.+)#(agent|task):([^#]+)$/.exec(jid);
  if (!virtual) return getRegisteredGroup(jid) ? jid : null;

  const [, parentJid, type, id] = virtual;
  if (!getRegisteredGroup(parentJid)) return null;
  if (type === 'agent') {
    const agent = getAgent(id);
    return agent?.chat_jid === parentJid ? parentJid : null;
  }
  const task = getTaskById(id);
  return task?.chat_jid === parentJid &&
    resourcesShareOrg({ type: 'task', id }, { type: 'group', id: parentJid })
    ? parentJid
    : null;
}
