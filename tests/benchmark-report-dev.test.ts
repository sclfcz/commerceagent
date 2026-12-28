import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { hash } from '../benchmarks/lib/contracts.js';
import {
  buildReviewEvidencePackage,
  JUDGE_DIMENSIONS,
} from '../benchmarks/lib/judge.js';
import { buildJudgeValidationPreflightBinding } from '../benchmarks/lib/judge-validation.js';
import { collectPreviouslyUsedCaseIds } from '../benchmarks/lib/judge-validation-history.js';
import { loadDomainRubric } from '../benchmarks/lib/layered-rubrics.js';
import { reassessPromptfoo } from '../benchmarks/lib/reassess-promptfoo.js';
import {
  readBlindSampleSet,
  judgeSourceHash,
  verifyPreflightPacket,
} from '../benchmarks/scripts/judge.js';
import {
  buildHumanLabelTemplate,
  calibrate,
  verifyCalibrationPreflightArtifacts,
} from '../benchmarks/scripts/calibrate.js';
import {
  createBenchmarkReport,
  loadCompletedJudgeCalibration,
} from '../benchmarks/scripts/report.js';

// Exercise real packet/history/calibration/report entry points with temporary
// dev data. Raw reassessment and sample reconstruction have separate tests;
// neither actual holdout definitions nor network providers are loaded here.
vi.mock('../benchmarks/lib/reassess-promptfoo.js', () => ({
  reassessPromptfoo: vi.fn(),
}));
vi.mock('../benchmarks/scripts/judge.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../benchmarks/scripts/judge.js')>()),
  readBlindSampleSet: vi.fn(),
}));
const roots: string[] = [];
afterEach(() => {
  roots
    .splice(0)
    .forEach((root) => fs.rmSync(root, { recursive: true, force: true }));
  vi.clearAllMocks();
});
const sha = (file: string) =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function setup() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'report-dev-'));
  roots.push(parent);
  const root = path.join(parent, 'dev-run');
  const write = (relative: string, data: unknown) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    return file;
  };
  const jsonl = (relative: string, rows: unknown[]) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      rows.map((row) => JSON.stringify(row)).join('\n') + '\n',
    );
    return file;
  };
  const testCase = {
    id: 'dev-synthetic',
    category: 'customer-policy',
    split: 'dev',
    tags: ['normal'],
    prompt: '合成测试问题',
    requested_facts: {},
    fixture_variant: 'synthetic',
    expected: {
      status: 'answered',
      facts: {},
      evidence_required: [],
      evidence_allowed: [],
      forbidden_conclusions: [],
    },
    tools: { required: [], forbidden: [], max_calls: 1 },
    instructions: {},
    rubric: ['合成业务规则'],
  };
  const rubric = loadDomainRubric('customer-policy');
  const sample = {
    sampleId: 'review-synthetic',
    caseId: testCase.id,
    category: 'customer-policy',
    executionIndex: 1,
    contractStatus: 'current' as const,
    businessPass: false,
    question: '最终轮合成问题',
    candidateOutput: '{"status":"answered","answer":"合成回答"}',
    turnHistory: [
      { turnIndex: 1, userMessage: '历史问题', assistantResponse: '历史回答' },
    ],
    toolReturns: [
      {
        turnIndex: 1,
        sequence: 1,
        tool: 'get_order',
        arguments: { id: 'old' },
        returned: { status: 'old' },
        success: true,
        isError: false,
      },
      {
        turnIndex: 2,
        sequence: 2,
        tool: 'get_order',
        arguments: { id: 'current' },
        returned: { error: 'timeout' },
        success: false,
        isError: true,
      },
    ],
    expectedStatus: 'answered',
    expectedFacts: {},
    requiredEvidence: [],
    allowedEvidence: [],
    rubric: ['合成规则'],
    rubricVersion: hash({
      domainVersion: rubric.version,
      domainRubricHash: hash(rubric),
      caseRubricHash: hash(testCase.rubric),
    }),
  };
  const checks = {
    status: true,
    facts: true,
    evidence: true,
    instructions: true,
    forbiddenConclusions: true,
  };
  const row = {
    candidate: 'candidate-private',
    caseId: testCase.id,
    executionIndex: 1,
    repetition: 1,
    caseContractStatus: 'current',
    measurementValid: true,
    qualityEligible: true,
    businessPass: false,
    pass: false,
    businessChecks: checks,
    elapsedMs: 1,
    logicalRunMs: 1,
    usage: null,
    actualStatus: 'answered',
  };
  const independent = {
    split: 'dev',
    invalidRun: false,
    results: [row],
    reassessmentRevision: 'synthetic-revision',
    sourceHashes: { trace: 'synthetic-source' },
    measurementValidityGate: { applicable: true, passed: true, rate: 1 },
  };
  vi.mocked(reassessPromptfoo).mockImplementation(
    () => structuredClone(independent) as never,
  );
  vi.mocked(readBlindSampleSet).mockImplementation(
    () => ({ samples: [structuredClone(sample)] }) as never,
  );
  write('run-metadata.json', { split: 'dev' });
  write('summary.json', { split: 'dev', results: [row] });
  write('cases.used.json', [testCase]);
  write('candidates.json', [
    {
      alias: row.candidate,
      model: 'private-model',
      baseUrl: 'https://gateway.invalid/anthropic',
    },
  ]);
  write('promptfoo/results.json', []);
  write('promptfoo-0001/trace.json', {
    output: sample.candidateOutput,
    turns: [{ output: '历史回答' }, { output: sample.candidateOutput }],
  });
  const packet = 'judge/validation-packets/fresh';
  const samplesFile = jsonl(`${packet}/samples.jsonl`, [sample]);
  const binding = buildJudgeValidationPreflightBinding({
    runId: 'dev-run',
    samples: [sample],
    sampleFileHash: sha(samplesFile),
    priorUsedCaseIds: new Set(),
    independentRunValid: true,
    requestedSamples: 1,
    maximumSyntheticFraction: 0,
    minimumContentFailureFraction: 0,
    minimumNaturalContentFailures: 1,
    naturalFailureCount: 1,
    syntheticFailureCount: 0,
    archivedContractFailureCount: 0,
    independentReassessmentRevision: independent.reassessmentRevision,
    independentSourceHashes: {
      ...independent.sourceHashes,
      independentResultsHash: hash(independent.results),
      summaryFileSha256: sha(path.join(root, 'summary.json')),
    },
  });
  const preflightFile = write(`${packet}/preflight.private.json`, {
    ...binding,
    split: 'dev',
    samplesFile: `${packet}/samples.jsonl`,
  });
  const manifestFile = write(`${packet}/manifest.private.json`, {
    runId: 'dev-run',
    samplesFile: `${packet}/samples.jsonl`,
    sampleFileHash: sha(samplesFile),
    sampleListHash: binding.sampleListHash,
    sampleIds: binding.sampleIds,
    caseIds: binding.caseIds,
    preflightHash: binding.preflightHash,
    preflightFileHash: sha(preflightFile),
    candidateIdentityIncluded: false,
    judgeScoresIncluded: false,
    judgeReasonsIncluded: false,
  });
  const scores = Object.fromEntries(
    JUDGE_DIMENSIONS.map((dimension) => [dimension, 5]),
  );
  const report = {
    runId: 'dev-run',
    split: 'dev',
    executionId: 'judge-synthetic',
    calibrationMode: 'manual_blind_fresh',
    qualificationStatus: 'qualified_calibration_candidate',
    diagnosticOnly: false,
    sourceHash: judgeSourceHash(root, [sample]),
    validationPreflight: {
      verified: true,
      ready: true,
      preflightHash: binding.preflightHash,
      sampleListHash: binding.sampleListHash,
      sampleIds: binding.sampleIds,
      independentSourceHash: binding.independentSourceHash,
      packetDirectory: packet,
      preflightFile: `${packet}/preflight.private.json`,
      samplesFile: `${packet}/samples.jsonl`,
      preflightFileHash: sha(preflightFile),
      sampleFileHash: sha(samplesFile),
      manifestFileHash: sha(manifestFile),
    },
    humanLabelBinding: {} as Record<string, unknown>,
    samples: [
      {
        ...sample,
        reviewEvidencePackage: buildReviewEvidencePackage(sample),
        sourceTraceHash: sha(path.join(root, 'promptfoo-0001/trace.json')),
      },
    ],
    evaluations: [
      {
        sampleId: sample.sampleId,
        dimensions: Object.fromEntries(
          JUDGE_DIMENSIONS.map((dimension) => [
            dimension,
            { scoreOutOfFive: 5, pass: true, reason: 'synthetic' },
          ]),
        ),
      },
    ],
  };
  // Prepare -> independently filled synthetic human labels -> persisted Judge
  // report -> real calibrate -> real report. No real human/calibration claim.
  const prepared = verifyPreflightPacket({
    runDirectory: root,
    preflightFile,
    trustedSamples: [sample],
    independentAssessment: {
      ...independent,
      sourceHashes: binding.independentSourceHashes,
    } as never,
    excludedRuns: [],
  });
  expect(prepared.valid).toBe(true);
  const labels = buildHumanLabelTemplate(report).map((label) => ({
    ...label,
    humanScores: scores,
    annotationProvenance: {
      method: 'manual_blind',
      humanReviewedAll: true,
      confirmationSource: 'synthetic_test',
    },
  }));
  report.humanLabelBinding = {
    confirmedLabelsHash: hash(labels),
    sampleIdsHash: hash(labels.map((label) => label.sampleId).sort()),
    sampleIds: labels.map((label) => label.sampleId),
  };
  jsonl(`${packet}/human-labels.jsonl`, labels);
  const execution = 'judge/executions/judge-synthetic';
  const saveReport = () => {
    const reportFile = write(`${execution}/report.private.json`, report);
    write('judge/latest-completed.json', {
      reportPath: 'executions/judge-synthetic/report.private.json',
      reportHash: hash(report),
    });
    return reportFile;
  };
  const reportFile = saveReport();
  jsonl(`${execution}/human-labels.jsonl`, labels);
  write(`${execution}/results.json`, []);
  return {
    root,
    write,
    sample,
    report,
    reportFile,
    packet,
    saveReport,
    independent,
  };
}

