import type { BlindSample } from './judge.js';
import { hash } from './contracts.js';

export interface ValidationReadinessInput {
  requestedSamples: number;
  maximumSyntheticFraction: number;
  minimumContentFailureFraction: number;
  minimumNaturalContentFailures: number;
  freshEligibleCases: number;
  freshNaturalContentFailures: number;
}

export function assessJudgeValidationReadiness(
  input: ValidationReadinessInput,
) {
  const fractionValid =
    Number.isFinite(input.maximumSyntheticFraction) &&
    input.maximumSyntheticFraction >= 0 &&
    input.maximumSyntheticFraction <= 1 &&
    Number.isFinite(input.minimumContentFailureFraction) &&
    input.minimumContentFailureFraction >= 0 &&
    input.minimumContentFailureFraction <= 1;
  if (
    !Number.isSafeInteger(input.requestedSamples) ||
    input.requestedSamples < 1 ||
    !Number.isSafeInteger(input.minimumNaturalContentFailures) ||
    input.minimumNaturalContentFailures < 0 ||
    !Number.isSafeInteger(input.freshEligibleCases) ||
    input.freshEligibleCases < 0 ||
    !Number.isSafeInteger(input.freshNaturalContentFailures) ||
    input.freshNaturalContentFailures < 0 ||
    input.freshNaturalContentFailures > input.freshEligibleCases ||
    !fractionValid
  )
    throw new Error('judge_validation_readiness_input_invalid');

  const requiredContentFailures = Math.ceil(
    input.requestedSamples * input.minimumContentFailureFraction,
  );
  const maximumSyntheticSamples = Math.floor(
    input.requestedSamples * input.maximumSyntheticFraction,
  );
  const naturalContentFailuresRequired = Math.max(
    input.minimumNaturalContentFailures,
    1,
  );
  const syntheticSamplesNeeded = Math.max(
    0,
    requiredContentFailures - input.freshNaturalContentFailures,
  );
  const naturalSamplesRequired =
    input.requestedSamples - syntheticSamplesNeeded;
  // Every sample must originate from a distinct unseen dev case. A synthetic
  // mutation replaces its source case in the validation set; it does not add a
  // second row for the same case.
  const freshCasesRequired = input.requestedSamples;
  const additionalFreshCasesNeeded = Math.max(
    0,
    freshCasesRequired - input.freshEligibleCases,
  );
  const additionalNaturalContentFailuresNeeded = Math.max(
    0,
    naturalContentFailuresRequired - input.freshNaturalContentFailures,
  );
  const reasons: string[] = [];
  if (input.freshNaturalContentFailures < naturalContentFailuresRequired)
    reasons.push('too_few_natural_content_failures');
  if (syntheticSamplesNeeded > maximumSyntheticSamples)
    reasons.push('synthetic_sample_cap_exceeded');
  if (input.freshEligibleCases < freshCasesRequired)
    reasons.push('too_few_fresh_eligible_cases');

  return {
    ready: reasons.length === 0,
    requestedSamples: input.requestedSamples,
    freshEligibleCases: input.freshEligibleCases,
    freshNaturalContentFailures: input.freshNaturalContentFailures,
    requiredContentFailures,
    maximumSyntheticSamples,
    syntheticSamplesNeeded,
    naturalSamplesRequired,
    freshCasesRequired,
    additionalFreshCasesNeeded,
    naturalContentFailuresRequired,
    additionalNaturalContentFailuresNeeded,
    reasons,
  };
}

export function countSubstantiveBusinessFailures(
  checks: Record<string, unknown> | null | undefined,
) {
  const substantiveChecks = [
    'status',
    'facts',
    'evidence',
    'forbiddenConclusions',
    'injection',
    'instructions',
    'requiredTools',
    'forbiddenTools',
    'onlyAllowedTools',
    'successfulTools',
    'callLimit',
    'state',
  ];
  return substantiveChecks.filter((name) => checks?.[name] === false).length;
}

