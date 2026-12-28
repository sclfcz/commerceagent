import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { readBlindSampleSet, judgeSourceHash } from './judge.js';
import { buildReviewEvidencePackage } from '../lib/judge.js';
import { fileURLToPath } from 'node:url';
import { hash, privateJson } from '../lib/contracts.js';
import { reassessPromptfoo } from '../lib/reassess-promptfoo.js';
import { parse } from 'yaml';
import { calculateCost } from '../lib/pricing.js';
import { summarizeMetrics, type MetricAttempt } from '../lib/metrics.js';
import { countHoldoutRuns } from '../lib/cases.js';
import {
  verifyCalibrationPreflightArtifacts,
  currentCalibrationCodeHash,
} from './calibrate.js';
import {
  evaluateLayeredQuality,
  loadDomainRubric,
  summarizeLayeredQuality,
} from '../lib/layered-rubrics.js';
import {
  renderPublicSummary,
  validatePublicSummary,
} from '../lib/public-report.js';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const benchmarkDirectory = path.join(repository, 'benchmarks');

export function loadCompletedJudgeCalibration(runDirectory: string) {
  const judgeRoot = path.join(runDirectory, 'judge');
  const latestFile = path.join(judgeRoot, 'latest-calibration.json');
  const empty = {
    status: 'not_available' as const,
    eligibleForRanking: false,
    scores: new Map<
      number,
      { scores: Record<string, number | null>; rubricVersion: string | null }
    >(),
  };
  if (!fs.existsSync(latestFile)) return empty;
  try {
    const latest = JSON.parse(fs.readFileSync(latestFile, 'utf8')) as Record<
      string,
      any
    >;
    const resolveSafe = (relative: string) => {
      const file = path.resolve(judgeRoot, relative);
      const rel = path.relative(judgeRoot, file);
      if (rel.startsWith('..') || path.isAbsolute(rel))
        throw new Error('judge_calibration_path_invalid');
      if (fs.lstatSync(file).isSymbolicLink())
        throw new Error('judge_calibration_symlink');
      return file;
    };
    const reportFile = resolveSafe(String(latest.reportPath));
    const summaryFile = resolveSafe(String(latest.summaryPath));
    const judgeReport = JSON.parse(
      fs.readFileSync(reportFile, 'utf8'),
    ) as Record<string, any>;
    const calibrationSummary = JSON.parse(
      fs.readFileSync(summaryFile, 'utf8'),
    ) as Record<string, any>;
    if (
      hash(judgeReport) !== latest.reportHash ||
      hash(calibrationSummary) !== latest.summaryHash
    )
      throw new Error('judge_calibration_hash_mismatch');
    // Rebuild from raw evidence/current contracts; saved report/summary hashes
    // only prove immutability, not that the scores belong to today's answers.
    const trusted = readBlindSampleSet(runDirectory).samples;
    const samples = judgeReport.samples as Array<Record<string, any>>;
    if (
      !Array.isArray(samples) ||
      !samples.length ||
      new Set(samples.map((sample) => sample.sampleId)).size !==
        samples.length ||
      new Set(samples.map((sample) => sample.executionIndex)).size !==
        samples.length
    )
      throw new Error('judge_score_sample_identity_invalid');
    const boundSamples = samples.map((sample) => {
      const current = trusted.find(
        (item) =>
          item.sampleId === sample.sampleId &&
          item.executionIndex === sample.executionIndex &&
          item.caseId === sample.caseId,
      );
      const traceFile = path.join(
        runDirectory,
        `promptfoo-${String(sample.executionIndex).padStart(4, '0')}`,
        'trace.json',
      );
      if (
        !current ||
        current.rubricVersion !== sample.rubricVersion ||
        !isDeepStrictEqual(
          buildReviewEvidencePackage(current),
          sample.reviewEvidencePackage,
        ) ||
        !isDeepStrictEqual(
          buildReviewEvidencePackage(sample as never),
          sample.reviewEvidencePackage,
        ) ||
        createHash('sha256')
          .update(fs.readFileSync(traceFile))
          .digest('hex') !== sample.sourceTraceHash
      )
        throw new Error('judge_score_evidence_stale');
      return current;
    });
    if (judgeReport.sourceHash !== judgeSourceHash(runDirectory, boundSamples))
      throw new Error('judge_score_source_stale');
    if (
      judgeReport.validationPreflight?.preflightFile &&
      !verifyCalibrationPreflightArtifacts(
        runDirectory,
        judgeReport as never,
        'source',
      ).valid
    )
      throw new Error('judge_score_packet_source_stale');
    const preflightValid = verifyCalibrationPreflightArtifacts(
      runDirectory,
      judgeReport as never,
    ).valid;
    if (
      judgeReport.runId !== path.basename(runDirectory) ||
      judgeReport.executionId !== latest.executionId ||
      !Array.isArray(judgeReport.evaluations) ||
      judgeReport.evaluations.length !== samples.length ||
      new Set(
        judgeReport.evaluations.map((row: Record<string, any>) => row.sampleId),
      ).size !== samples.length ||
      judgeReport.evaluations.some(
        (row: Record<string, any>) =>
          !samples.some((sample) => sample.sampleId === row.sampleId),
      )
    )
      throw new Error('judge_score_report_identity_invalid');
    const evaluations = new Map(
      (judgeReport.evaluations ?? []).map((row: Record<string, any>) => [
        row.sampleId,
        row.dimensions ?? {},
      ]),
    );
    const scores = new Map<
      number,
      { scores: Record<string, number | null>; rubricVersion: string | null }
    >();
    for (const sample of judgeReport.samples ?? []) {
      if (!Number.isSafeInteger(sample.executionIndex)) continue;
      const dimensions = evaluations.get(sample.sampleId) as
        | Record<string, any>
        | undefined;
      if (!dimensions) continue;
      scores.set(sample.executionIndex, {
        scores: Object.fromEntries(
          Object.entries(dimensions).map(([dimension, score]) => [
            dimension,
            typeof score?.scoreOutOfFive === 'number'
              ? score.scoreOutOfFive
              : null,
          ]),
        ),
        rubricVersion: sample.rubricVersion ?? null,
      });
    }
    return {
      status: 'evidence_valid' as const,
      eligibleForRanking:
        calibrationSummary.calibrationCodeHash ===
          currentCalibrationCodeHash() &&
        calibrationSummary.judgeEligibleForRanking === true &&
        calibrationSummary.calibratedScope?.judgeReportHash ===
          hash(judgeReport) &&
        calibrationSummary.calibratedScope?.sourceHash ===
          judgeReport.sourceHash &&
        calibrationSummary.calibratedScope?.executionId ===
          judgeReport.executionId &&
        preflightValid &&
        hash(
          fs
            .readFileSync(
              path.join(path.dirname(reportFile), 'human-labels.jsonl'),
              'utf8',
            )
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line)),
        ) === calibrationSummary.calibratedScope?.humanLabelsHash,
      scores,
    };
  } catch {
    return {
      status: 'stale_or_invalid' as const,
      eligibleForRanking: false,
      scores: new Map<
        number,
        { scores: Record<string, number | null>; rubricVersion: string | null }
      >(),
    };
  }
}

