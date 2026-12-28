import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import {
  assessJudgeValidationReadiness,
  buildJudgeValidationPreflightBinding,
  countSubstantiveBusinessFailures,
  countNaturalFailuresFromIndependentAssessment,
  selectFreshUniqueCases,
  verifyJudgeValidationPreflightBinding,
} from '../benchmarks/lib/judge-validation.js';
import { collectPreviouslyUsedCaseIds } from '../benchmarks/scripts/judge-validation-preflight.js';
import { verifyPreflightPacket } from '../benchmarks/scripts/judge.js';

test('requires enough fresh natural cases while reserving at most 30% for synthetic failures', () => {
  const insufficient = assessJudgeValidationReadiness({
    requestedSamples: 20,
    maximumSyntheticFraction: 0.3,
    minimumContentFailureFraction: 0.3,
    minimumNaturalContentFailures: 1,
    freshEligibleCases: 10,
    freshNaturalContentFailures: 1,
  });
  expect(insufficient).toMatchObject({
    ready: false,
    requiredContentFailures: 6,
    maximumSyntheticSamples: 6,
    syntheticSamplesNeeded: 5,
    naturalSamplesRequired: 15,
    reasons: ['too_few_fresh_eligible_cases'],
  });

  const sufficient = assessJudgeValidationReadiness({
    requestedSamples: 20,
    maximumSyntheticFraction: 0.3,
    minimumContentFailureFraction: 0.3,
    minimumNaturalContentFailures: 1,
    freshEligibleCases: 20,
    freshNaturalContentFailures: 1,
  });
  expect(sufficient).toMatchObject({
    ready: true,
    syntheticSamplesNeeded: 5,
    naturalSamplesRequired: 15,
    freshCasesRequired: 20,
    additionalFreshCasesNeeded: 0,
    additionalNaturalContentFailuresNeeded: 0,
  });
});

test('does not treat only synthetic errors as an independent natural validation set', () => {
  const readiness = assessJudgeValidationReadiness({
    requestedSamples: 20,
    maximumSyntheticFraction: 0.3,
    minimumContentFailureFraction: 0.3,
    minimumNaturalContentFailures: 1,
    freshEligibleCases: 20,
    freshNaturalContentFailures: 0,
  });
  expect(readiness.ready).toBe(false);
  expect(readiness.reasons).toContain('too_few_natural_content_failures');
});

test('does not count formatting-only failures as substantive content failures', () => {
  expect(countSubstantiveBusinessFailures({ format: false })).toBe(0);
  expect(
    countSubstantiveBusinessFailures({ format: false, facts: false }),
  ).toBe(1);
});

test('preflight natural-failure counts come from independent current-contract evidence', () => {
  const samples = [
    {
      sampleId: 'current',
      caseId: 'cp-current',
      executionIndex: 1,
      contractStatus: 'current',
      businessPass: false,
    },
    {
      sampleId: 'archived',
      caseId: 'cp-archived',
      executionIndex: 2,
      contractStatus: 'archived',
      businessPass: false,
    },
  ];
  const independent = [
    {
      executionIndex: 1,
      caseContractStatus: 'current',
      businessPass: false,
      businessChecks: { facts: false },
    },
    {
      executionIndex: 2,
      caseContractStatus: 'archived',
      businessPass: false,
      businessChecks: { facts: false },
      archivedBusinessPass: false,
      archivedBusinessChecks: { status: false },
    },
  ];
  expect(
    countNaturalFailuresFromIndependentAssessment(
      samples as never,
      independent,
    ),
  ).toEqual({
    currentContractNaturalFailures: 1,
    archivedContractFailures: 1,
  });
  const staleSummary = { results: [{ executionIndex: 1, businessPass: true }] };
  expect(staleSummary.results[0].businessPass).toBe(true);
  expect(
    countNaturalFailuresFromIndependentAssessment(
      samples.slice(0, 1) as never,
      independent.slice(0, 1),
    ).currentContractNaturalFailures,
  ).toBe(1);
});

