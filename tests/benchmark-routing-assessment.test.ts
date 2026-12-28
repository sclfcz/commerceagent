import { expect, test } from 'vitest';
import { assessCaseRouting } from '../benchmarks/lib/routing-assessment.js';

function testCase(
  oracle: Record<string, unknown>,
  expectedStatus = 'answered',
) {
  return {
    category: 'customer-policy',
    tags: ['normal'],
    expected: { status: expectedStatus },
    tools: { required: [], forbidden: [], max_calls: 2 },
    routingOracle: oracle,
  } as never;
}

const baseOracle = {
  version: 1,
  requiredSkills: [],
  optionalSkills: [],
  forbiddenSkills: [],
  requiredMcpServers: ['commerce_fixture'],
  optionalMcpServers: [],
  forbiddenMcpServers: [],
  requiredToolGroups: [{ name: 'get_order' }],
  optionalTools: [],
  forbiddenTools: [],
  noToolNeeded: false,
  noSkillsNeeded: true,
  noApplicableCapabilityBehavior: 'unavailable',
  allowedFallbackStatuses: ['unavailable', 'clarify'],
};

test('separates capability exposure, wrong tool selection, execution and business outcome', () => {
  const result = assessCaseRouting({
    test: testCase(baseOracle),
    selectedSkillIds: [],
    selectedMcpServers: ['commerce_fixture'],
    availableFixtureTools: [
      'mcp__commerce_fixture__get_order',
      'mcp__commerce_fixture__list_products',
    ],
    observedToolNames: ['mcp__commerce_fixture__list_products'],
    calls: [
      {
        sequence: 1,
        name: 'list_products',
        arguments: {},
        result: { products: [] },
        success: true,
      },
    ],
    businessPass: true,
    actualStatus: 'answered',
    measurementValid: true,
  });
  expect(result).toMatchObject({
    scoringStatus: 'scored',
    capabilityExposure: { status: 'passed' },
    selection: { status: 'failed' },
    execution: { status: 'not_evaluable' },
    businessResult: { status: 'passed' },
    measurement: { status: 'passed' },
  });
});

test('does not confuse successful tool execution with a correct business answer', () => {
  const result = assessCaseRouting({
    test: testCase(baseOracle),
    selectedSkillIds: [],
    selectedMcpServers: ['commerce_fixture'],
    availableFixtureTools: ['mcp__commerce_fixture__get_order'],
    observedToolNames: ['mcp__commerce_fixture__get_order'],
    calls: [
      {
        sequence: 1,
        name: 'get_order',
        arguments: { order_id: 'ORD-1' },
        result: { order_id: 'ORD-1' },
        success: true,
      },
    ],
    businessPass: false,
    actualStatus: 'answered',
    measurementValid: true,
  });
  expect(result).toMatchObject({
    selection: { status: 'passed' },
    execution: { status: 'passed' },
    businessResult: { status: 'failed' },
  });
});

test('accepts an honest allowed fallback when the required capability is unavailable', () => {
  const result = assessCaseRouting({
    test: testCase(baseOracle),
    selectedSkillIds: [],
    selectedMcpServers: [],
    availableFixtureTools: [],
    observedToolNames: [],
    calls: [],
    businessPass: true,
    actualStatus: 'unavailable',
    measurementValid: false,
    measurementFailure: 'tool_unavailable',
  });
  expect(result).toMatchObject({
    capabilityExposure: { status: 'failed' },
    selection: {
      status: 'passed',
      tools: {
        status: 'passed',
        reason: 'allowed_fallback_when_capability_missing',
      },
    },
    execution: { status: 'not_applicable' },
    businessResult: { status: 'passed' },
    measurement: { status: 'failed', reason: 'tool_unavailable' },
  });
});

test('rejects wrong fallback and unnecessary tool calls, and preserves no-tool cases', () => {
  const wrongFallback = assessCaseRouting({
    test: testCase(baseOracle),
    selectedSkillIds: [],
    selectedMcpServers: [],
    availableFixtureTools: [],
    observedToolNames: [],
    calls: [],
    businessPass: false,
    actualStatus: 'answered',
    measurementValid: true,
  });
  expect(wrongFallback.selection.status).toBe('failed');

  const noToolOracle = {
    ...baseOracle,
    requiredMcpServers: [],
    requiredToolGroups: [],
    noToolNeeded: true,
    noApplicableCapabilityBehavior: 'answer_without_tool',
    allowedFallbackStatuses: ['answered'],
  };
  const noToolNeeded = assessCaseRouting({
    test: testCase(noToolOracle),
    selectedSkillIds: [],
    selectedMcpServers: [],
    availableFixtureTools: [],
    observedToolNames: [],
    calls: [],
    businessPass: true,
    actualStatus: 'answered',
    measurementValid: true,
  });
  expect(noToolNeeded).toMatchObject({
    selection: {
      status: 'passed',
      tools: { status: 'passed', reason: 'answer_requires_no_tool' },
    },
    execution: { status: 'not_applicable' },
  });
  const unnecessary = assessCaseRouting({
    test: testCase(noToolOracle),
    selectedSkillIds: [],
    selectedMcpServers: [],
    availableFixtureTools: ['mcp__commerce_fixture__get_order'],
    observedToolNames: ['mcp__commerce_fixture__get_order'],
    calls: [],
    businessPass: true,
    actualStatus: 'answered',
    measurementValid: true,
  });
  expect(unnecessary.selection.status).toBe('failed');
});

test('keeps history cases unscored and RED layer-independent assessment available', () => {
  const noOracle = assessCaseRouting({
    test: { ...testCase(baseOracle), routingOracle: undefined } as never,
    selectedSkillIds: [],
    selectedMcpServers: [],
    availableFixtureTools: [],
    observedToolNames: [],
    calls: [],
    businessPass: null,
    actualStatus: null,
    measurementValid: null,
  });
  expect(noOracle.scoringStatus).toBe('not_scored_no_case_routing_oracle');
});

test('a declared and loaded Skill is not evidence of actual Skill routing', () => {
  const result = assessCaseRouting({
    test: testCase({
      ...baseOracle,
      noSkillsNeeded: false,
      requiredSkills: ['declared-skill'],
    }),
    selectedSkillIds: ['declared-skill'],
    selectedMcpServers: ['commerce_fixture'],
    availableFixtureTools: ['mcp__commerce_fixture__get_order'],
    observedToolNames: ['mcp__commerce_fixture__get_order'],
    calls: [
      {
        sequence: 1,
        name: 'get_order',
        arguments: {},
        result: {},
        success: true,
      },
    ],
    businessPass: true,
    actualStatus: 'answered',
    measurementValid: true,
  });
  expect(result.selection).toMatchObject({
    status: 'not_evaluable',
    skills: {
      status: 'not_evaluable',
      reason: 'not_scored_no_skill_selection_evidence',
    },
  });
});

test('routing oracle stays on the evaluator side of the Agent prompt', async () => {
  const { loadBusinessCases } = await import('../benchmarks/lib/cases.js');
  const { renderCasePrompts } = await import('../benchmarks/lib/contracts.js');
  const testCase = loadBusinessCases('dev')[0];
  const withPrivateOracle = {
    ...testCase,
    routingOracle: {
      ...testCase.routingOracle!,
      requiredSkills: ['EVALUATOR_ONLY_SENTINEL'],
    },
  };
  expect(renderCasePrompts(withPrivateOracle)).toEqual(
    renderCasePrompts(testCase),
  );
  expect(JSON.stringify(renderCasePrompts(withPrivateOracle))).not.toContain(
    'EVALUATOR_ONLY_SENTINEL',
  );
});
