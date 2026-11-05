import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, expect, test, vi } from 'vitest';
import { behaviorRunFixture } from './helpers/behavior-run-fixture.js';
import { reviewFailures } from '../benchmarks/lib/failure-review.js';
import {
  prepareBehaviorPlan,
  startBehaviorExecution,
} from '../benchmarks/lib/behavior-plan.js';
import { loadBusinessCases } from '../benchmarks/lib/cases.js';
import { loadProfileVariant } from '../benchmarks/lib/profile-variants.js';
import { runtimeSourceHash } from '../benchmarks/lib/attempt.js';
import { parseCandidates } from '../benchmarks/lib/contracts.js';
import { shaFile } from '../benchmarks/lib/behavior-execution.js';
const controller = vi.hoisted(() => ({
  startService: vi.fn(async (_options: { image: string }) => {
    throw new Error('synthetic_interruption');
  }),
}));
vi.mock('../benchmarks/lib/service.js', async (original) => ({
  ...(await original<typeof import('../benchmarks/lib/service.js')>()),
  startService: controller.startService,
}));
const roots: string[] = [];
const oldEnv = { ...process.env };
afterEach(() => {
  roots
    .splice(0)
    .forEach((root) => fs.rmSync(root, { recursive: true, force: true }));
  for (const k of [
    'BENCH_RUN_DIRECTORY',
    'BENCH_PINNED_IMAGE',
    'BENCH_RUNTIME_SOURCE_HASH',
    'BENCH_TIMEOUT_MS',
  ]) {
    if (oldEnv[k] === undefined) delete process.env[k];
    else process.env[k] = oldEnv[k];
  }
  controller.startService.mockClear();
  vi.resetModules();
});
const imageA = `sha256:${'a'.repeat(64)}`,
  imageB = `sha256:${'b'.repeat(64)}`;
async function scenario() {
  const original = await behaviorRunFixture(['pc-07'], 1, 'baseline', [
    'pc-07:1',
  ]);
  roots.push(original.root);
  const candidates = parseCandidates([original.candidate]);
  original.write('candidates.json', candidates);
  original.write('preflight.json', {
    imageHash: imageA,
    runtimeSourceHash: runtimeSourceHash(process.cwd()),
  });
  const diagnosis = await reviewFailures(original.root);
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  original.write('confirmed.json', {
    schemaVersion: 2,
    evidenceRevision: diagnosis.report.evidenceRevision,
    reviews: [
      {
        executionIndex: 1,
        candidate: candidates[0].alias,
        caseId: 'pc-07',
        category: 'agent_error',
        responsibleModule: 'agent_profile',
        action: 'adjust_profile',
        repairVersion: 'provider-test',
        associatedCommit: commit,
        status: 'open',
        sameSampleRegrade: null,
        reviewer: 'synthetic',
        rationale: 'Synthetic provider boundary test.',
        evidence: [
          {
            artifact: 'promptfoo-0001/trace.json',
            sha256: shaFile(
              path.join(original.root, 'promptfoo-0001/trace.json'),
            ),
            pointer: '/output',
          },
        ],
      },
    ],
  });
  const plan = await prepareBehaviorPlan({
    originalRun: original.root,
    adjudicationsFile: 'confirmed.json',
    executionIndex: 1,
    repairVersion: 'provider-test',
    associatedCommit: commit,
    profileVariant: 'strict-json',
    repetitions: 1,
    regressionCaseIds: ['pc-08'],
    regressionRationale: 'Same product domain.',
    source: 'synthetic_fixture',
  });
  const run = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'behavior-provider-')),
  );
  roots.push(run);
  const write = (name: string, value: unknown) =>
    fs.writeFileSync(path.join(run, name), JSON.stringify(value) + '\n');
  write('candidates.json', candidates);
  write(
    'cases.used.json',
    loadBusinessCases('dev').filter((row) =>
      plan.plan.validation.caseIds.includes(row.id),
    ),
  );
  write('run-metadata.json', {
    split: 'dev',
    profileVariant: 'strict-json',
    profileVariants: ['strict-json'],
  });
  const profile = loadProfileVariant('strict-json');
  fs.writeFileSync(
    path.join(run, 'profile.strict-json.used.yaml'),
    profile.profileYaml,
  );
  startBehaviorExecution({
    planFile: plan.file,
    runDirectory: run,
    candidateHash: plan.plan.comparability.candidateHash,
    profileHash: profile.profileHash,
    source: 'synthetic_fixture',
    image: imageA,
  });
  process.env.BENCH_RUN_DIRECTORY = run;
  process.env.BENCH_PINNED_IMAGE = imageA;
  process.env.BENCH_RUNTIME_SOURCE_HASH = runtimeSourceHash(process.cwd());
  const context = {
    vars: {
      candidateAlias: candidates[0].alias,
      caseId: 'pc-07',
      repetition: 1,
      profileVariant: 'strict-json',
      expectedExecutionIndex: 1,
      prompt: (await import('../benchmarks/lib/contracts.js')).renderCasePrompt(
        loadBusinessCases('dev').find((row) => row.id === 'pc-07')!,
      ),
    },
  };
  return { run, plan, context };
}
test('R2 actual provider initialization rejects image B before starting a service planned for A', async () => {
  const { context } = await scenario();
  process.env.BENCH_PINNED_IMAGE = imageB;
  const { default: Provider } =
    await import('../benchmarks/promptfoo/provider.js');
  const result = await new Provider().callApi('', context as never);
  expect(controller.startService).not.toHaveBeenCalled();
  expect(result.metadata?.measurementValid).toBe(false);
});
test('R1 provider restart after output cleanup cannot retry an interrupted slot', async () => {
  const { run, context } = await scenario();
  let Provider = (await import('../benchmarks/promptfoo/provider.js')).default;
  await new Provider().callApi('', context as never);
  expect(controller.startService).toHaveBeenCalledTimes(1);
  const launch = JSON.parse(
    fs.readFileSync(path.join(run, 'behavior-launch.json'), 'utf8'),
  );
  const ledger = path.join(launch.controllerDirectory, 'slots');
  const startFile = fs
    .readdirSync(ledger)
    .find((name) => name.endsWith('.start.json'))!;
  const originalStart = fs.readFileSync(path.join(ledger, startFile));
  expect(
    fs.readdirSync(ledger).filter((name) => name.endsWith('.finish.json')),
  ).toHaveLength(0);
  fs.rmSync(path.join(run, 'promptfoo-0001'), { recursive: true });
  vi.resetModules();
  Provider = (await import('../benchmarks/promptfoo/provider.js')).default;
  const repeated = await new Provider().callApi('', context as never);
  expect(controller.startService).toHaveBeenCalledTimes(1);
  expect(repeated.metadata?.measurementValid).toBe(false);
  expect(fs.readFileSync(path.join(ledger, startFile))).toEqual(originalStart);
  expect(fs.readdirSync(ledger)).toHaveLength(1);
});