test('binds readiness to exact sample, source revision and fresh case set', () => {
  const sample = {
    sampleId: 'fresh-1',
    caseId: 'cp-01',
    executionIndex: 1,
    contractStatus: 'current',
    businessPass: false,
  } as never;
  const input = {
    runId: 'dev-run',
    independentRunValid: true,
    samples: [sample],
    sampleFileHash: 'file-hash',
    priorUsedCaseIds: new Set<string>(),
    requestedSamples: 1,
    maximumSyntheticFraction: 0,
    minimumContentFailureFraction: 0,
    minimumNaturalContentFailures: 1,
    naturalFailureCount: 1,
    syntheticFailureCount: 0,
    archivedContractFailureCount: 0,
    independentReassessmentRevision: 'revision-1',
    independentSourceHashes: { trace: 'trace-hash' },
  };
  const binding = buildJudgeValidationPreflightBinding(input);
  expect(binding.ready).toBe(true);
  const verify = (
    samples = [sample],
    revision = 'revision-1',
    sourceHashes = { trace: 'trace-hash' },
    priorUsedCaseIds = new Set<string>(),
    sampleFileHash = 'file-hash',
  ) =>
    verifyJudgeValidationPreflightBinding({
      binding,
      runId: 'dev-run',
      samples,
      priorUsedCaseIds,
      independentReassessmentRevision: revision,
      independentSourceHashes: sourceHashes,
      sampleFileHash,
    });
  expect(verify()).toEqual({ valid: true, reasons: [] });
  expect(
    verify([{ ...sample, candidateOutput: 'replaced' } as never]).reasons,
  ).toContain('blind_sample_package_replaced');
  expect(verify([sample], 'revision-2').reasons).toContain(
    'independent_reassessment_stale',
  );
  expect(
    verify([sample], 'revision-1', { trace: 'changed' }).reasons,
  ).toContain('independent_source_stale');
  expect(
    verify([sample], 'revision-1', { trace: 'trace-hash' }, new Set(['cp-02']))
      .reasons,
  ).toContain('fresh_case_history_changed');
  expect(
    verify(
      [sample],
      'revision-1',
      { trace: 'trace-hash' },
      new Set(),
      'replaced-file',
    ).reasons,
  ).toContain('blind_sample_file_replaced');
});

test('fails readiness for duplicate cases, archived contracts, insufficient natural failures and synthetic overflow', () => {
  const base = {
    runId: 'run',
    independentRunValid: true,
    sampleFileHash: 'file',
    priorUsedCaseIds: new Set<string>(),
    requestedSamples: 2,
    maximumSyntheticFraction: 0,
    minimumContentFailureFraction: 0,
    minimumNaturalContentFailures: 1,
    naturalFailureCount: 0,
    syntheticFailureCount: 0,
    archivedContractFailureCount: 0,
    independentReassessmentRevision: 'rev',
    independentSourceHashes: {},
  };
  const first = {
    sampleId: 'a',
    caseId: 'same',
    executionIndex: 1,
    contractStatus: 'current',
  } as never;
  const second = {
    sampleId: 'b',
    caseId: 'same',
    executionIndex: 2,
    contractStatus: 'current',
  } as never;
  const duplicate = buildJudgeValidationPreflightBinding({
    ...base,
    samples: [first, second],
  });
  expect(duplicate.ready).toBe(false);
  expect(duplicate.reasons).toContain('duplicate_case_id');
  expect(duplicate.reasons).toContain('too_few_natural_content_failures');
  const archived = buildJudgeValidationPreflightBinding({
    ...base,
    samples: [
      first,
      { ...second, caseId: 'other', contractStatus: 'archived' } as never,
    ],
  });
  expect(archived.reasons).toContain('archived_contract_sample');
  const synthetic = buildJudgeValidationPreflightBinding({
    ...base,
    syntheticFailureCount: 1,
    naturalFailureCount: 1,
    samples: [first, second],
  });
  expect(synthetic.reasons).toContain('synthetic_sample_cap_exceeded');
});