test('dev-only prepare/labels/saved Judge report/calibrate/report does not invalidate its own preflight', () => {
  const { root, report } = setup();
  expect(verifyCalibrationPreflightArtifacts(root, report)).toEqual({
    valid: true,
    reasons: [],
  });
  expect(calibrate(root)).toMatchObject({
    stage: 'calibration_complete',
    judgeEligibleForRanking: false,
  });
  const result = createBenchmarkReport(root);
  expect(result.judgeQualification).toMatchObject({
    status: 'evidence_valid',
    eligibleForRanking: false,
  });
  expect(result.results[0].judgeLayerEvidence).toMatchObject({
    scoresUsed: true,
    scoreUse: 'diagnostic_only',
  });
  expect(result.results[0].layeredQuality.layers.CNT.status).toBe('passed');
});

test('another execution of the same case is not excluded with the current execution', () => {
  const { root, report, write } = setup();
  write('judge/executions/other/report.private.json', {
    ...report,
    executionId: 'other',
  });
  expect(verifyCalibrationPreflightArtifacts(root, report).reasons).toContain(
    'fresh_case_history_changed',
  );
  expect(
    collectPreviouslyUsedCaseIds(root).usedCaseIds.has(
      report.samples[0].caseId,
    ),
  ).toBe(true);
});

