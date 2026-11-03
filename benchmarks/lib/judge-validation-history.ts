import fs from 'node:fs';
import path from 'node:path';

function readRunSplit(runDirectory: string): 'dev' | 'holdout' {
  const file = path.join(runDirectory, 'run-metadata.json');
  if (!fs.existsSync(file))
    throw new Error('judge_validation_run_split_unclassified');
  const metadata = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    split?: unknown;
  };
  if (metadata.split === 'dev' || metadata.split === 'holdout')
    return metadata.split;
  throw new Error('judge_validation_run_split_unclassified');
}

function collectJudgeDirectoryCaseIds(
  judgeDirectory: string,
  excludedPacketDirectory?: string,
) {
  const caseIds = new Set<string>();
  const executions = path.join(judgeDirectory, 'executions');
  if (fs.existsSync(executions))
    for (const executionId of fs.readdirSync(executions)) {
      const reportFile = path.join(
        executions,
        executionId,
        'report.private.json',
      );
      if (!fs.existsSync(reportFile)) continue;
      const report = JSON.parse(fs.readFileSync(reportFile, 'utf8')) as {
        split?: unknown;
        samples?: Array<{ caseId?: unknown }>;
      };
      if (report.split !== 'dev')
        throw new Error('judge_validation_non_dev_history_rejected');
      if (!Array.isArray(report.samples) || report.samples.length === 0)
        throw new Error('judge_validation_history_samples_missing');
      for (const sample of report.samples) {
        if (typeof sample?.caseId !== 'string')
          throw new Error('judge_validation_history_case_id_missing');
        caseIds.add(sample.caseId);
      }
    }
  for (const entry of fs.readdirSync(judgeDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const isManual = entry.name.startsWith('manual-calibration.');
    const isValidationPacket = entry.name.startsWith('validation-packets');
    if (!isManual && !isValidationPacket) continue;
    const packetRoot = path.join(judgeDirectory, entry.name);
    const packetDirectories = isValidationPacket
      ? fs
          .readdirSync(packetRoot, { withFileTypes: true })
          .filter((child) => child.isDirectory())
          .map((child) => path.join(packetRoot, child.name))
      : [packetRoot];
    for (const packetDirectory of packetDirectories) {
      if (
        excludedPacketDirectory &&
        path.resolve(packetDirectory) === path.resolve(excludedPacketDirectory)
      )
        continue;
      if (
        isValidationPacket &&
        !fs.existsSync(path.join(packetDirectory, 'human-labels.jsonl'))
      )
        continue;
      const samplesFile = path.join(packetDirectory, 'samples.jsonl');
      if (!fs.existsSync(samplesFile)) continue;
      for (const line of fs
        .readFileSync(samplesFile, 'utf8')
        .split('\n')
        .filter(Boolean)) {
        const sample = JSON.parse(line) as Record<string, unknown>;
        if (typeof sample.caseId !== 'string')
          throw new Error('judge_validation_manual_case_id_missing');
        caseIds.add(sample.caseId);
      }
    }
  }
  return caseIds;
}

export function collectPreviouslyUsedCaseIds(
  sourceRunDirectory: string,
  explicitRuns: string[] = [],
  excludedPacketDirectory?: string,
) {
  if (readRunSplit(sourceRunDirectory) !== 'dev')
    throw new Error('judge_validation_dev_run_required');
  const resultsRoot = path.dirname(sourceRunDirectory);
  const runDirectories = new Set<string>([sourceRunDirectory, ...explicitRuns]);
  // Only inspect run metadata to classify other runs; holdout artifacts are
  // never opened or counted.
  if (fs.existsSync(resultsRoot))
    for (const entry of fs.readdirSync(resultsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const runDirectory = path.join(resultsRoot, entry.name);
      if (!fs.existsSync(path.join(runDirectory, 'judge'))) continue;
      if (readRunSplit(runDirectory) === 'dev')
        runDirectories.add(runDirectory);
    }
  const usedCaseIds = new Set<string>();
  const sources: Array<{ runId: string; uniquePreviouslyUsedCases: number }> =
    [];
  for (const runDirectory of runDirectories) {
    if (path.resolve(runDirectory) !== path.resolve(sourceRunDirectory))
      if (readRunSplit(runDirectory) !== 'dev')
        throw new Error('judge_validation_dev_run_required');
    const judgeDirectory = path.join(runDirectory, 'judge');
    if (!fs.existsSync(judgeDirectory)) continue;
    const ids = collectJudgeDirectoryCaseIds(
      judgeDirectory,
      path.resolve(runDirectory) === path.resolve(sourceRunDirectory)
        ? excludedPacketDirectory
        : undefined,
    );
    ids.forEach((id) => usedCaseIds.add(id));
    if (ids.size)
      sources.push({
        runId: path.basename(runDirectory),
        uniquePreviouslyUsedCases: ids.size,
      });
  }
  return { usedCaseIds, sources };
}
