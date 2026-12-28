import { expect, test } from 'vitest';

import { resolveInputDisallowedTools } from '../container/agent-runner/src/org-tool-policy.js';

test('forwards the host-resolved organization tool block unchanged', () => {
  expect(
    resolveInputDisallowedTools({
      agentProfile: {
        disallowedTools: ['mcp__crm__delete_all', 'mcp__orders__refund'],
      },
    }),
  ).toEqual(['mcp__crm__delete_all', 'mcp__orders__refund']);
});

test('omits the SDK option when nothing is blocked', () => {
  expect(resolveInputDisallowedTools({})).toBeUndefined();
  expect(resolveInputDisallowedTools({ agentProfile: {} })).toBeUndefined();
  expect(
    resolveInputDisallowedTools({ agentProfile: { disallowedTools: [] } }),
  ).toBeUndefined();
});