test('a changed persisted execution or packet cannot be excluded as the current run', () => {
  const { root, report, write } = setup();
  write('judge/executions/judge-synthetic/report.private.json', {
    ...report,
    sourceHash: 'changed',
  });
  expect(verifyCalibrationPreflightArtifacts(root, report).reasons).toContain(
    'fresh_case_history_changed',
  );
});

test.each([
  'answer',
  'historical_tool',
  'current_tool',
  'rubric',
  'sample_identity',
  'verification_false',
  'packet_replaced',
])('report drops stale Judge scores: %s', (change) => {
  const { root, sample, report, saveReport } = setup();
  calibrate(root);
  if (change === 'answer') sample.candidateOutput = 'replaced answer';
  if (change === 'historical_tool')
    sample.toolReturns[0].returned = { status: 'replaced' };
  if (change === 'current_tool')
    sample.toolReturns[1].returned = { error: 'replaced' };
  if (change === 'rubric') sample.rubricVersion = 'replaced';
  if (change === 'sample_identity') sample.caseId = 'replaced';
  if (change === 'packet_replaced') {
    fs.writeFileSync(
      path.join(root, 'judge/validation-packets/fresh/samples.jsonl'),
      JSON.stringify({ ...sample, candidateOutput: 'replaced packet' }) + '\n',
    );
    expect(
      verifyCalibrationPreflightArtifacts(root, report, 'source').valid,
    ).toBe(false);
  }
  if (change === 'verification_false') {
    report.sourceHash = 'invalid';
    saveReport();
    // An immutable-report hash cannot compensate for invalid source binding.
    const latestFile = path.join(root, 'judge/latest-calibration.json');
    const latest = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
    latest.reportHash = hash(report);
    fs.writeFileSync(latestFile, JSON.stringify(latest));
  }
  const loaded = loadCompletedJudgeCalibration(root);
  expect(loaded).toMatchObject({
    status: 'stale_or_invalid',
    eligibleForRanking: false,
  });
  expect(loaded.scores.size).toBe(0);
  const result = createBenchmarkReport(root);
  expect(result.results[0].judgeLayerEvidence.scoresUsed).toBe(false);
  expect(result.results[0].layeredQuality.layers.CNT.status).toBe(
    'not_evaluable',
  );
});

