import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, describe, expect, test, vi } from 'vitest';

import {
  createMcpTools,
  type McpContext,
} from '../container/agent-runner/src/mcp-tools.js';

// Validate with the zod copy the runner itself uses; the runner project has its
// own lockfile and must not depend on the host's zod instance.
const runnerRequire = createRequire(
  path.resolve('container/agent-runner/package.json'),
);
const { z: runnerZod } = (await import(
  pathToFileURL(runnerRequire.resolve('zod')).href
)) as typeof import('zod');

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

interface RunnerTool {
  name: string;
  inputSchema: Record<string, unknown>;
  handler: (
    args: Record<string, unknown>,
    extra: unknown,
  ) => Promise<ToolResult>;
}

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'support-tools-'));
  roots.push(root);
  const context: McpContext = {
    chatJid: 'web:support-workspace',
    groupFolder: 'support-workspace',
    isHome: false,
    isAdminHome: false,
    agentBuilderEnabled: false,
    currentInputTurnId: 'turn-1',
    currentSessionId: 'session-1',
    workspaceIpc: root,
    workspaceGroup: root,
  };
  return { root, tools: createMcpTools(context) as unknown as RunnerTool[] };
}

function findTool(tools: RunnerTool[], name: string): RunnerTool {
  const found = tools.find((tool) => tool.name === name);
  if (!found) throw new Error(`tool ${name} is not registered`);
  return found;
}

function validate(tool: RunnerTool, args: Record<string, unknown>): boolean {
  return runnerZod.object(tool.inputSchema).safeParse(args).success;
}

async function readRequest(root: string): Promise<Record<string, unknown>> {
  const tasksDir = path.join(root, 'tasks');
  let filename = '';
  await vi.waitFor(() => {
    filename =
      fs
        .readdirSync(tasksDir)
        .find((candidate) => candidate.endsWith('.json')) ?? '';
    expect(filename).not.toBe('');
  });
  return JSON.parse(
    fs.readFileSync(path.join(tasksDir, filename), 'utf8'),
  ) as Record<string, unknown>;
}

function writeResult(
  root: string,
  request: Record<string, unknown>,
  payload: Record<string, unknown>,
): void {
  const type = String(request.type);
  const requestId = String(request.requestId);
  fs.writeFileSync(
    path.join(root, 'tasks', `${type}_result_${requestId}.json`),
    JSON.stringify(payload),
  );
}

describe('Agent Runner customer-service tools', () => {
  test('registers refund and handoff tools with validating schemas', () => {
    const { tools } = setup();
    const create = findTool(tools, 'create_refund_request');
    const escalate = findTool(tools, 'escalate_to_human');

    expect(
      validate(create, { order_id: 'ORD-100', amount: 118.5, currency: 'USD' }),
    ).toBe(true);
    expect(validate(create, { order_id: '', amount: -1, currency: 'US' })).toBe(
      false,
    );
    expect(
      validate(create, {
        order_id: 'ORD-100',
        amount: Number.POSITIVE_INFINITY,
        currency: 'USD',
      }),
    ).toBe(false);
    expect(validate(escalate, { order_id: 'ORD-100', reason: '   ' })).toBe(
      false,
    );
    expect(
      validate(escalate, { order_id: 'ORD-100', reason: 'policy expired' }),
    ).toBe(true);
  });

  test('sends a workspace-free refund request and renders the pending record', async () => {
    const { root, tools } = setup();
    const create = findTool(tools, 'create_refund_request');
    const pending = create.handler(
      { order_id: 'ORD-100', amount: 118.5, currency: 'USD' },
      {},
    );
    const request = await readRequest(root);
    expect(request).toMatchObject({
      type: 'create_refund_request',
      order_id: 'ORD-100',
      amount: 118.5,
      currency: 'USD',
      chatJid: 'web:support-workspace',
      sessionId: 'session-1',
    });
    expect(request.groupFolder).toBeUndefined();
    expect(request.group_folder).toBeUndefined();
    expect(request.createdBy).toBeUndefined();

    writeResult(root, request, {
      success: true,
      refund_request: {
        request_id: 'REFUND-1',
        order_id: 'ORD-100',
        amount: 118.5,
        currency: 'USD',
        status: 'pending',
        review_required: true,
      },
    });
    const result = await pending;
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text).toContain('REFUND-1');
    expect(result.content[0]?.text).toContain('pending human review');
  });

  test('surfaces a duplicate rejection as a tool error', async () => {
    const { root, tools } = setup();
    const create = findTool(tools, 'create_refund_request');
    const pending = create.handler(
      { order_id: 'ORD-100', amount: 118.5, currency: 'USD' },
      {},
    );
    const request = await readRequest(root);
    writeResult(root, request, {
      success: false,
      code: 'duplicate_refund_request',
      error: 'A pending refund request already exists for this order.',
      existing_request: { request_id: 'REFUND-1', order_id: 'ORD-100' },
    });
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('already exists');
  });

  test('queues a handoff with its reason and reports the existing record', async () => {
    const { root, tools } = setup();
    const escalate = findTool(tools, 'escalate_to_human');
    const pending = escalate.handler(
      { order_id: 'ORD-103', reason: 'policy window expired' },
      {},
    );
    const request = await readRequest(root);
    expect(request).toMatchObject({
      type: 'escalate_to_human',
      order_id: 'ORD-103',
      reason: 'policy window expired',
    });
    writeResult(root, request, {
      success: true,
      created: false,
      handoff: {
        handoff_id: 'HANDOFF-1',
        order_id: 'ORD-103',
        reason: 'policy window expired',
        status: 'queued',
      },
    });
    const result = await pending;
    expect(result.isError).toBeFalsy();
    expect(result.content[0]?.text).toContain('HANDOFF-1');
    expect(result.content[0]?.text).toContain('human operator will follow up');
  });
});