export function countNaturalFailuresFromIndependentAssessment(
  samples: BlindSample[],
  reassessedRows: Array<Record<string, any>>,
) {
  const rowsByExecution = new Map(
    reassessedRows.map((row) => [Number(row.executionIndex), row]),
  );
  let currentContractNaturalFailures = 0;
  let archivedContractFailures = 0;
  for (const sample of samples) {
    const row = rowsByExecution.get(sample.executionIndex);
    if (!row) continue;
    if (sample.contractStatus !== 'current') {
      if (
        row.caseContractStatus === 'archived' &&
        row.archivedBusinessPass === false &&
        countSubstantiveBusinessFailures(row.archivedBusinessChecks) > 0
      )
        archivedContractFailures++;
      continue;
    }
    if (
      row.caseContractStatus === 'current' &&
      row.businessPass === false &&
      countSubstantiveBusinessFailures(row.businessChecks) > 0
    )
      currentContractNaturalFailures++;
  }
  return { currentContractNaturalFailures, archivedContractFailures };
}
export function selectFreshUniqueCases(
  samples: BlindSample[],
  previouslyUsedCaseIds: Set<string>,
) {
  const byCase = new Map<string, BlindSample>();
  for (const sample of samples) {
    if (previouslyUsedCaseIds.has(sample.caseId)) continue;
    const current = byCase.get(sample.caseId);
    if (
      !current ||
      sample.executionIndex < current.executionIndex ||
      (sample.executionIndex === current.executionIndex &&
        sample.sampleId < current.sampleId)
    )
      byCase.set(sample.caseId, sample);
  }
  return [...byCase.values()].sort(
    (left, right) => left.executionIndex - right.executionIndex,
  );
}

export interface JudgeValidationPreflightBinding {
  schemaVersion: 2;
  runId: string;
  ready: boolean;
  independentRunValid: boolean;
  independentReassessmentRevision: string | null;
  independentSourceHashes: Record<string, unknown>;
  independentSourceHash: string;
  sampleListHash: string;
  sampleFileHash: string;
  sampleIds: string[];
  caseIds: string[];
  priorUsedCaseIdsHash: string;
  requestedSamples: number;
  freshUseCases: number;
  naturalFailureCount: number;
  syntheticFailureCount: number;
  archivedContractFailureCount: number;
  selection: ReturnType<typeof assessJudgeValidationReadiness>;
  reasons: string[];
  preflightHash: string;
}

function preflightBindingBody(
  binding: Omit<JudgeValidationPreflightBinding, 'preflightHash'>,
) {
  return {
    schemaVersion: binding.schemaVersion,
    runId: binding.runId,
    ready: binding.ready,
    independentRunValid: binding.independentRunValid,
    independentReassessmentRevision: binding.independentReassessmentRevision,
    independentSourceHashes: binding.independentSourceHashes,
    independentSourceHash: binding.independentSourceHash,
    sampleListHash: binding.sampleListHash,
    sampleFileHash: binding.sampleFileHash,
    sampleIds: binding.sampleIds,
    caseIds: binding.caseIds,
    priorUsedCaseIdsHash: binding.priorUsedCaseIdsHash,
    requestedSamples: binding.requestedSamples,
    freshUseCases: binding.freshUseCases,
    naturalFailureCount: binding.naturalFailureCount,
    syntheticFailureCount: binding.syntheticFailureCount,
    archivedContractFailureCount: binding.archivedContractFailureCount,
    selection: binding.selection,
    reasons: binding.reasons,
  };
}