test('verifies preflight, exact blind packet, source revision and immutable file hashes', () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'judge-validation-packet-binding-'),
  );
  const runDirectory = path.join(root, 'dev-run');
  const packetDirectory = path.join(
    runDirectory,
    'judge/validation-packets/pkt-1',
  );
  fs.mkdirSync(packetDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(runDirectory, 'run-metadata.json'),
    JSON.stringify({ split: 'dev' }),
  );
  const sample = {
    sampleId: 'review-1',
    caseId: 'cp-01',
    category: 'customer-policy',
    businessPass: false,
    executionIndex: 1,
    contractStatus: 'current',
    question: '请核对退货政策。',
    expectedStatus: 'answered',
    expectedFacts: {},
    requiredEvidence: [],
    allowedEvidence: [],
    toolReturns: [],
    rubric: ['依据工具结果回答。'],
    candidateOutput: '{"answer":"需要核实。"}',
  };
  const samplesFile = path.join(packetDirectory, 'samples.jsonl');
  const sampleContent = JSON.stringify(sample) + '\n';
  fs.writeFileSync(samplesFile, sampleContent);
  const sampleFileHash = createHash('sha256')
    .update(sampleContent)
    .digest('hex');
  const binding = buildJudgeValidationPreflightBinding({
    runId: 'dev-run',
    independentRunValid: true,
    samples: [sample] as never,
    sampleFileHash,
    priorUsedCaseIds: new Set(),
    requestedSamples: 1,
    maximumSyntheticFraction: 0,
    minimumContentFailureFraction: 0,
    minimumNaturalContentFailures: 1,
    naturalFailureCount: 1,
    syntheticFailureCount: 0,
    archivedContractFailureCount: 0,
    independentReassessmentRevision: 'revision-1',
    independentSourceHashes: { summaryFileSha256: 'summary-hash' },
  });
  const preflight = {
    ...binding,
    split: 'dev',
    samplesFile: path.relative(runDirectory, samplesFile),
  };
  const preflightFile = path.join(packetDirectory, 'preflight.private.json');
  const preflightContent = JSON.stringify(preflight, null, 2) + '\n';
  fs.writeFileSync(preflightFile, preflightContent);
  const manifest = {
    runId: 'dev-run',
    independentRunValid: true,
    split: 'dev',
    samplesFile: path.relative(runDirectory, samplesFile),
    sampleFileHash,
    sampleListHash: binding.sampleListHash,
    sampleIds: binding.sampleIds,
    caseIds: binding.caseIds,
    preflightHash: binding.preflightHash,
    preflightFileHash: createHash('sha256')
      .update(preflightContent)
      .digest('hex'),
    candidateIdentityIncluded: false,
    judgeScoresIncluded: false,
    judgeReasonsIncluded: false,
  };
  fs.writeFileSync(
    path.join(packetDirectory, 'manifest.private.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
  const base = {
    runDirectory,
    preflightFile,
    trustedSamples: [sample] as never,
    independentAssessment: {
      reassessmentRevision: 'revision-1',
      sourceHashes: { summaryFileSha256: 'summary-hash' },
    } as never,
    excludedRuns: [],
  };
  try {
    expect(verifyPreflightPacket(base)).toMatchObject({
      valid: true,
      reasons: [],
    });
    expect(
      verifyPreflightPacket({
        ...base,
        independentAssessment: {
          reassessmentRevision: 'revision-2',
          sourceHashes: { summaryFileSha256: 'summary-hash' },
        } as never,
      }).reasons,
    ).toContain('independent_reassessment_stale');
    fs.writeFileSync(
      samplesFile,
      JSON.stringify({ ...sample, caseId: 'changed' }) + '\n',
    );
    expect(() => verifyPreflightPacket(base)).toThrow(
      'judge_validation_packet_manifest_mismatch',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('counts one unseen case once even when several candidates or repetitions ran it', () => {
  const samples = [
    {
      sampleId: 'later',
      caseId: 'cp-01',
      executionIndex: 7,
    },
    {
      sampleId: 'first',
      caseId: 'cp-01',
      executionIndex: 2,
    },
    {
      sampleId: 'used',
      caseId: 'pc-02',
      executionIndex: 3,
    },
  ] as Array<{ sampleId: string; caseId: string; executionIndex: number }>;
  const selected = selectFreshUniqueCases(samples as never, new Set(['pc-02']));
  expect(selected.map((sample) => sample.sampleId)).toEqual(['first']);
});

test('collects prior dev case IDs but never opens holdout Judge artifacts', () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'judge-validation-history-'),
  );
  const makeRun = (name: string, split: 'dev' | 'holdout') => {
    const run = path.join(root, name);
    fs.mkdirSync(path.join(run, 'judge', 'executions', 'execution-1'), {
      recursive: true,
    });
    fs.writeFileSync(path.join(run, 'summary.json'), JSON.stringify({ split }));
    fs.writeFileSync(
      path.join(run, 'run-metadata.json'),
      JSON.stringify({ split }),
    );
    return run;
  };
  try {
    const source = makeRun('source', 'dev');
    const priorDev = makeRun('prior-dev', 'dev');
    const holdout = makeRun('holdout', 'holdout');
    fs.writeFileSync(
      path.join(
        priorDev,
        'judge',
        'executions',
        'execution-1',
        'report.private.json',
      ),
      JSON.stringify({ split: 'dev', samples: [{ caseId: 'cp-02' }] }),
    );
    const unlabelledPacket = path.join(
      priorDev,
      'judge/validation-packets/unlabelled',
    );
    const labelledPacket = path.join(
      priorDev,
      'judge/validation-packets/labelled',
    );
    fs.mkdirSync(unlabelledPacket, { recursive: true });
    fs.mkdirSync(labelledPacket, { recursive: true });
    fs.writeFileSync(
      path.join(unlabelledPacket, 'samples.jsonl'),
      JSON.stringify({ caseId: 'cp-04' }) + '\n',
    );
    fs.writeFileSync(
      path.join(labelledPacket, 'samples.jsonl'),
      JSON.stringify({ caseId: 'cp-05' }) + '\n',
    );
    fs.writeFileSync(path.join(labelledPacket, 'human-labels.jsonl'), '{}\n');
    fs.writeFileSync(
      path.join(
        holdout,
        'judge',
        'executions',
        'execution-1',
        'report.private.json',
      ),
      'holdout report content must not be opened',
    );
    const result = collectPreviouslyUsedCaseIds(source, []);
    expect([...result.usedCaseIds].sort()).toEqual(['cp-02', 'cp-05']);
    expect(result.sources).toEqual([
      { runId: 'prior-dev', uniquePreviouslyUsedCases: 2 },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('fails closed when a prior dev Judge report cannot provide case IDs', () => {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), 'judge-validation-history-invalid-'),
  );
  const run = path.join(root, 'prior-dev');
  const reportFile = path.join(
    run,
    'judge/executions/execution-1/report.private.json',
  );
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(
    path.join(run, 'summary.json'),
    JSON.stringify({ split: 'dev' }),
  );
  fs.writeFileSync(
    path.join(run, 'run-metadata.json'),
    JSON.stringify({ split: 'dev' }),
  );
  fs.writeFileSync(reportFile, JSON.stringify({ split: 'dev' }));
  try {
    expect(() => collectPreviouslyUsedCaseIds(run, [])).toThrow(
      'judge_validation_history_samples_missing',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('legacy batch requires a fresh preflight before reading inputs or importing credentials', async () => {
  const { runJudgeCalibrationBatch } =
    await import('../benchmarks/scripts/judge-calibration-batch.js');
  expect(() =>
    runJudgeCalibrationBatch([
      '--diagnostic-run',
      'nonexistent',
      '--diagnostic-samples',
      'nonexistent',
      '--diagnostic-labels',
      'nonexistent',
      '--diagnostic-prior-report',
      'nonexistent',
    ]),
  ).toThrow('judge_batch_option_required:--fresh-preflight');
});
