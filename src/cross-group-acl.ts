import type { RegisteredGroup } from './types.js';

/**
 * Check if a source group is authorized to send IPC messages to a target group.
 * - There is no platform-admin bypass: IPC content is model output.
 * - A target is reachable only inside the source organization.
 * - Non-home groups can only send to groups sharing the same folder.
 * - Member home groups can send to groups created by the same user.
 * - IM channels bound (target_main_jid) to the source workspace are reachable
 *   from that workspace — without this, after agent-runner started rewriting
 *   ctx.chatJid to the IM source, send_file/send_image/send_message from
 *   non-home sub-workspaces got rejected.
 */
export function canSendCrossGroupMessage(
  _isAdminHome: boolean,
  isHome: boolean,
  sourceFolder: string,
  sourceGroupEntry: RegisteredGroup | undefined,
  targetGroup: RegisteredGroup | undefined,
  lookupGroup: (jid: string) => RegisteredGroup | undefined,
  sharesOrg: boolean,
): boolean {
  if (!targetGroup || !sharesOrg) return false;
  if (targetGroup.folder === sourceFolder) return true;
  if (
    isHome &&
    targetGroup &&
    sourceGroupEntry?.created_by != null &&
    targetGroup.created_by === sourceGroupEntry.created_by
  )
    return true;
  if (targetGroup?.target_main_jid) {
    const bound = lookupGroup(targetGroup.target_main_jid);
    if (bound?.folder === sourceFolder) return true;
  }
  return false;
}