test('R2 matching signed image A is the image actually passed to the service executor', async () => {
  const { context } = await scenario();
  const { default: Provider } =
    await import('../benchmarks/promptfoo/provider.js');
  await new Provider().callApi('', context as never);
  expect(controller.startService).toHaveBeenCalledTimes(1);
  expect(controller.startService.mock.calls[0][0].image).toBe(imageA);
});
test('R2 altered output launch mirror cannot override the signed controller image', async () => {
  const { run, context } = await scenario();
  const file = path.join(run, 'behavior-launch.json');
  const launch = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...launch, image: imageB }));
  process.env.BENCH_PINNED_IMAGE = imageB;
  const { default: Provider } =
    await import('../benchmarks/promptfoo/provider.js');
  await new Provider().callApi('', context as never);
  expect(controller.startService).not.toHaveBeenCalled();
});

test('R2 direct bottom-level execution cannot pass a different image around provider validation', async () => {
  const { run, context } = await scenario();
  const { attempt, createAttemptContext } =
    await import('../benchmarks/lib/attempt.js');
  const launch = JSON.parse(
    fs.readFileSync(path.join(run, 'behavior-launch.json'), 'utf8'),
  );
  const candidate = JSON.parse(
    fs.readFileSync(path.join(run, 'candidates.json'), 'utf8'),
  )[0];
  const testCase = loadBusinessCases('dev').find((row) => row.id === 'pc-07')!;
  const profile = loadProfileVariant('strict-json');
  await expect(
    attempt(
      candidate,
      testCase,
      path.join(run, 'direct-entry'),
      [candidate],
      createAttemptContext({
        repository: process.cwd(),
        pinnedImage: imageB,
        timeoutMs: 180000,
        expectedRuntimeSourceHash: runtimeSourceHash(process.cwd()),
        behaviorLaunch: launch,
      }),
      1,
      {
        id: 'strict-json',
        profile: profile.profile,
        definitionHash: profile.definitionHash,
      },
    ),
  ).rejects.toThrow('behavior_actual_image_mismatch');
  expect(controller.startService).not.toHaveBeenCalled();
});

test('R1 removing output launch and metadata cannot downgrade a registered run to ordinary provider execution', async () => {
  const { run, context } = await scenario();
  fs.rmSync(path.join(run, 'behavior-launch.json'));
  fs.rmSync(path.join(run, 'run-metadata.json'));
  const { default: Provider } =
    await import('../benchmarks/promptfoo/provider.js');
  const result = await new Provider().callApi('', context as never);
  expect(controller.startService).not.toHaveBeenCalled();
  expect(result.metadata?.measurementValid).toBe(false);
});

test('R1 direct entry without a behavior context cannot bypass controller registration', async () => {
  const { run } = await scenario();
  const { attempt, createAttemptContext } =
    await import('../benchmarks/lib/attempt.js');
  const candidate = JSON.parse(
    fs.readFileSync(path.join(run, 'candidates.json'), 'utf8'),
  )[0];
  const testCase = loadBusinessCases('dev').find((row) => row.id === 'pc-07')!;
  const profile = loadProfileVariant('strict-json');
  await expect(
    attempt(
      candidate,
      testCase,
      path.join(run, 'direct-ordinary'),
      [candidate],
      createAttemptContext({
        repository: process.cwd(),
        pinnedImage: imageA,
        timeoutMs: 180000,
        expectedRuntimeSourceHash: runtimeSourceHash(process.cwd()),
      }),
      1,
      {
        id: 'strict-json',
        profile: profile.profile,
        definitionHash: profile.definitionHash,
      },
    ),
  ).rejects.toThrow('behavior_launch_missing');
  expect(controller.startService).not.toHaveBeenCalled();
});
