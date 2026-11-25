import {
  getAgent,
  getChannelMount,
  getJidsByFolder,
  getOrgStore,
  getRegisteredGroup,
  readResourceOrgId,
} from './db.js';
import { isPersonalOrgId } from './org-acl.js';
import {
  hasBoundWorkspaceReference,
  resolveBoundWorkspaceJid,
} from './workspace-attribution.js';

export function getGroupAllowedUserIds(chatJid: string): Set<string> | null {
  const virtualSeparator = ['#agent:', '#task:']
    .map((separator) => chatJid.indexOf(separator))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0];
  const baseChatJid =
    virtualSeparator === undefined
      ? chatJid
      : chatJid.slice(0, virtualSeparator);
  const group = getRegisteredGroup(baseChatJid);
  if (!group) return null;

  const attributionDeps = {
    getRegisteredGroup,
    getAgent,
    getJidsByFolder,
    getChannelMount,
  };

  // A bound IM chat's audience is the owner of the workspace it is bound to.
  // The IM row keeps the channel account owner's `created_by` even after the
  // chat is bound elsewhere, so trusting it directly would deliver another
  // workspace's conversation to the account owner. Kept consistent with
  // normalizeHomeJid so the broadcast label and its ACL resolve the same group.
  const boundJid = resolveBoundWorkspaceJid(baseChatJid, attributionDeps);
  const hasBinding = hasBoundWorkspaceReference(baseChatJid, attributionDeps);
  // A declared binding whose target is stale is not an unbound chat. Falling
  // back to the channel row would expose the target workspace's output to the
  // channel account owner's old home session.
  if (hasBinding && !boundJid) return null;
  const attributionGroup =
    (boundJid ? getRegisteredGroup(boundJid) : null) ?? group;

  const attributionJid = boundJid ?? baseChatJid;
  const orgId = readResourceOrgId('group', attributionJid);
  if (orgId && !isPersonalOrgId(orgId)) {
    const store = getOrgStore();
    const audience = store
      .listOrgMembers(orgId)
      .filter((member) => member.status === 'active')
      .filter((member) =>
        store
          .getActiveMemberRole(orgId, member.user_id)
          ?.permissions.includes('workspace.use'),
      )
      .map((member) => member.user_id);
    return audience.length ? new Set(audience) : null;
  }

  let ownerId: string | null =
    attributionGroup.created_by ??
    (orgId ? getOrgStore().getOrganization(orgId)?.owner_user_id : null) ??
    null;
  // Folder fallback is compatibility-only for genuinely unbound legacy IM
  // rows. Once a binding resolves, an ownerless target must fail closed rather
  // than borrowing the channel row's original owner.
  if (!ownerId && !hasBinding && !baseChatJid.startsWith('web:')) {
    for (const siblingJid of getJidsByFolder(group.folder)) {
      if (!siblingJid.startsWith('web:')) continue;
      const sibling = getRegisteredGroup(siblingJid);
      if (sibling?.is_home && sibling.created_by) {
        ownerId = sibling.created_by;
        break;
      }
    }
  }
  if (!ownerId) return null;
  // Ownership and binding are security-sensitive mutable state. Resolve them
  // on every broadcast instead of retaining a raw-JID cache that can outlive a
  // rebind or ownership transfer.
  return new Set<string>([ownerId]);
}
