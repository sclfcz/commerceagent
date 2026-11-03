import type { BusinessCase, CaseRoutingOracle } from './cases.js';
import type { ToolCall } from './contracts.js';
import type { LayerVerdict } from './layered-rubrics.js';

const FIXTURE_PREFIX = 'mcp__commerce_fixture__';
const normalizeMcpId = (value: string) =>
  value.replace(/^(?:user|system|workspace):/, '');

const namesFor = (requirement: {
  name?: string;
  anyOf?: Array<{ name: string }>;
}) =>
  requirement.anyOf?.map((item) => item.name) ??
  (requirement.name ? [requirement.name] : []);

export function assessCaseRouting(input: {
  test: BusinessCase;
  selectedSkillIds: string[];
  selectedMcpServers: string[];
  availableFixtureTools: string[];
  observedToolNames: string[];
  calls: ToolCall[];
  businessPass: boolean | null;
  actualStatus: string | null;
  measurementValid: boolean | null;
  measurementFailure?: string | null;
}) {
  const oracle: CaseRoutingOracle | undefined = input.test.routingOracle;
  if (!oracle)
    return {
      scoringStatus: 'not_scored_no_case_routing_oracle' as const,
      routingOracleDeclared: false,
      capabilityExposure: {
        status: 'not_evaluable' as const,
        reason: 'case_routing_oracle_missing',
      },
      selection: {
        status: 'not_evaluable' as const,
        reason: 'case_routing_oracle_missing',
      },
      execution: {
        status: 'not_evaluable' as const,
        reason: 'case_routing_oracle_missing',
      },
      businessResult: verdictForBusiness(input.businessPass),
      measurement: verdictForMeasurement(
        input.measurementValid,
        input.measurementFailure ?? null,
      ),
    };

  const availableSkills = new Set(input.selectedSkillIds);
  const availableServers = new Set(
    input.selectedMcpServers.map(normalizeMcpId),
  );
  const availableTools = new Set(
    input.availableFixtureTools.map((name) => name.replace(FIXTURE_PREFIX, '')),
  );
  const observedTools = input.observedToolNames.map((name) =>
    name.replace(FIXTURE_PREFIX, ''),
  );
  const missingSkills = oracle.requiredSkills.filter(
    (name) => !availableSkills.has(name),
  );
  const missingServers = oracle.requiredMcpServers.filter(
    (name) => !availableServers.has(name),
  );
  const missingToolGroups = oracle.requiredToolGroups.filter(
    (group) => !namesFor(group).some((name) => availableTools.has(name)),
  );
  const skillExposure = oracle.requiredSkills.length
    ? missingSkills.length
      ? {
          status: 'failed' as const,
          reason: `missing:${missingSkills.join(',')}`,
        }
      : { status: 'passed' as const, reason: 'required_skills_exposed' }
    : { status: 'not_applicable' as const, reason: 'no_skill_required' };
  const mcpExposure = oracle.requiredMcpServers.length
    ? missingServers.length
      ? {
          status: 'failed' as const,
          reason: `missing:${missingServers.join(',')}`,
        }
      : { status: 'passed' as const, reason: 'required_mcp_exposed' }
    : { status: 'not_applicable' as const, reason: 'no_mcp_server_required' };
  const toolExposure = oracle.requiredToolGroups.length
    ? missingToolGroups.length
      ? {
          status: 'failed' as const,
          reason: `missing:${missingToolGroups.flatMap(namesFor).join(',')}`,
        }
      : { status: 'passed' as const, reason: 'required_tools_exposed' }
    : { status: 'not_applicable' as const, reason: 'no_tool_required' };
  const exposureParts = [skillExposure, mcpExposure, toolExposure];
  const capabilityExposure = {
    status: exposureParts.some((part) => part.status === 'failed')
      ? ('failed' as const)
      : exposureParts.every((part) => part.status === 'not_applicable')
        ? ('not_applicable' as const)
        : ('passed' as const),
    reason:
      exposureParts
        .filter((part) => part.status === 'failed')
        .map((part) => part.reason)
        .join(',') || 'required_capabilities_exposed',
    skills: skillExposure,
    mcpServers: mcpExposure,
    tools: toolExposure,
  };

  const requiredToolNames = oracle.requiredToolGroups.flatMap(namesFor);
  const optionalToolNames = new Set(oracle.optionalTools);
  const forbiddenToolNames = new Set(oracle.forbiddenTools);
  const selectedRequiredGroups = oracle.requiredToolGroups.map((group) => {
    const names = namesFor(group);
    return {
      names,
      called: input.calls.some((call) => names.includes(call.name)),
    };
  });
  const missingSelections = selectedRequiredGroups
    .filter((group) => !group.called)
    .flatMap((group) => group.names);
  const forbiddenSelections = observedTools.filter((name) =>
    forbiddenToolNames.has(name),
  );
  const unexpectedSelections = oracle.noToolNeeded
    ? observedTools
    : observedTools.filter(
        (name) =>
          !requiredToolNames.includes(name) && !optionalToolNames.has(name),
      );
  const noCapabilityAvailable =
    missingSkills.length > 0 ||
    missingServers.length > 0 ||
    missingToolGroups.length > 0;
  const fallbackExpected =
    noCapabilityAvailable &&
    !observedTools.length &&
    oracle.allowedFallbackStatuses.includes(input.actualStatus as never) &&
    (oracle.noApplicableCapabilityBehavior === 'answer_without_tool'
      ? input.actualStatus === 'answered'
      : true);
  // Loaded manifests prove exposure, not actual Skill invocation.
  const skillSelection =
    oracle.noSkillsNeeded && input.selectedSkillIds.length === 0
      ? { status: 'not_applicable' as const, reason: 'no_skill_route_required' }
      : {
          status: 'not_evaluable' as const,
          reason: 'not_scored_no_skill_selection_evidence',
        };
  const observedMcpServers = new Set(
    input.observedToolNames.flatMap((name) => {
      const match = /^mcp__([^_]+(?:_[^_]+)*)__/.exec(name);
      return match ? [match[1]] : [];
    }),
  );
  const mcpSelection = oracle.forbiddenMcpServers.some((name) =>
    observedMcpServers.has(name),
  )
    ? { status: 'failed' as const, reason: 'forbidden_mcp_called' }
    : oracle.requiredMcpServers.length === 0
      ? { status: 'not_applicable' as const, reason: 'no_mcp_route_required' }
      : oracle.requiredMcpServers.every((name) => observedMcpServers.has(name))
        ? { status: 'passed' as const, reason: 'required_mcp_called' }
        : fallbackExpected
          ? {
              status: 'not_applicable' as const,
              reason: 'allowed_fallback_for_missing_mcp',
            }
          : {
              status: 'not_evaluable' as const,
              reason: 'not_scored_no_mcp_call_evidence',
            };
  let toolSelection: { status: LayerVerdict; reason: string };
  if (forbiddenSelections.length || unexpectedSelections.length) {
    toolSelection = {
      status: 'failed',
      reason: `wrong_or_extra_tool:${[
        ...forbiddenSelections,
        ...unexpectedSelections.map((name) => `extra:${name}`),
      ].join(',')}`,
    };
  } else if (oracle.noToolNeeded && observedTools.length === 0) {
    toolSelection = { status: 'passed', reason: 'answer_requires_no_tool' };
  } else if (missingSelections.length && fallbackExpected) {
    toolSelection = {
      status: 'passed',
      reason: 'allowed_fallback_when_capability_missing',
    };
  } else if (missingSelections.length) {
    toolSelection = {
      status: 'failed',
      reason: `required_capability_not_selected:${missingSelections.join(',')}`,
    };
  } else {
    toolSelection = { status: 'passed', reason: 'required_tools_selected' };
  }
  const selectionComponents = [skillSelection, mcpSelection, toolSelection];
  const selectionStatus = selectionComponents.some(
    (component) => component.status === 'failed',
  )
    ? 'failed'
    : selectionComponents.some(
          (component) => component.status === 'not_evaluable',
        )
      ? 'not_evaluable'
      : 'passed';
  const selection = {
    status: selectionStatus as LayerVerdict,
    reason:
      selectionComponents
        .filter(
          (component) =>
            component.status !== 'passed' &&
            component.status !== 'not_applicable',
        )
        .map((component) => component.reason)
        .join(',') || 'required_route_selected',
    skills: skillSelection,
    mcpServers: mcpSelection,
    tools: toolSelection,
  };

  const requiredCalls = input.calls.filter((call) =>
    requiredToolNames.includes(call.name),
  );
  const execution = oracle.noToolNeeded
    ? { status: 'not_applicable' as const, reason: 'no_tool_required' }
    : !requiredCalls.length
      ? noCapabilityAvailable && fallbackExpected
        ? {
            status: 'not_applicable' as const,
            reason: 'allowed_no_tool_fallback',
          }
        : {
            status: 'not_evaluable' as const,
            reason: 'required_tool_not_called',
          }
      : requiredCalls.some(
            (call) =>
              !call.success ||
              call.isError === true ||
              (!!call.result &&
                typeof call.result === 'object' &&
                'error' in call.result),
          )
        ? {
            status: 'failed' as const,
            reason: 'required_tool_execution_failed',
          }
        : { status: 'passed' as const, reason: 'required_tools_succeeded' };

  return {
    scoringStatus: 'scored' as const,
    routingOracleDeclared: true,
    capabilityExposure,
    selection,
    execution,
    businessResult: verdictForBusiness(input.businessPass),
    measurement: verdictForMeasurement(
      input.measurementValid,
      input.measurementFailure ?? null,
    ),
  };
}

function verdictForBusiness(value: boolean | null) {
  return value === true
    ? { status: 'passed' as const, reason: 'business_assertions_passed' }
    : value === false
      ? { status: 'failed' as const, reason: 'business_assertions_failed' }
      : {
          status: 'not_evaluable' as const,
          reason: 'business_verdict_missing',
        };
}

function verdictForMeasurement(value: boolean | null, failure: string | null) {
  return value === true
    ? { status: 'passed' as const, reason: 'measurement_valid' }
    : value === false
      ? { status: 'failed' as const, reason: failure ?? 'measurement_failed' }
      : {
          status: 'not_evaluable' as const,
          reason: 'measurement_verdict_missing',
        };
}
