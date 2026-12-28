import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'channel-outbox-replay-'));
const storeDir = path.join(root, 'store');
const groupsDir = path.join(root, 'groups');
fs.mkdirSync(storeDir, { recursive: true });
fs.mkdirSync(groupsDir, { recursive: true });

vi.mock('../src/config.js', () => ({
  STORE_DIR: storeDir,
  GROUPS_DIR: groupsDir,
}));
vi.mock('../src/logger.js', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const db = await import('../src/db.js');
const store = await import('../src/channel-reliability-store.js');
const delivery = await import('../src/channel-outbox-delivery.js');
const replay = await import('../src/channel-outbox-replay.js');

const route = {
  provider: 'feishu',
  accountId: 'bot-primary',
  sourceJid: 'feishu:chat-1#account:bot-primary#thread:thread-1#root:root-1',
  chatId: 'chat-1',
  rootId: 'root-1',
  threadId: 'thread-1',
};
const EXPECTED_JID =
  'feishu:chat-1#account:bot-primary#thread:thread-1#root:root-1';

beforeAll(() => db.initDatabase());
afterAll(() => {
  db.closeDatabase();
  fs.rmSync(root, { recursive: true, force: true });
});

let seq = 0;

/** Create a Feishu text row that ends `uncertain` after one lost ACK. */
async function uncertainTextRow(opts: {
  createdAt: Date;
  payload?: unknown;
  kind?: 'text' | 'file';
}) {
  const name = `row-${++seq}`;
  const now = opts.createdAt.toISOString();
  const run = store.createChannelTurnRun({
    ...route,
    idempotencyKey: `replay-test:${name}`,
    now,
  }).run;
  const result = await delivery.deliverChannelOutboxItem({
    ...route,
    turnRunId: run.id,
    ordinal: seq,
    kind: opts.kind ?? 'text',
    payload: opts.payload ?? { text: `hello ${name}`, presentation: 'native' },
    idempotencyKey: `${run.id}:${name}`,
    owner: 'original-sender',
    now: () => now,
    delivery: {
      mode: 'single',
      send: async () => {
        throw new Error('socket closed after provider accepted');
      },
    },
  });
  expect(result.status).toBe('uncertain');
  return store.getChannelOutboxItem(result.itemId)!;
}

function deps(
  overrides: Partial<
    Parameters<typeof replay.replayUncertainFeishuTextOutbox>[0]
  > = {},
) {
  const sent: Array<{ jid: string; text: string; options: unknown }> = [];
  return {
    sent,
    deps: {
      dedupSince: '2000-01-01T00:00:00.000Z',
      owner: 'replayer',
      isChannelAvailable: () => true,
      isReplayEndpointDeterministic: () => true,
      sendText: async (jid: string, text: string, options: unknown) => {
        sent.push({ jid, text, options });
      },
      ...overrides,
    },
  };
}

const minutes = (n: number) => n * 60 * 1000;

describe('uncertain Feishu text replay', () => {
  test('resends inside the window with the same dedup key and marks it delivered', async () => {
    const now = new Date();
    const row = await uncertainTextRow({
      createdAt: new Date(now.getTime() - minutes(5)),
    });
    const { sent, deps: d } = deps({ now: () => now });

    const result = await replay.replayUncertainFeishuTextOutbox(d);

    expect(result.delivered).toBe(1);
    expect(sent).toEqual([
      {
        jid: EXPECTED_JID,
        text: (row.payload as { text: string }).text,
        options: {
          presentation: 'native',
          providerDedupKey: row.idempotencyKey,
        },
      },
    ]);
    expect(store.getChannelOutboxItem(row.id)!.status).toBe('delivered');
    // The turn is no longer blocked by an uncertain sibling.
    expect(
      store.getUncertainChannelOutboxForTurn(row.turnRunId),
    ).toBeUndefined();
  });

  test('leaves rows outside the dedup window, before the marker, or too fresh', async () => {
    const now = new Date();
    const old = await uncertainTextRow({
      createdAt: new Date(now.getTime() - minutes(55)),
    });
    const fresh = await uncertainTextRow({
      createdAt: new Date(now.getTime() - 10_000),
    });
    const preMarker = await uncertainTextRow({
      createdAt: new Date(now.getTime() - minutes(10)),
    });
    const { sent, deps: d } = deps({
      now: () => now,
      dedupSince: new Date(now.getTime() - minutes(8)).toISOString(),
    });

    await replay.replayUncertainFeishuTextOutbox(d);

    expect(sent.map((s) => s.text)).not.toContain(
      (old.payload as { text: string }).text,
    );
    expect(sent.map((s) => s.text)).not.toContain(
      (fresh.payload as { text: string }).text,
    );
    expect(sent.map((s) => s.text)).not.toContain(
      (preMarker.payload as { text: string }).text,
    );
    for (const row of [old, fresh, preMarker]) {
      expect(store.getChannelOutboxItem(row.id)!.status).toBe('uncertain');
    }
  });

  test('skips routes whose send endpoint is not deterministic, and non-text rows', async () => {
    const now = new Date();
    const text = await uncertainTextRow({
      createdAt: new Date(now.getTime() - minutes(5)),
    });
    const file = await uncertainTextRow({
      createdAt: new Date(now.getTime() - minutes(5)),
      kind: 'file',
      payload: { fileName: 'a.pdf', contentHash: 'h' },
    });
    const { sent, deps: d } = deps({
      now: () => now,
      isReplayEndpointDeterministic: () => false,
    });

    await replay.replayUncertainFeishuTextOutbox(d);

    expect(sent).toHaveLength(0);
    expect(store.getChannelOutboxItem(text.id)!.status).toBe('uncertain');
    expect(store.getChannelOutboxItem(file.id)!.status).toBe('uncertain');
  });

  test('a failed replay returns the row to uncertain, never failed', async () => {
    const now = new Date();
    const row = await uncertainTextRow({
      createdAt: new Date(now.getTime() - minutes(5)),
    });
    const { deps: d } = deps({
      now: () => now,
      sendText: async () => {
        throw new Error('timeout again');
      },
    });

    const result = await replay.replayUncertainFeishuTextOutbox(d);

    expect(result.stillUncertain).toBeGreaterThanOrEqual(1);
    const after = store.getChannelOutboxItem(row.id)!;
    expect(after.status).toBe('uncertain');
    expect(after.leaseOwner).toBeNull();
    expect(after.attempt).toBe(row.attempt + 1);
  });

  test('loses cleanly to an operator resolution that landed first', async () => {
    const now = new Date();
    const row = await uncertainTextRow({
      createdAt: new Date(now.getTime() - minutes(5)),
    });
    expect(
      store.resolveUncertainChannelOutbox(row.id, row.revision, {
        resolution: 'failed',
        error: 'operator checked: not delivered',
      }),
    ).toBe(true);
    // The stale revision the replayer read can no longer claim the row.
    expect(
      store.reclaimUncertainChannelOutboxForReplay(
        row.id,
        row.revision,
        'replayer',
        60_000,
      ),
    ).toBeUndefined();
    expect(store.getChannelOutboxItem(row.id)!.status).toBe('failed');
  });

  test('stops after the attempt cap', async () => {
    const now = new Date();
    const row = await uncertainTextRow({
      createdAt: new Date(now.getTime() - minutes(5)),
    });
    const raw = new Database(path.join(storeDir, 'messages.db'));
    raw
      .prepare('UPDATE channel_outbox SET attempt = ? WHERE id = ?')
      .run(replay.FEISHU_REPLAY_MAX_ATTEMPT, row.id);
    raw.close();
    const { sent, deps: d } = deps({ now: () => now });

    await replay.replayUncertainFeishuTextOutbox(d);

    expect(sent.map((s) => s.text)).not.toContain(
      (row.payload as { text: string }).text,
    );
    expect(store.getChannelOutboxItem(row.id)!.status).toBe('uncertain');
  });
});

describe('feishuJidForOutboxItem', () => {
  test('rebuilds an account-scoped topic route', () => {
    expect(
      replay.feishuJidForOutboxItem({
        provider: 'feishu',
        accountId: 'bot-a',
        chatId: 'oc_1',
        rootId: 'om_root',
        threadId: 'omt_thread',
      } as never),
    ).toBe('feishu:oc_1#account:bot-a#thread:omt_thread#root:om_root');
  });

  test('rebuilds a plain group route', () => {
    expect(
      replay.feishuJidForOutboxItem({
        provider: 'feishu',
        accountId: 'bot-a',
        chatId: 'oc_1',
        rootId: null,
        threadId: null,
      } as never),
    ).toBe('feishu:oc_1#account:bot-a');
  });
});
