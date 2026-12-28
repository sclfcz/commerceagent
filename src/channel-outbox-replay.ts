/**
 * Automatic replay of `uncertain` Feishu text sends.
 *
 * A send becomes `uncertain` when it started but no acknowledgement came
 * back, so it may or may not be visible. Repeating it is only safe when the
 * provider itself drops the duplicate. Feishu does that for requests that
 * carry the same `uuid` within one hour, and outbox text sends carry a uuid
 * derived from the row's idempotency key (see feishu-dedup.ts). Inside that
 * window this module re-sends the row with the same key; outside it, or when
 * the send endpoint is not deterministic, the row stays for an operator.
 */
import {
  completeChannelOutbox,
  failChannelOutbox,
  listReplayableUncertainChannelOutbox,
  reclaimUncertainChannelOutboxForReplay,
  type ChannelOutboxItem,
} from './channel-reliability-store.js';
import { syntheticChannelProviderAck } from './channel-outbox-runtime-scope.js';
import { CHANNEL_PREFIXES } from './channel-prefixes.js';
import { scopeChannelJid } from './channel-address.js';
import { logger } from './logger.js';

/**
 * Feishu's dedup window is one hour from the first request. The window is
 * measured from the row's creation, which is never later than any send of
 * that row, and keeps a margin for clock skew and the replay itself.
 */
export const FEISHU_REPLAY_WINDOW_MS = 50 * 60 * 1000;
/** Leave a row alone this long after its last attempt before repeating it. */
export const FEISHU_REPLAY_QUIET_MS = 60 * 1000;
/** Attempts per row across original sends and replays. */
export const FEISHU_REPLAY_MAX_ATTEMPT = 8;
const REPLAY_LEASE_MS = 60 * 1000;

/** router_state key: rows created before this were sent without a uuid. */
export const FEISHU_DEDUP_SINCE_STATE_KEY = 'channel_outbox_feishu_dedup_since';

export interface FeishuTextReplayDeps {
  /** ISO time from which every Feishu text send carried a dedup uuid. */
  dedupSince: string;
  owner: string;
  isChannelAvailable(jid: string): boolean;
  /** True only when a repeat would hit the same Feishu endpoint and anchor. */
  isReplayEndpointDeterministic(jid: string): boolean;
  sendText(
    jid: string,
    text: string,
    options: { presentation?: 'native'; providerDedupKey: string },
  ): Promise<void>;
  now?: () => Date;
}

export interface FeishuTextReplayResult {
  delivered: number;
  stillUncertain: number;
  skipped: number;
}

/** Rebuild the exact route JID the outbox scope matched when it sent. */
export function feishuJidForOutboxItem(item: ChannelOutboxItem): string | null {
  if (item.provider !== 'feishu' || !item.chatId) return null;
  let jid = `${CHANNEL_PREFIXES.feishu}${item.chatId}`;
  if (item.threadId) jid += `#thread:${item.threadId}`;
  if (item.rootId) jid += `#root:${item.rootId}`;
  return scopeChannelJid(jid, item.accountId);
}

function textPayload(
  payload: unknown,
): { text: string; presentation?: 'native' } | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.text !== 'string' || record.text.length === 0) return null;
  return record.presentation === 'native'
    ? { text: record.text, presentation: 'native' }
    : { text: record.text };
}

export async function replayUncertainFeishuTextOutbox(
  deps: FeishuTextReplayDeps,
): Promise<FeishuTextReplayResult> {
  const now = deps.now?.() ?? new Date();
  const windowStart = new Date(now.getTime() - FEISHU_REPLAY_WINDOW_MS);
  const createdAfter =
    windowStart.toISOString() > deps.dedupSince
      ? windowStart.toISOString()
      : deps.dedupSince;
  const candidates = listReplayableUncertainChannelOutbox({
    provider: 'feishu',
    kind: 'text',
    createdAfter,
    updatedBefore: new Date(
      now.getTime() - FEISHU_REPLAY_QUIET_MS,
    ).toISOString(),
    maxAttempt: FEISHU_REPLAY_MAX_ATTEMPT,
  });

  const result: FeishuTextReplayResult = {
    delivered: 0,
    stillUncertain: 0,
    skipped: 0,
  };
  for (const item of candidates) {
    const jid = feishuJidForOutboxItem(item);
    const payload = textPayload(item.payload);
    if (
      !jid ||
      !payload ||
      !deps.isChannelAvailable(jid) ||
      !deps.isReplayEndpointDeterministic(jid)
    ) {
      result.skipped++;
      continue;
    }
    const claim = reclaimUncertainChannelOutboxForReplay(
      item.id,
      item.revision,
      deps.owner,
      REPLAY_LEASE_MS,
      now,
    );
    if (!claim) {
      result.skipped++;
      continue;
    }
    try {
      await deps.sendText(jid, payload.text, {
        ...(payload.presentation ? { presentation: payload.presentation } : {}),
        providerDedupKey: claim.idempotencyKey,
      });
      const completed = completeChannelOutbox(claim, {
        providerMessageId: syntheticChannelProviderAck({
          turnRunId: claim.turnRunId,
          ordinal: claim.ordinal,
          payloadHash: claim.payloadHash,
        }),
      });
      if (completed) {
        result.delivered++;
        logger.info(
          { outboxItemId: claim.id, turnRunId: claim.turnRunId },
          'Replayed uncertain Feishu text send under its dedup uuid',
        );
      } else {
        result.skipped++;
      }
    } catch (error) {
      // A failed repeat says nothing about whether the original landed, so
      // the row returns to `uncertain`, never `failed`.
      failChannelOutbox(claim, {
        error: error instanceof Error ? error.message : String(error),
        uncertain: true,
      });
      result.stillUncertain++;
      logger.warn(
        { outboxItemId: claim.id, err: error },
        'Replay of uncertain Feishu text send failed; it stays uncertain',
      );
    }
  }
  return result;
}