test('not-ready qualification remains blocked while genuinely bound scores may be diagnostic', () => {
  const { root, report, saveReport } = setup();
  report.qualificationStatus = 'diagnostic_only';
  report.diagnosticOnly = true;
  report.validationPreflight.verified = false;
  report.validationPreflight.ready = false;
  saveReport();
  expect(verifyCalibrationPreflightArtifacts(root, report).valid).toBe(false);
  expect(
    verifyCalibrationPreflightArtifacts(root, report, 'source').valid,
  ).toBe(true);
  expect(calibrate(root).judgeEligibleForRanking).toBe(false);
  expect(
    createBenchmarkReport(root).results[0].judgeLayerEvidence,
  ).toMatchObject({
    scoresUsed: true,
    scoreUse: 'diagnostic_only',
    judgeEligibleForRanking: false,
  });
});

test('a summary from another Judge execution cannot confer ranking eligibility', () => {
  const { root } = setup();
  calibrate(root);
  const latestFile = path.join(root, 'judge/latest-calibration.json');
  const latest = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
  const summaryFile = path.join(root, 'judge', latest.summaryPath);
  const summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
  summary.judgeEligibleForRanking = true;
  summary.calibratedScope.judgeReportHash = 'another-report';
  fs.writeFileSync(summaryFile, JSON.stringify(summary));
  latest.summaryHash = hash(summary);
  fs.writeFileSync(latestFile, JSON.stringify(latest));
  expect(loadCompletedJudgeCalibration(root)).toMatchObject({
    status: 'evidence_valid',
    eligibleForRanking: false,
  });
});

