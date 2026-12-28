import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  isIpcResultFileName,
  sortIpcRequestFileNames,
} from '../src/ipc-file-names.js';

const REQUEST_ID = '1735372800000-ab12cd';

describe('isIpcResultFileName', () => {
  test('recognizes every host reply type, including ones added later', () => {
    for (const type of [
      'feishu_capability',
      'install_skill',
      'create_refund_request',
      'discord_get_history',
      'some_future_tool',
    ]) {
      expect(isIpcResultFileName(`${type}_result_${REQUEST_ID}.json`)).toBe(
        true,
      );
    }
  });

  test('never treats a runner request file as a reply', () => {
    expect(isIpcResultFileName(`${REQUEST_ID}.json`)).toBe(false);
    expect(isIpcResultFileName('1735372800000-zz99yy.json')).toBe(false);
  });

  test('covers every result type the runner polls for', () => {
    // The runner names the reply `${prefix}_${requestId}.json`; every prefix
    // it passes to pollIpcResult must classify as a result on the host side.
    const runnerSrc = fs.readFileSync(
      path.join(
        import.meta.dirname,
        '../container/agent-runner/src/mcp-tools.ts',
      ),
      'utf8',
    );
    const prefixes = [
      ...runnerSrc.matchAll(/['`]([a-z][a-z0-9_]*_result)['`]/g),
    ].map((m) => m[1]);
    expect(prefixes.length).toBeGreaterThan(10);
    expect(prefixes).toContain('feishu_capability_result');
    for (const prefix of prefixes) {
      expect(isIpcResultFileName(`${prefix}_${REQUEST_ID}.json`)).toBe(true);
    }
  });
});

describe('sortIpcRequestFileNames', () => {
  test('orders by write timestamp regardless of readdir order', () => {
    const written = [
      '1735372800001-aaaaaa.json',
      '1735372800002-zzzzzz.json',
      '1735372800002-bbbbbb.json',
      '1735372800010-cccccc.json',
    ];
    const hashOrder = [written[3], written[0], written[2], written[1]];
    expect(sortIpcRequestFileNames(hashOrder)).toEqual([
      '1735372800001-aaaaaa.json',
      '1735372800002-bbbbbb.json',
      '1735372800002-zzzzzz.json',
      '1735372800010-cccccc.json',
    ]);
  });

  test('compares timestamps numerically across digit-count changes', () => {
    expect(
      sortIpcRequestFileNames([
        '10000000000000-a.json',
        '9999999999999-b.json',
      ]),
    ).toEqual(['9999999999999-b.json', '10000000000000-a.json']);
  });

  test('does not mutate its input', () => {
    const input = ['2-b.json', '1-a.json'];
    sortIpcRequestFileNames(input);
    expect(input).toEqual(['2-b.json', '1-a.json']);
  });
});
