import crypto from 'node:crypto';

/** Feishu's documented maximum length for the message `uuid` field. */
export const FEISHU_MESSAGE_UUID_MAX_LENGTH = 50;

/**
 * Feishu `message.create` / `message.reply` accept a `uuid`: requests that
 * share it post at most one message within one hour. One outbox row can make
 * several physical sends (an interactive card, then a post fallback), and
 * Feishu asks for a fresh uuid per distinct content, so the uuid is derived
 * from the row key plus the message type.
 */
export function feishuMessageDedupUuid(
  dedupKey: string,
  msgType: string,
): string {
  return crypto
    .createHash('sha256')
    .update(`feishu-message\0${dedupKey}\0${msgType}`)
    .digest('hex')
    .slice(0, 40);
}
