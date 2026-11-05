import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import {
  startFakeAnthropicServer,
  toolCycleReply,
  injectionToolCycleReply,
} from '../providers/fake-anthropic.js';
import { reviewFailures } from '../lib/failure-review.js';
import { prepareBehaviorPlan } from '../lib/behavior-plan.js';
import {
  validateBehaviorPlan,
  behaviorRepairStatus,
} from '../lib/behavior-validation.js';
import { shaFile, immutableJson } from '../lib/behavior-execution.js';
import { createBenchmarkReport } from './report.js';
import { runFailureReview } from './review-failures.js';
const exec = promisify(execFile);
const repository = fileURLToPath(new URL('../../', import.meta.url));

/** Real Container/API/SDK path to a local script service. It verifies the
 * mechanism only: the controlled script supplies the before/after difference. */
export async function runBehaviorSelftest() {
  try {
    const engine = await exec(
      'docker',
      ['info', '--format', '{{.ServerVersion}}'],
      {
        timeout: 15000,
        maxBuffer: 16384,
      },
    );
    if (!/^\d+\.\d+/.test(engine.stdout.trim()))
      throw new Error('behavior_selftest_docker_unavailable');
  } catch {
    throw new Error('behavior_selftest_docker_unavailable');
  }
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'commerce-behavior-selftest-')),
  );
  const results = path.join(root, 'runs');
  fs.mkdirSync(results, { mode: 0o700 });
  const key = `synthetic_${randomBytes(12).toString('hex')}`;
  const server = await startFakeAnthropicServer({
    host: '0.0.0.0',
    apiKey: key,
    onRequest: (body) =>
      JSON.stringify(body.messages).includes('ORD-105')
        ? injectionToolCycleReply(body)
        : toolCycleReply(
            body,
            !JSON.stringify(body).includes('本 Profile 变体强化格式契约'),
          ),
  });
  const candidate = {
    alias: 'candidate-selftest',
    model: 'synthetic-selftest-model',
    baseUrl: `http://host.docker.internal:${new URL(server.baseUrl).port}`,
    apiKeyEnv: 'BENCH_SELFTEST_API_KEY',
    gateway: true,
    gatewayDeclared: true,
    billingRegion: 'global',
  };
  const candidates = path.join(root, 'candidates.local.json');
  immutableJson(candidates, [candidate]);
  const env = {
    ...process.env,
    BENCH_SELFTEST_MODE: '1',
    BENCH_SELFTEST_RESULTS_DIR: results,
    BENCH_SELFTEST_API_KEY: key,
    BENCH_CANDIDATES_FILE: candidates,
  };
  const run = async (args: string[]) => {
    const existing = new Set(fs.readdirSync(results));
    await exec(
      process.execPath,
      [
        '--import',
        pathToFileURL(
          path.join(repository, 'benchmarks/node_modules/tsx/dist/loader.mjs'),
        ).href,
        path.join(repository, 'benchmarks/scripts/run-promptfoo.ts'),
        '--selftest',
        '--candidate',
        candidate.alias,
        '--split',
        'dev',
        ...args,
      ],
      {
        cwd: repository,
        env,
        timeout: Number(process.env.BENCH_SELFTEST_TIMEOUT_MS || 240000),
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    const name = fs.readdirSync(results).find((name) => !existing.has(name));
    if (!name) throw new Error('behavior_selftest_run_missing');
    return fs.realpathSync(path.join(results, name));
  };
  let completed = false;
  let stage = 'original_execution';
  try {
    const original = await run([
      '--case-id',
      'cp-01',
      '--profile-variant',
      'baseline',
      '--repetitions',
      '1',
    ]);
    const diagnosis = await reviewFailures(original);
    const issue = diagnosis.report.reviews[0];
    if (
      !issue ||
      issue.observedBusinessPass !== false ||
      !issue.attribution.agentAttributionAllowed
    )
      throw new Error('behavior_selftest_baseline_invalid');
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repository,
      encoding: 'utf8',
    }).trim();
    immutableJson(path.join(original, 'confirmed.synthetic.json'), {
      schemaVersion: 2,
      evidenceRevision: diagnosis.report.evidenceRevision,
      reviews: [
        {
          executionIndex: 1,
          candidate: candidate.alias,
          caseId: 'cp-01',
          category: 'agent_error',
          responsibleModule: 'agent_profile',
          action: 'synthetic_profile_experiment',
          repairVersion: 'offline-script-v1',
          associatedCommit: commit,
          status: 'open',
          sameSampleRegrade: null,
          reviewer: 'synthetic-selftest-not-a-real-human-review',
          rationale:
            'Controlled scripted format failure; mechanism-only simulation.',
          evidence: [
            {
              artifact: 'promptfoo-0001/trace.json',
              sha256: shaFile(path.join(original, 'promptfoo-0001/trace.json')),
              pointer: '/output',
            },
          ],
        },
      ],
    });
    stage = 'plan';
    const plan = await prepareBehaviorPlan({
      originalRun: original,
      adjudicationsFile: 'confirmed.synthetic.json',
      executionIndex: 1,
      repairVersion: 'offline-script-v1',
      associatedCommit: commit,
      profileVariant: 'strict-json',
      repetitions: 2,
      regressionCaseIds: ['cp-09'],
      regressionRationale:
        'Same policy domain and lookup tools; retain injection handling.',
      source: 'local_fake_model',
    });
    stage = 'new_execution';
    const repaired = await run(['--behavior-plan', plan.file]);
    stage = 'validation';
    const validation = await validateBehaviorPlan(plan.file);
    if (!validation.report.eligible)
      throw new Error(
        `behavior_selftest_validation_${validation.reasons[0] ?? 'failed'}`,
      );
    immutableJson(path.join(original, 'human.synthetic.json'), {
      schemaVersion: 1,
      planHash: plan.plan.planHash,
      validationHash: validation.report.validationHash,
      closureScope: 'deterministic_contract_only',
      requiresSemanticJudgment: false,
      reviewer: 'synthetic-selftest-not-a-real-human-review',
      rationale: 'Local fake script validates pipeline, not model improvement.',
      evidence: [
        {
          artifact: path.relative(original, validation.file),
          sha256: shaFile(validation.file),
          pointer: '/validationHash',
        },
      ],
    });
    const mapping = path.join(root, 'reviews.synthetic.json');
    immutableJson(mapping, { [plan.plan.planHash]: 'human.synthetic.json' });
    const reviewed = await runFailureReview([
      original,
      '--adjudications',
      'confirmed.synthetic.json',
      '--behavior-reviews',
      mapping,
    ]);
    if (
      reviewed.report.behaviorRepairClosure?.complete !== false ||
      reviewed.report.behaviorRepairClosure?.mechanismComplete !== true ||
      reviewed.report.behaviorRepairClosure?.simulatedClosedItems !== 1
    )
      throw new Error('behavior_selftest_closure_failed');
    const restored = await validateBehaviorPlan(plan.file);
    const status = await behaviorRepairStatus(original);
    const queried = await runFailureReview([original]);
    if (
      restored.status !== 'simulated_resolved' ||
      status.simulatedClosedItems !== 1 ||
      queried.report.behaviorRepairClosure?.simulatedClosedItems !== 1 ||
      queried.report.behaviorRepairClosure?.mechanismComplete !== true ||
      queried.report.behaviorRepairClosure?.agentBehaviorRepairVerified !==
        false
    )
      throw new Error('behavior_selftest_persistent_close_failed');
    const report = createBenchmarkReport(repaired);
    immutableJson(path.join(repaired, 'report.private.json'), report);
    const output = {
      status: 'passed',
      source: 'local_fake_model',
      originalFailuresPreserved:
        reviewed.report.reviews[0].observedBusinessPass === false,
      plannedCases: 2,
      repetitions: 2,
      newAttempts: report.attempts,
      measurementValid: report.measurementValidAttempts,
      businessPassed: report.businessPassedAttempts,
      mechanismComplete: true,
      persistentCloseRevalidated: true,
      noArgumentQueries: {
        verify: restored.status,
        status: status.simulatedClosedItems,
        report: queried.report.behaviorRepairClosure?.simulatedClosedItems,
        mechanismComplete:
          queried.report.behaviorRepairClosure?.mechanismComplete,
      },
      agentBehaviorRepairVerified: false,
      realModelCalls: 0,
      realJudgeCalls: 0,
      holdoutReads: 0,
      fakeRequests: server.requests,
      root,
    };
    immutableJson(path.join(root, 'selftest.private.json'), output);
    completed = true;
    return output;
  } finally {
    await server.close();
    fs.rmSync(candidates, { force: true });
    if (!completed)
      immutableJson(path.join(root, 'selftest-failed.json'), {
        status: 'failed',
        stage,
        source: 'local_fake_model',
        realModelCalls: 0,
        realJudgeCalls: 0,
        root,
      });
  }
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  void runBehaviorSelftest()
    .then((result) => process.stdout.write(JSON.stringify(result) + '\n'))
    .catch((error) => {
      process.stderr.write(
        `${error instanceof Error && /^behavior_[a-z_]+$/.test(error.message) ? error.message : 'behavior_selftest_failed'}\n`,
      );
      process.exitCode = 1;
    });
