import { describe, expect, test } from 'vitest';

import {
  FEISHU_MESSAGE_UUID_MAX_LENGTH,
  feishuMessageDedupUuid,
} from '../src/feishu-dedup.js';

describe('feishuMessageDedupUuid', () => {
  const key = 'turn-run-1:'.padEnd(400, 'x');

  test('is stable for the same row and message type', () => {
    expect(feishuMessageDedupUuid(key, 'interactive')).toBe(
      feishuMessageDedupUuid(key, 'interactive'),
    );
  });

  test('differs per message type so a fallback is not suppressed', () => {
    expect(feishuMessageDedupUuid(key, 'interactive')).not.toBe(
      feishuMessageDedupUuid(key, 'post'),
    );
  });

  test('differs per outbox row', () => {
    expect(feishuMessageDedupUuid('row-a', 'post')).not.toBe(
      feishuMessageDedupUuid('row-b', 'post'),
    );
  });

  test('fits Feishu’s uuid length limit for any key length', () => {
    expect(
      feishuMessageDedupUuid(key, 'interactive').length,
    ).toBeLessThanOrEqual(FEISHU_MESSAGE_UUID_MAX_LENGTH);
  });
});