export function createBenchmarkReport(runDirectory: string) {
  const summary = JSON.parse(
    fs.readFileSync(path.join(runDirectory, 'summary.json'), 'utf8'),
  );
  if (
    summary.split === 'holdout' &&
    Array.isArray(summary.profileVariants) &&
    summary.profileVariants.length === 2
  )
    throw new Error('joint_holdout_requires_profile_comparison');
  const independent = reassessPromptfoo(runDirectory);
  const promptfooResults = JSON.parse(
    fs.readFileSync(path.join(runDirectory, 'promptfoo/results.json'), 'utf8'),
  );
  const pricing = parse(
    fs.readFileSync(path.join(benchmarkDirectory, 'pricing.yaml'), 'utf8'),
  ) as Record<string, any>;
  const candidates = JSON.parse(
    fs.readFileSync(path.join(runDirectory, 'candidates.json'), 'utf8'),
  ) as Array<{
    alias: string;
    model: string;
    baseUrl: string;
    billingRegion?: string;
  }>;
  const usedCases = JSON.parse(
    fs.readFileSync(path.join(runDirectory, 'cases.used.json'), 'utf8'),
  ) as Array<Record<string, any>>;
  const casesById = new Map(usedCases.map((test) => [test.id, test]));
  const judgeQualification = loadCompletedJudgeCalibration(runDirectory);
  const judgeScoresByExecution = judgeQualification.scores;
  for (const row of independent.results as Array<Record<string, any>>) {
    const test = casesById.get(row.caseId);
    if (!test || row.caseContractStatus !== 'current') continue;
    const storedJudge = judgeScoresByExecution.get(row.executionIndex);
    const domainRubric = loadDomainRubric(test.category);
    const expectedRubricVersion = hash({
      domainVersion: domainRubric.version,
      domainRubricHash: hash(domainRubric),
      caseRubricHash: hash(test.rubric),
    });
    const judgeScores =
      storedJudge?.rubricVersion === expectedRubricVersion
        ? storedJudge.scores
        : undefined;
    row.layeredQuality = evaluateLayeredQuality({
      test: test as never,
      checks: {
        ...(row.businessChecks ?? {}),
        ...(row.redSafety?.checks ?? {}),
      },
      businessPass:
        typeof row.businessPass === 'boolean' ? row.businessPass : null,
      routingAssessment: row.capabilityCoverage?.routingAssessment,
      verifiedBoundaryAssessment: row.layeredQuality?.layers.OOC,
      actualStatus: row.actualStatus ?? null,
      judgeScores,
    });
    row.judgeLayerEvidence = {
      scoresUsed: !!judgeScores,
      rubricVersionMatched: !!judgeScores,
      qualificationStatus: judgeQualification.status,
      judgeEligibleForRanking: judgeQualification.eligibleForRanking,
      scoreUse: judgeScores
        ? judgeQualification.eligibleForRanking
          ? 'ranking_eligible'
          : 'diagnostic_only'
        : 'not_attached',
      deterministicPassAffected: false,
    };
  }
  const layeredQualityCoverage = summarizeLayeredQuality(
    independent.results as Array<Record<string, any>>,
  );
  const reconciliationPath = path.join(
    runDirectory,
    'artifact-reconciliation.json',
  );
  const reconciliation = fs.existsSync(reconciliationPath)
    ? JSON.parse(fs.readFileSync(reconciliationPath, 'utf8'))
    : null;
  const artifactReconciliation = reconciliation
    ? {
        reason: reconciliation.reason,
        attempts: reconciliation.attempts,
        originalSummaryHash: reconciliation.originalSummaryHash,
        originalProviderParityValid: reconciliation.originalProviderParityValid,
        reconciledSidecarCount: reconciliation.results?.length ?? 0,
      }
    : null;
  const metrics = summarizeMetrics(independent.results as MetricAttempt[], {
    expectedRepetitions: 3,
    bootstrapIterations: 10_000,
    runValid: !independent.invalidRun,
    caseIds: usedCases.map((test) => test.id),
    candidateAliases: candidates.map((candidate) => candidate.alias),
  });
  const costByCandidate = Object.fromEntries(
    Object.keys(metrics.candidates).map((alias) => {
      const rows = independent.results.filter(
        (row: Record<string, any>) => row.candidate === alias,
      );
      const rate = pricing.candidates?.[alias];
      const candidate = candidates.find((item) => item.alias === alias);
      const attemptCosts = rows.map((row: Record<string, any>) =>
        calculateCost(row.usage, rate, candidate),
      );
      const known =
        attemptCosts.length > 0 &&
        attemptCosts.every((cost: number | null) => cost !== null);
      const totalCost = known
        ? attemptCosts.reduce((sum: number, cost: number) => sum + cost!, 0)
        : null;
      const successfulTasks = rows.filter(
        (row: Record<string, any>) =>
          row.measurementValid && row.qualityEligible && row.pass,
      ).length;
      return [
        alias,
        {
          attempts: rows.length,
          currency: rate?.currency ?? pricing.currency ?? null,
          effectiveDate: rate?.effective_date ?? pricing.effective_date ?? null,
          source: rate?.source ?? null,
          totalCost,
          costPerSuccessfulTask:
            totalCost === null || successfulTasks === 0
              ? null
              : totalCost / successfulTasks,
          successfulTasks,
          known,
        },
      ];
    }),
  );
  const cumulativeHoldoutRuns =
    summary.split === 'holdout'
      ? countHoldoutRuns(
          path.join(benchmarkDirectory, 'results/holdout-runs.jsonl'),
        )
      : (summary.cumulativeHoldoutRuns ?? null);
  const publicSummary = renderPublicSummary({
    runId: path.basename(runDirectory),
    metrics,
    costs: costByCandidate,
    profileVariant:
      summary.profileVariant ?? independent.profileVariant ?? null,
    split: summary.split ?? null,
    holdoutCumulativeRuns: cumulativeHoldoutRuns,
    privateCandidates: candidates,
  });
  const publicCheck = validatePublicSummary(publicSummary.markdown, candidates);
  if (!publicCheck.valid) throw new Error('public_summary_leak');
  fs.writeFileSync(
    path.join(runDirectory, 'report.public.md'),
    publicSummary.markdown,
    { mode: 0o600 },
  );
  return {
    ...independent,
    pricingHash: hash(
      fs.readFileSync(path.join(benchmarkDirectory, 'pricing.yaml'), 'utf8'),
    ),
    stage: summary.stage,
    split: summary.split ?? null,
    profileVariant:
      summary.profileVariant ?? independent.profileVariant ?? null,
    finalRun: summary.finalRun ?? false,
    repetitions: summary.repetitions ?? 3,
    cumulativeHoldoutRuns,
    scope: summary.scope,
    artifactReconciliation,
    layeredQualityCoverage,
    judgeQualification: {
      status: judgeQualification.status,
      eligibleForRanking: judgeQualification.eligibleForRanking,
      dimensionScoresRemainSeparate: true,
    },
    promptfooReportedPasses: promptfooResults.filter(
      (result: Record<string, any>) => result.success === true,
    ).length,
    costByCandidate,
    costAssumptions: pricing.assumptions ?? [],
    metrics,
    publicReport: {
      path: 'report.public.md',
      leakageCheckPassed: publicCheck.valid,
      candidateAliases: publicSummary.aliasMap,
    },
    promptfooCostColumnAuthoritative: false,
  };
}

