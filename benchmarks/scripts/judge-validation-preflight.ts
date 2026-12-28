import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  buildJudgeValidationPreflightBinding,
  countNaturalFailuresFromIndependentAssessment,
  selectFreshUniqueCases,
} from '../lib/judge-validation.js';
import { readBlindSampleSet } from './judge.js';
import { selectCalibrationSamples } from '../lib/judge.js';
import { collectPreviouslyUsedCaseIds } from '../lib/judge-validation-history.js';
export { collectPreviouslyUsedCaseIds } from '../lib/judge-validation-history.js';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const benchmarkDirectory = path.join(repository, 'benchmarks');

function writeImmutable(file: string, content: string) {
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file, 'utf8') !== content)
      throw new Error('judge_validation_packet_immutable_conflict');
    return;
  }
  fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' });
}

function parseFlag(args: string[], flag: string, fallback?: string) {
  const index = args.indexOf(flag);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith('--'))
    throw new Error(`${flag.replaceAll('-', '_').slice(2)}_value_required`);
  return value;
}

function parseRepeatedFlag(args: string[], flag: string) {
  const values: string[] = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] !== flag) continue;
    const value = args[index + 1];
    if (!value || value.startsWith('--'))
      throw new Error(`${flag.replaceAll('-', '_').slice(2)}_value_required`);
    values.push(path.resolve(value));
  }
  return values;
}

export function prepareJudgeValidationPreflight(args = process.argv.slice(2)) {
  const runDirectory = path.resolve(parseFlag(args, '--run-dir') ?? '');
  if (!fs.existsSync(runDirectory))
    throw new Error('judge_validation_run_directory_missing');
  const requestedSamples = Number(parseFlag(args, '--samples', '20'));
  const maximumSyntheticFraction = Number(
    parseFlag(args, '--max-synthetic-fraction', '0.30'),
  );
  const minimumContentFailureFraction = Number(
    parseFlag(args, '--min-content-failure-fraction', '0.30'),
  );
  const minimumNaturalContentFailures = Number(
    parseFlag(args, '--min-natural-content-failures', '1'),
  );
  const explicitRuns = parseRepeatedFlag(args, '--exclude-cases-from');
  const sampleSet = readBlindSampleSet(runDirectory, {
    allowHistoricalCaseContract: true,
  });
  const { usedCaseIds, sources } = collectPreviouslyUsedCaseIds(
    runDirectory,
    explicitRuns,
  );
  const currentSamples = sampleSet.samples.filter(
    (sample) => sample.contractStatus === 'current',
  );
  const freshSamples = selectFreshUniqueCases(currentSamples, usedCaseIds);
  const selectedSamples = selectCalibrationSamples(
    freshSamples,
    requestedSamples,
    path.basename(runDirectory),
  );
  const failureCounts = countNaturalFailuresFromIndependentAssessment(
    selectedSamples,
    sampleSet.independentAssessment.results,
  );
  const freshNaturalContentFailures =
    failureCounts.currentContractNaturalFailures;
  const syntheticFailureCount = selectedSamples.filter(
    (sample) => sample.synthetic === true && sample.businessPass === false,
  ).length;
  const samplesContent = selectedSamples.length
    ? selectedSamples.map((sample) => JSON.stringify(sample)).join('\n') + '\n'
    : '';
  const sampleFileHash = createHash('sha256')
    .update(samplesContent)
    .digest('hex');
  const binding = buildJudgeValidationPreflightBinding({
    runId: path.basename(runDirectory),
    samples: selectedSamples,
    independentRunValid: !sampleSet.independentAssessment.invalidRun,
    sampleFileHash,
    priorUsedCaseIds: usedCaseIds,
    requestedSamples,
    maximumSyntheticFraction,
    minimumContentFailureFraction,
    minimumNaturalContentFailures,
    naturalFailureCount: freshNaturalContentFailures,
    syntheticFailureCount,
    archivedContractFailureCount:
      sampleSet.selection.archivedContractFailures +
      failureCounts.archivedContractFailures,
    independentReassessmentRevision:
      sampleSet.independentAssessment.reassessmentRevision,
    independentSourceHashes: sampleSet.independentAssessment.sourceHashes,
  });
  const judgeDirectory = path.join(runDirectory, 'judge');
  fs.mkdirSync(judgeDirectory, { recursive: true, mode: 0o700 });
  const packetDirectory = path.join(
    judgeDirectory,
    'validation-packets',
    binding.preflightHash.slice(0, 16),
  );
  fs.mkdirSync(packetDirectory, { recursive: true, mode: 0o700 });
  const samplesFile = path.join(packetDirectory, 'samples.jsonl');
  writeImmutable(samplesFile, samplesContent);
  const output = path.join(packetDirectory, 'preflight.private.json');
  const manifestFile = path.join(packetDirectory, 'manifest.private.json');
  const report = {
    ...binding,
    split: 'dev',
    candidateIdentityIncluded: false,
    realModelCalls: 0,
    judgeCalls: 0,
    holdoutCasesRead: false,
    holdoutRunsStarted: 0,
    priorJudgeCaseCount: usedCaseIds.size,
    priorJudgeArtifactSources: sources,
    eligibleAttempts: sampleSet.selection.qualityEligibleAttempts,
    sourceSelection: sampleSet.selection,
    samplesFile: path.relative(runDirectory, samplesFile),
  };
  const reportContent = JSON.stringify(report, null, 2) + '\n';
  writeImmutable(output, reportContent);
  const preflightFileHash = createHash('sha256')
    .update(fs.readFileSync(output))
    .digest('hex');
  const packetManifest = {
    runId: path.basename(runDirectory),
    split: 'dev',
    samplesFile: path.relative(runDirectory, samplesFile),
    sampleListHash: binding.sampleListHash,
    sampleFileHash,
    sampleIds: binding.sampleIds,
    caseIds: binding.caseIds,
    preflightHash: binding.preflightHash,
    preflightFileHash,
    candidateIdentityIncluded: false,
    judgeScoresIncluded: false,
    judgeReasonsIncluded: false,
  };
  writeImmutable(manifestFile, JSON.stringify(packetManifest, null, 2) + '\n');
  process.stdout.write(
    JSON.stringify({
      stage: report.ready
        ? 'judge_validation_ready'
        : 'judge_validation_diagnostic_only',
      runId: report.runId,
      ready: report.ready,
      reasons: report.reasons,
      requestedSamples: report.requestedSamples,
      sampleCount: selectedSamples.length,
      sampleListHash: report.sampleListHash,
      independentReassessmentRevision: report.independentReassessmentRevision,
      naturalFailureCount: report.naturalFailureCount,
      syntheticFailureCount: report.syntheticFailureCount,
      freshUseCases: report.freshUseCases,
      samplesFile: path.relative(runDirectory, samplesFile),
      preflightFile: path.relative(runDirectory, output),
      preflightHash: report.preflightHash,
      realModelCalls: 0,
      judgeCalls: 0,
      holdoutCasesRead: false,
      holdoutRunsStarted: 0,
    }) + '\n',
  );
  return report;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  try {
    prepareJudgeValidationPreflight();
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'judge_validation_preflight_failed';
    process.stderr.write(`validation preflight blocked: ${message}\n`);
    process.exitCode = 2;
  }