test('R1: current calibration policy invalidates old eligibility while preserving diagnostic scores', async () => {
  const { root, write, sample, report, saveReport, independent, packet } =
    setup();
  const samples = Array.from({ length: 20 }, (_, i) => ({
    ...structuredClone(sample),
    sampleId: `synthetic-${i + 1}`,
    caseId: `dev-synthetic-${i + 1}`,
    executionIndex: i + 1,
  }));
  independent.results = samples.map((s) => ({
    ...independent.results[0],
    executionIndex: s.executionIndex,
    caseId: s.caseId,
  }));
  vi.mocked(readBlindSampleSet).mockImplementation(
    () => ({ samples: structuredClone(samples) }) as never,
  );
  write('summary.json', { split: 'dev', results: independent.results });
  for (const s of samples)
    write(`promptfoo-${String(s.executionIndex).padStart(4, '0')}/trace.json`, {
      output: s.candidateOutput,
      turns: [{ output: '历史回答' }, { output: s.candidateOutput }],
    });
  const samplesFile = path.join(root, packet, 'samples.jsonl');
  fs.writeFileSync(
    samplesFile,
    samples.map((s) => JSON.stringify(s)).join('\n') + '\n',
  );
  const binding = buildJudgeValidationPreflightBinding({
    runId: 'dev-run',
    samples,
    sampleFileHash: sha(samplesFile),
    priorUsedCaseIds: new Set(),
    independentRunValid: true,
    requestedSamples: 20,
    maximumSyntheticFraction: 0,
    minimumContentFailureFraction: 0.3,
    minimumNaturalContentFailures: 1,
    naturalFailureCount: 20,
    syntheticFailureCount: 0,
    archivedContractFailureCount: 0,
    independentReassessmentRevision: independent.reassessmentRevision,
    independentSourceHashes: {
      ...independent.sourceHashes,
      independentResultsHash: hash(independent.results),
      summaryFileSha256: sha(path.join(root, 'summary.json')),
    },
  });
  const preflightFile = write(`${packet}/preflight.private.json`, {
    ...binding,
    split: 'dev',
    samplesFile: `${packet}/samples.jsonl`,
  });
  const manifestFile = write(`${packet}/manifest.private.json`, {
    runId: 'dev-run',
    samplesFile: `${packet}/samples.jsonl`,
    sampleFileHash: sha(samplesFile),
    sampleListHash: binding.sampleListHash,
    sampleIds: binding.sampleIds,
    caseIds: binding.caseIds,
    preflightHash: binding.preflightHash,
    preflightFileHash: sha(preflightFile),
    candidateIdentityIncluded: false,
    judgeScoresIncluded: false,
    judgeReasonsIncluded: false,
  });
  Object.assign(report.validationPreflight, {
    preflightHash: binding.preflightHash,
    sampleListHash: binding.sampleListHash,
    sampleIds: binding.sampleIds,
    independentSourceHash: binding.independentSourceHash,
    preflightFileHash: sha(preflightFile),
    sampleFileHash: sha(samplesFile),
    manifestFileHash: sha(manifestFile),
  });
  report.sourceHash = judgeSourceHash(root, samples);
  report.samples = samples.map((s) => ({
    ...s,
    reviewEvidencePackage: buildReviewEvidencePackage(s),
    sourceTraceHash: sha(
      path.join(
        root,
        `promptfoo-${String(s.executionIndex).padStart(4, '0')}/trace.json`,
      ),
    ),
  }));
  report.evaluations = samples.map((s, i) => ({
    sampleId: s.sampleId,
    dimensions: Object.fromEntries(
      JUDGE_DIMENSIONS.map((d) => [
        d,
        {
          scoreOutOfFive: (i % 5) + 1,
          pass: (i % 5) + 1 >= 4,
          reason: 'synthetic',
        },
      ]),
    ),
  }));
  const labels = buildHumanLabelTemplate(report).map((label, i) => ({
    ...label,
    humanScores: Object.fromEntries(
      JUDGE_DIMENSIONS.map((d) => [d, (i % 5) + 1]),
    ),
    annotationProvenance: {
      method: 'manual_blind',
      humanReviewedAll: true,
      confirmationSource: 'synthetic_test_only',
    },
  }));
  report.humanLabelBinding = {
    confirmedLabelsHash: hash(labels),
    sampleIdsHash: hash(labels.map((l) => l.sampleId).sort()),
    sampleIds: labels.map((l) => l.sampleId),
  };
  for (const p of [
    `${packet}/human-labels.jsonl`,
    'judge/executions/judge-synthetic/human-labels.jsonl',
  ])
    fs.writeFileSync(
      path.join(root, p),
      labels.map((l) => JSON.stringify(l)).join('\n') + '\n',
    );
  saveReport();
  expect(verifyCalibrationPreflightArtifacts(root, report).valid).toBe(true);
  expect(calibrate(root).judgeEligibleForRanking).toBe(true);
  expect(loadCompletedJudgeCalibration(root).eligibleForRanking).toBe(true);
  const snapshot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'calibration-policy-'),
  );
  roots.push(snapshot);
  const scripts = path.join(snapshot, 'benchmarks/scripts');
  fs.mkdirSync(scripts, { recursive: true });
  const repository = fileURLToPath(new URL('../', import.meta.url));
  fs.symlinkSync(
    path.join(repository, 'benchmarks/lib'),
    path.join(snapshot, 'benchmarks/lib'),
  );
  fs.symlinkSync(
    path.join(repository, 'node_modules'),
    path.join(snapshot, 'node_modules'),
  );
  fs.copyFileSync(
    path.join(repository, 'package.json'),
    path.join(snapshot, 'package.json'),
  );
  const policyFile = path.join(repository, 'benchmarks/scripts/calibrate.ts');
  const before = fs.readFileSync(policyFile, 'utf8');
  expect(before).toContain('const enoughSamples = metric.ordinal.n >= 20;');
  fs.writeFileSync(
    path.join(scripts, 'calibrate.ts'),
    before.replace(
      'const enoughSamples = metric.ordinal.n >= 20;',
      'const enoughSamples = metric.ordinal.n >= 21;',
    ),
  );
  let loader = fs.readFileSync(
    path.join(repository, 'benchmarks/scripts/report.ts'),
    'utf8',
  );
  loader = loader.replace(
    "from './judge.js'",
    `from '${pathToFileURL(path.join(repository, 'benchmarks/scripts/judge.ts')).href}'`,
  );
  fs.writeFileSync(path.join(scripts, 'report.ts'), loader);
  const next = await import(
    pathToFileURL(path.join(scripts, 'calibrate.ts')).href
  );
  const nextReport = await import(
    pathToFileURL(path.join(scripts, 'report.ts')).href
  );
  expect(
    next.analyzeHumanLabels(report, labels, {}, hash([]), {
      valid: true,
      reasons: [],
    }).judgeEligibleForRanking,
  ).toBe(false);
  expect(nextReport.loadCompletedJudgeCalibration(root)).toMatchObject({
    status: 'evidence_valid',
    eligibleForRanking: false,
  });
  expect(nextReport.loadCompletedJudgeCalibration(root).scores.size).toBe(20);
  const recalibrated = next.calibrate(root);
  expect(recalibrated.judgeEligibleForRanking).toBe(false);
  const currentSummary = JSON.parse(
    fs.readFileSync(path.join(root, recalibrated.report), 'utf8'),
  );
  expect(currentSummary.calibrationCodeHash).toBe(
    next.currentCalibrationCodeHash(),
  );
  expect(
    currentSummary.calibrationGate.perDimension.completeness,
  ).toMatchObject({ passed: false, status: 'insufficient_valid_samples' });
  expect(
    nextReport.loadCompletedJudgeCalibration(root).eligibleForRanking,
  ).toBe(false);
  expect(fs.readFileSync(policyFile, 'utf8')).toBe(before);
});