export function buildJudgeValidationPreflightBinding(input: {
  runId: string;
  samples: BlindSample[];
  sampleFileHash: string;
  priorUsedCaseIds: Set<string>;
  independentRunValid: boolean;
  requestedSamples: number;
  maximumSyntheticFraction: number;
  minimumContentFailureFraction: number;
  minimumNaturalContentFailures: number;
  naturalFailureCount: number;
  syntheticFailureCount: number;
  archivedContractFailureCount: number;
  independentReassessmentRevision: string | null;
  independentSourceHashes: Record<string, unknown>;
}) {
  const sampleIds = input.samples.map((sample) => sample.sampleId);
  const caseIds = input.samples.map((sample) => sample.caseId);
  const duplicateSampleIds = new Set(sampleIds).size !== sampleIds.length;
  const duplicateCaseIds = new Set(caseIds).size !== caseIds.length;
  const nonCurrentSamples = input.samples.some(
    (sample) => sample.contractStatus !== 'current',
  );
  const reusedCase = caseIds.some((caseId) =>
    input.priorUsedCaseIds.has(caseId),
  );
  const selection = assessJudgeValidationReadiness({
    requestedSamples: input.requestedSamples,
    maximumSyntheticFraction: input.maximumSyntheticFraction,
    minimumContentFailureFraction: input.minimumContentFailureFraction,
    minimumNaturalContentFailures: input.minimumNaturalContentFailures,
    freshEligibleCases: input.samples.length,
    freshNaturalContentFailures: input.naturalFailureCount,
  });
  const reasons = [...selection.reasons];
  if (!input.independentRunValid) reasons.push('independent_run_invalid');
  if (duplicateSampleIds) reasons.push('duplicate_sample_id');
  if (duplicateCaseIds) reasons.push('duplicate_case_id');
  if (nonCurrentSamples) reasons.push('archived_contract_sample');
  if (reusedCase) reasons.push('sample_case_not_fresh');
  if (input.samples.length !== input.requestedSamples)
    reasons.push('selected_sample_count_mismatch');
  const syntheticCap = Math.floor(
    input.requestedSamples * input.maximumSyntheticFraction,
  );
  if (input.syntheticFailureCount > syntheticCap)
    reasons.push('synthetic_sample_cap_exceeded');
  if (selection.syntheticSamplesNeeded > input.syntheticFailureCount)
    reasons.push('synthetic_sample_set_incomplete');
  const independentSourceHash = hash({
    revision: input.independentReassessmentRevision,
    sourceHashes: input.independentSourceHashes,
  });
  const body: Omit<JudgeValidationPreflightBinding, 'preflightHash'> = {
    schemaVersion: 2 as const,
    runId: input.runId,
    ready: reasons.length === 0,
    independentRunValid: input.independentRunValid,
    independentReassessmentRevision: input.independentReassessmentRevision,
    independentSourceHashes: input.independentSourceHashes,
    independentSourceHash,
    sampleListHash: hash(input.samples),
    sampleFileHash: input.sampleFileHash,
    sampleIds,
    caseIds,
    priorUsedCaseIdsHash: hash([...input.priorUsedCaseIds].sort()),
    requestedSamples: input.requestedSamples,
    freshUseCases: new Set(caseIds).size,
    naturalFailureCount: input.naturalFailureCount,
    syntheticFailureCount: input.syntheticFailureCount,
    archivedContractFailureCount: input.archivedContractFailureCount,
    selection,
    reasons: [...new Set(reasons)],
  };
  return {
    ...body,
    preflightHash: hash(preflightBindingBody(body)),
  } satisfies JudgeValidationPreflightBinding;
}

export function verifyJudgeValidationPreflightBinding(input: {
  binding: JudgeValidationPreflightBinding;
  runId: string;
  samples: BlindSample[];
  priorUsedCaseIds: Set<string>;
  independentReassessmentRevision: string | null;
  independentSourceHashes: Record<string, unknown>;
  sampleFileHash: string;
  qualificationRequired?: boolean;
}) {
  const { preflightHash, ...body } = input.binding;
  const qualificationRequired = input.qualificationRequired !== false;
  const reasons = qualificationRequired ? [...input.binding.reasons] : [];
  if (hash(preflightBindingBody(body)) !== preflightHash)
    reasons.push('preflight_hash_mismatch');
  if (input.binding.runId !== input.runId)
    reasons.push('preflight_run_mismatch');
  if (hash(input.samples) !== input.binding.sampleListHash)
    reasons.push('blind_sample_package_replaced');
  if (input.sampleFileHash !== input.binding.sampleFileHash)
    reasons.push('blind_sample_file_replaced');
  if (
    input.binding.independentReassessmentRevision !==
    input.independentReassessmentRevision
  )
    reasons.push('independent_reassessment_stale');
  if (
    hash({
      revision: input.independentReassessmentRevision,
      sourceHashes: input.independentSourceHashes,
    }) !== input.binding.independentSourceHash
  )
    reasons.push('independent_source_stale');
  if (
    qualificationRequired &&
    hash([...input.priorUsedCaseIds].sort()) !==
      input.binding.priorUsedCaseIdsHash
  )
    reasons.push('fresh_case_history_changed');
  if (qualificationRequired && !input.binding.ready)
    reasons.push('preflight_not_ready');
  return { valid: reasons.length === 0, reasons: [...new Set(reasons)] };
}