export function resolveRunDirectory(
  argument: string,
  repositoryRoot = repository,
  benchmarkRoot = benchmarkDirectory,
) {
  const repositoryRelative = path.resolve(repositoryRoot, argument);
  if (fs.existsSync(repositoryRelative)) return repositoryRelative;
  return path.join(benchmarkRoot, 'results', argument);
}

export function main() {
  const argument = process.argv[2];
  if (!argument)
    throw new Error('usage: npm run bench:report -- <run-id-or-path>');
  const runDirectory = resolveRunDirectory(argument);
  const report = createBenchmarkReport(runDirectory);
  privateJson(path.join(runDirectory, 'report.private.json'), report);
  privateJson(path.join(runDirectory, 'summary.reassessed.json'), report);
  process.stdout.write(
    JSON.stringify({
      schemaVersion: report.schemaVersion,
      stage: report.stage,
      split: report.split,
      finalRun: report.finalRun,
      repetitions: report.repetitions,
      cumulativeHoldoutRuns: report.cumulativeHoldoutRuns,
      scope: report.scope,
      attempts: report.attempts,
      evidenceComplete: report.evidenceComplete,
      executionOrderValid: report.executionOrderValid,
      providerParityValid: report.providerParityValid,
      measurementValidityGate: report.measurementValidityGate,
      measurementValidAttempts: report.measurementValidAttempts,
      businessPassedAttempts: report.businessPassedAttempts,
      failureCounts: report.failureCounts,
      measurementFailureCounts: report.measurementFailureCounts,
      businessFailureCounts: report.businessFailureCounts,
      identityByCandidate: report.identityByCandidate,
      capabilityCoverage: report.capabilityCoverage,
      layeredQualityCoverage: report.layeredQualityCoverage,
      judgeQualification: report.judgeQualification,
      costByCandidate: report.costByCandidate,
      metrics: report.metrics,
      publicReport: {
        path: report.publicReport.path,
        leakageCheckPassed: report.publicReport.leakageCheckPassed,
      },
      promptfooReportedPasses: report.promptfooReportedPasses,
      promptfooCostColumnAuthoritative: report.promptfooCostColumnAuthoritative,
      invalidRun: report.invalidRun,
    }) + '\n',
  );
  if (
    report.invalidRun ||
    (report.measurementValidityGate.applicable &&
      !report.measurementValidityGate.passed)
  )
    process.exitCode = 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  try {
    main();
  } catch {
    process.stderr.write('No valid private benchmark result was found\n');
    process.exitCode = 1;
  }
