import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { hash } from './contracts.js';
import { loadBusinessCases, parseFixtureVariant } from './cases.js';
import { loadDomainRubric } from './layered-rubrics.js';
import { reassessPromptfoo } from './reassess-promptfoo.js';
import { rawExecutionIdentity, readJson } from './behavior-execution.js';
export type ExecutionSource =
  | 'real_provider'
  | 'local_fake_model'
  | 'synthetic_fixture';
export function candidateIdentity(candidate: Record<string, unknown>) {
  const { alias, model, baseUrl, billingRegion, gatewayDeclared, gateway } =
    candidate;
  return hash({
    alias,
    model,
    baseUrl,
    billingRegion: billingRegion ?? null,
    gatewayDeclared: gatewayDeclared ?? gateway,
    gateway,
  });
}
export function readBehaviorRun(directory: string, source: ExecutionSource) {
  if (
    !['real_provider', 'local_fake_model', 'synthetic_fixture'].includes(source)
  )
    throw new Error('behavior_source_invalid');
  directory = fs.realpathSync(directory);
  const metadata = readJson(path.join(directory, 'run-metadata.json'));
  if (metadata.split !== 'dev') throw new Error('behavior_dev_only');
  const candidates = readJson(path.join(directory, 'candidates.json')) as Array<
    Record<string, any>
  >;
  if (candidates.length !== 1)
    throw new Error('behavior_single_candidate_required');
  const local = candidates.every((candidate) =>
    ['127.0.0.1', 'localhost', 'host.docker.internal'].includes(
      new URL(candidate.baseUrl).hostname,
    ),
  );
  if (
    source === 'local_fake_model' &&
    (!local ||
      metadata.selftest !== true ||
      metadata.stage !== 'offline-selftest')
  )
    throw new Error('behavior_fake_source_unverified');
  if (
    source === 'synthetic_fixture' &&
    metadata.executionSource !== 'synthetic_fixture'
  )
    throw new Error('behavior_synthetic_source_unverified');
  if (
    source === 'real_provider' &&
    (local ||
      metadata.selftest ||
      metadata.executionSource === 'synthetic_fixture' ||
      candidates.some((candidate) =>
        /synthetic|selftest/i.test(candidate.model),
      ))
  )
    throw new Error('behavior_real_source_unverified');
  const preflight = readJson(path.join(directory, 'preflight.json'));
  if (!preflight.imageHash || !preflight.runtimeSourceHash)
    throw new Error('behavior_runtime_manifest_missing');
  const assessment = reassessPromptfoo(directory, { persist: false });
  const profile = parse(
    fs.readFileSync(path.join(directory, 'profile.used.yaml'), 'utf8'),
  ) as Record<string, any>;
  const used = readJson(path.join(directory, 'cases.used.json'));
  if (used.some((test: any) => test.split !== 'dev'))
    throw new Error('behavior_dev_case_required');
  return {
    directory,
    metadata,
    candidate: candidates[0],
    candidateHash: candidateIdentity(candidates[0]),
    assessment,
    profile,
    profileHash: hash(profile),
    used,
    preflight,
  };
}
export function evaluationContract(caseIds: string[], revision: string) {
  const all = loadBusinessCases('dev');
  return {
    revision,
    cases: Object.fromEntries(
      caseIds.map((id) => {
        const test = all.find((row) => row.id === id);
        if (!test) throw new Error('behavior_case_missing');
        return [
          id,
          {
            caseHash: hash(test),
            fixtureHash: hash(parseFixtureVariant(test.fixture_variant)),
            rubricHash: hash(loadDomainRubric(test.category)),
            category: test.category,
          },
        ];
      }),
    ),
  };
}
export function runSnapshot(run: ReturnType<typeof readBehaviorRun>) {
  return {
    assessmentHash: hash(run.assessment),
    sourceHashes: run.assessment.sourceHashes,
    identities: run.assessment.results.map((row: any) =>
      rawExecutionIdentity(run.directory, row.executionIndex),
    ),
    preflightHash: hash(run.preflight),
    profileHash: run.profileHash,
    candidateHash: run.candidateHash,
  };
}
export function profileChanges(
  before: Record<string, any>,
  after: Record<string, any>,
) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => hash(before[key] ?? null) !== hash(after[key] ?? null))
    .sort();
}
