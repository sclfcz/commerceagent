import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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
import Database from 'better-sqlite3';
import { reassessPromptfoo } from '../benchmarks/lib/reassess-promptfoo.js';
import { validateBehaviorPlan } from '../benchmarks/lib/behavior-validation.js';
import { verifySigned } from '../benchmarks/lib/behavior-execution.js';
import { shaFile } from '../benchmarks/lib/behavior-execution.js';
// Only model/service I/O is scripted. Ownership, persistence, controller,
// independent reassessment and provider dispatch use actual implementations.
const controller = vi.hoisted(() => ({
  runtime: null as any,
  preview: null as any,
  observe: null as any,
  fixture: null as any,
  close: vi.fn(async () => {}),
  finishMode: '' as string,
  onFinished: null as (() => void) | null,
  stop: vi.fn(async () => {}),
  startService: vi.fn(async (_options: { image: string }) => {
    throw new Error('synthetic_interruption');
  }),
}));
vi.mock('../benchmarks/lib/service.js', async (original) => ({
  ...(await original<typeof import('../benchmarks/lib/service.js')>()),
  startService: controller.startService,
  stopService: controller.stop,
  bootstrap: () => {
    if (!controller.runtime) throw new Error('synthetic_bootstrap_unavailable');
    return controller.runtime;
  },
  EvalApi: class {
    cookie = '';
    constructor(_url: string) {}
    async request() {
      if (!controller.preview) throw new Error('synthetic_api_unavailable');
      return controller.preview;
    }
  },
}));
vi.mock('../benchmarks/mcp-fixture-server/server.js', async (original) => {
  const actual =
    await original<
      typeof import('../benchmarks/mcp-fixture-server/server.js')
    >();
  return {
    ...actual,
    startFixtureServer: (...args: any[]) =>
      controller.fixture
        ? controller.fixture
        : (actual.startFixtureServer as any)(...args),
  };
});
vi.mock(
  '../benchmarks/providers/commerceagent-provider.js',
  async (original) => ({
    ...(await original<
      typeof import('../benchmarks/providers/commerceagent-provider.js')
    >()),
    observeTurn: () => controller.observe(),
  }),
);
vi.mock('../benchmarks/lib/behavior-execution.js', async (original) => {
  const actual =
    await original<typeof import('../benchmarks/lib/behavior-execution.js')>();
  return {
    ...actual,
    finishBehaviorAttempt: (
      ...args: Parameters<typeof actual.finishBehaviorAttempt>
    ) => {
      if (controller.finishMode === 'before')
        throw new Error('synthetic_finish_before');
      const result = actual.finishBehaviorAttempt(...args);
      controller.onFinished?.();
      if (controller.finishMode === 'after')
        throw new Error('synthetic_finish_after');
      return result;
    },
  };
});
const roots: string[] = [];
const oldEnv = { ...process.env };
afterEach(() => {
  vi.restoreAllMocks();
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
  controller.startService.mockReset().mockImplementation(async () => {
    throw new Error('synthetic_interruption');
  });
  controller.runtime =
    controller.preview =
    controller.observe =
    controller.fixture =
      null;
  controller.finishMode = '';
  controller.onFinished = null;
  controller.close.mockReset().mockImplementation(async () => {});
  controller.stop.mockReset().mockImplementation(async () => {});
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
  expect(
    fs.readdirSync(ledger).filter((n) => n.endsWith('.start.json')),
  ).toHaveLength(1);
  expect(
    fs.readdirSync(ledger).filter((n) => n.endsWith('.interrupted.json')),
  ).toHaveLength(1);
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

async function replayExecution() {
  const golden = await behaviorRunFixture(['pc-07'], 1, 'strict-json');
  roots.push(golden.root);
  const source = path.join(golden.root, 'promptfoo-0001');
  const read = (name: string) =>
    JSON.parse(fs.readFileSync(path.join(source, name), 'utf8'));
  const ledger = fs
    .readFileSync(path.join(source, 'fixture.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const fresh = read('fresh-state.json'),
    context = read('context-evidence.json').actual,
    trace = read('trace.json');
  controller.fixture = {
    port: 12345,
    token: 'synthetic-only',
    ledger: [],
    state: read('fixture-state.json'),
    close: controller.close,
  };
  controller.startService.mockImplementation(async (options: any) => {
    const directory = path.dirname(options.directory);
    for (const name of fs.readdirSync(source))
      if (name !== 'result.json')
        fs.cpSync(path.join(source, name), path.join(directory, name), {
          recursive: true,
        });
    const data = path.join(directory, 'service/data-eval'),
      groupDir = path.join(data, 'groups', fresh.groupFolder);
    fs.mkdirSync(groupDir, { recursive: true });
    const db = new Database(path.join(data, 'db/messages.db'));
    const profile = db.prepare('SELECT * FROM agent_profiles').get() as any;
    db.close();
    profile.runtime_policy = JSON.parse(profile.runtime_policy);
    controller.runtime = {
      ...fresh,
      folder: fresh.groupFolder,
      groupDir,
      profile,
      providerId: profile.model_config_id,
    };
    controller.preview = {
      preview: { skills: context.skills, mcp: context.mcp },
      run_context: context,
    };
    return {
      data,
      baseUrl: 'http://127.0.0.1:1',
      child: {},
      creationEvidence: fresh,
    } as never;
  });
  controller.observe = async () => {
    controller.fixture.ledger.push(...ledger);
    return {
      ...trace,
      trace: trace.tools.flatMap((tool: any) => [
        {
          type: 'tool_use_start',
          toolUseId: tool.id,
          toolName: tool.name,
          runId: trace.runId,
          turnId: trace.turnId,
        },
        {
          type: 'tool_result',
          toolUseId: tool.id,
          toolFailed: tool.failed,
          toolUnavailable: tool.unavailable,
          runId: trace.runId,
          turnId: trace.turnId,
        },
      ]),
      apiRequests: [],
      elapsedMs: 5,
      logicalRunMs: 1,
    };
  };
  return { golden, source };
}
function writeAssessmentInputs(run: string, response: any) {
  const profile = loadProfileVariant('strict-json');
  fs.writeFileSync(path.join(run, 'profile.used.yaml'), profile.profileYaml);
  fs.writeFileSync(
    path.join(run, 'profile.variant.json'),
    JSON.stringify({
      id: profile.id,
      profileHash: profile.profileHash,
      definitionHash: profile.definitionHash,
    }),
  );
  const meta = JSON.parse(
    fs.readFileSync(path.join(run, 'run-metadata.json'), 'utf8'),
  );
  fs.writeFileSync(
    path.join(run, 'run-metadata.json'),
    JSON.stringify({
      ...meta,
      profileHash: profile.profileHash,
      profileDefinitionHash: profile.definitionHash,
    }),
  );
  const rows = fs
    .readFileSync(path.join(run, 'execution-sequence.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  fs.writeFileSync(
    path.join(run, 'execution-order.json'),
    JSON.stringify({
      valid: true,
      expectedAttempts: 1,
      actualAttempts: rows.length,
      expected: rows,
      actual: rows,
    }),
  );
  fs.mkdirSync(path.join(run, 'promptfoo'), { recursive: true });
  fs.writeFileSync(
    path.join(run, 'promptfoo/results.json'),
    JSON.stringify([{ response }]),
  );
  return reassessPromptfoo(run, { persist: false });
}
describe.each(['cleanup', 'before', 'after', 'service_stop'])(
  'owner completion failure: %s',
  (mode) => {
    let prepared: Awaited<ReturnType<typeof scenario>>;
    beforeEach(async () => {
      prepared = await scenario();
      await replayExecution();
    }, 5000);
    test('provider, durable result, controller and actual reassessment all reject success', async () => {
      const { run, plan, context } = prepared;
      if (mode === 'cleanup')
        controller.close.mockImplementation(async () => {
          expect(
            JSON.parse(
              fs.readFileSync(
                path.join(run, 'promptfoo-0001/result.candidate.json'),
                'utf8',
              ),
            ).measurementValid,
          ).toBe(true);
          throw new Error('synthetic_cleanup_failure');
        });
      else if (mode === 'service_stop')
        controller.stop.mockImplementation(async () => {
          throw new Error('synthetic_stop_failure');
        });
      else controller.finishMode = mode;
      const Provider = (await import('../benchmarks/promptfoo/provider.js'))
        .default;
      const response = await new Provider().callApi('', context as never);
      const disk = JSON.parse(
        fs.readFileSync(path.join(run, 'promptfoo-0001/result.json'), 'utf8'),
      );
      expect(response.metadata?.measurementValid).toBe(false);
      expect(disk.measurementValid).toBe(false);
      expect(disk.diagnosticCode).toBe(
        mode === 'cleanup'
          ? 'synthetic_cleanup_failure'
          : mode === 'service_stop'
            ? 'synthetic_stop_failure'
            : 'synthetic_finish_' + mode,
      );
      expect(response.metadata?.diagnosticCode).toBe(disk.diagnosticCode);
      const launch = JSON.parse(
        fs.readFileSync(path.join(run, 'behavior-launch.json'), 'utf8'),
      );
      const slots = fs.readdirSync(
        path.join(launch.controllerDirectory, 'slots'),
      );
      const abort = slots.find((n) => n.endsWith('.interrupted.json'))!;
      expect(abort).toBeTruthy();
      expect(
        verifySigned(
          path.join(launch.controllerDirectory, 'slots', abort),
          plan.plan.publicKey,
        ).status,
      ).toBe('interrupted');
      if (mode === 'after')
        expect(slots.some((n) => n.endsWith('.finish.json'))).toBe(true);
      else expect(slots.some((n) => n.endsWith('.finish.json'))).toBe(false);
      const assessment = writeAssessmentInputs(run, response);
      expect(assessment.results[0].measurementValid).toBe(false);
      expect(
        Object.keys(assessment.results[0].sourceHashes).some((name) =>
          name.split(/[\\/]/).includes('..'),
        ),
      ).toBe(false);
      if (mode !== 'controller_write')
        expect(
          assessment.results[0].controllerInterruptionEvidenceHash,
        ).toMatch(/^[a-f0-9]{64}$/);
      expect(assessment.results[0].measurementFailure).toBe(
        disk.measurementFailure,
      );
    });
  },
);
test('independent provider reentry cannot write evidence or sequence before the admitted owner really fails', async () => {
  const { run, context } = await scenario();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const admitted = new Promise<void>((resolve) => {
    entered = resolve;
  });
  controller.startService.mockImplementation(async () => {
    entered();
    await blocked;
    throw new Error('original_service_failure');
  });
  let Provider = (await import('../benchmarks/promptfoo/provider.js')).default;
  const pending = new Provider().callApi('', context as never);
  await admitted;
  const directory = path.join(run, 'promptfoo-0001');
  const before = Object.fromEntries(
    fs
      .readdirSync(directory)
      .sort()
      .map((name) => [name, shaFile(path.join(directory, name))]),
  );
  vi.resetModules();
  Provider = (await import('../benchmarks/promptfoo/provider.js')).default;
  const rejected = await new Provider().callApi('', context as never);
  expect(rejected.metadata?.measurementValid).toBe(false);
  const afterRejected = Object.fromEntries(
    fs
      .readdirSync(directory)
      .sort()
      .map((name) => [name, shaFile(path.join(directory, name))]),
  );
  const sequenceAfterRejected = fs.existsSync(
    path.join(run, 'execution-sequence.jsonl'),
  );
  release();
  const original = await pending;
  expect(afterRejected).toEqual(before);
  expect(sequenceAfterRejected).toBe(false);
  const saved = JSON.parse(
    fs.readFileSync(path.join(directory, 'result.json'), 'utf8'),
  );
  expect(saved.diagnosticCode).toBe('original_service_failure');
  expect(original.metadata?.diagnosticCode).toBe(saved.diagnosticCode);
  expect(
    fs
      .readFileSync(path.join(run, 'execution-sequence.jsonl'), 'utf8')
      .trim()
      .split('\n'),
  ).toHaveLength(1);
  expect(fs.existsSync(path.join(directory, 'behavior-finish.json'))).toBe(
    false,
  );
  const assessment = writeAssessmentInputs(run, original);
  expect(assessment.results[0].measurementValid).toBe(false);
  expect(assessment.results[0].diagnosticCode).toBe('original_service_failure');
});

// Fail individual recovery operations after admission, without changing the
// executor/evaluator or short-circuiting the independent reassessment.
describe.each([
  'result_write',
  'interruption_read',
  'interruption_write',
  'sequence_write',
  'controller_write',
  'late_finish_output_io',
])('secondary persistence fault: %s', (mode) => {
  let prepared: Awaited<ReturnType<typeof scenario>>;
  beforeEach(async () => {
    prepared = await scenario();
    if (mode === 'late_finish_output_io') await replayExecution();
  }, 5000);
  test('preserves the first exception and runs the remaining recovery operations', async () => {
    const { run, plan, context } = prepared;
    const directory = path.join(run, 'promptfoo-0001');
    const resultFile = path.join(directory, 'result.json'),
      interruptionFile = path.join(directory, 'interruption.json');
    const sequenceFile = path.join(run, 'execution-sequence.jsonl');
    const launch = JSON.parse(
      fs.readFileSync(path.join(run, 'behavior-launch.json'), 'utf8'),
    );
    const slots = path.join(launch.controllerDirectory, 'slots');
    const first = Object.assign(new Error('first_owned_execution_failure'), {
      code: 'FIRST_EXECUTION',
    });
    const finishImages: Record<string, Buffer> = {};
    const faults: string[] = [];
    const ioError = () =>
      Object.assign(
        new Error('synthetic secondary path text must not escape'),
        { code: 'EIO' },
      );
    const installFaults = () => {
      const write = fs.writeFileSync.bind(fs),
        read = fs.readFileSync.bind(fs),
        append = fs.appendFileSync.bind(fs);
      vi.spyOn(fs, 'writeFileSync').mockImplementation(
        (file: any, ...args: any[]) => {
          const name = String(file);
          if (
            (mode === 'result_write' && name === resultFile) ||
            (mode === 'interruption_write' && name === interruptionFile) ||
            (mode === 'controller_write' &&
              name.startsWith(slots) &&
              name.endsWith('.interrupted.json')) ||
            (mode === 'late_finish_output_io' &&
              (name === resultFile || name === interruptionFile))
          ) {
            faults.push(
              name === resultFile
                ? 'failure_result'
                : name === interruptionFile
                  ? 'interruption_evidence'
                  : 'controller_interruption',
            );
            throw ioError();
          }
          return (write as any)(file, ...args);
        },
      );
      vi.spyOn(fs, 'readFileSync').mockImplementation(
        (file: any, ...args: any[]) => {
          const name = String(file);
          if (
            (mode === 'interruption_read' &&
              name === path.join(directory, 'fixture-snapshot.json')) ||
            (mode === 'late_finish_output_io' &&
              name.startsWith(directory + path.sep))
          ) {
            faults.push('recovery_output_read');
            throw ioError();
          }
          return (read as any)(file, ...args);
        },
      );
      vi.spyOn(fs, 'appendFileSync').mockImplementation(
        (file: any, ...args: any[]) => {
          if (mode === 'sequence_write' && String(file) === sequenceFile) {
            faults.push('execution_sequence');
            throw ioError();
          }
          return (append as any)(file, ...args);
        },
      );
    };
    if (mode === 'late_finish_output_io') {
      controller.onFinished = () => {
        for (const file of [
          path.join(directory, 'behavior-finish.json'),
          ...fs
            .readdirSync(slots)
            .filter((n) => n.endsWith('.finish.json'))
            .map((n) => path.join(slots, n)),
        ])
          finishImages[file] = fs.readFileSync(file);
        installFaults();
        throw first;
      };
    } else
      controller.startService.mockImplementation(async () => {
        installFaults();
        throw first;
      });
    const Provider = (await import('../benchmarks/promptfoo/provider.js'))
      .default;
    const response = await new Provider().callApi('', context as never);
    // Restore I/O before inspecting storage; these are transient output failures.
    vi.restoreAllMocks();
    expect(response.metadata?.measurementValid).toBe(false);
    expect(response.metadata?.diagnosticCode).toBe('FIRST_EXECUTION');
    expect(response.metadata?.persistenceFailures).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'EIO' })]),
    );
    expect(JSON.stringify(response.metadata)).not.toContain(
      'secondary path text',
    );
    expect(faults.length).toBeGreaterThan(0);
    if (mode !== 'sequence_write')
      expect(
        fs.readFileSync(sequenceFile, 'utf8').trim().split('\n'),
      ).toHaveLength(1);
    if (mode !== 'result_write' && mode !== 'late_finish_output_io')
      expect(
        JSON.parse(fs.readFileSync(resultFile, 'utf8')).diagnosticCode,
      ).toBe('FIRST_EXECUTION');
    if (mode === 'result_write') expect(fs.existsSync(resultFile)).toBe(false);
    if (mode === 'interruption_read' || mode === 'interruption_write')
      expect(fs.existsSync(interruptionFile)).toBe(false);
    const abort = fs
      .readdirSync(slots)
      .find((n) => n.endsWith('.interrupted.json'));
    if (mode === 'controller_write') expect(abort).toBeUndefined();
    else {
      expect(abort).toBeTruthy();
      expect(
        verifySigned(path.join(slots, abort!), plan.plan.publicKey),
      ).toMatchObject({
        status: 'interrupted',
        diagnosticCode: 'FIRST_EXECUTION',
      });
    }
    for (const [file, bytes] of Object.entries(finishImages))
      expect(fs.readFileSync(file)).toEqual(bytes);
    if (mode === 'late_finish_output_io') {
      expect(Object.keys(finishImages)).toHaveLength(2);
      expect(
        JSON.parse(fs.readFileSync(resultFile, 'utf8')).measurementValid,
      ).toBe(true);
      expect(fs.existsSync(interruptionFile)).toBe(false);
    }
    if (mode === 'sequence_write') {
      expect(() => writeAssessmentInputs(run, response)).toThrow();
    } else {
      const assessment = writeAssessmentInputs(run, response);
      expect(assessment.results[0].measurementValid).toBe(false);
    }
    const state = await validateBehaviorPlan(plan.file);
    expect(state.offlineMechanismVerified).toBe(false);
    expect(state.agentBehaviorRepairVerified).toBe(false);
    expect(state.status).not.toBe('simulated_resolved');
  });
});

test('direct admitted attempt rethrows the exact first error after multiple recovery faults', async () => {
  const { run, plan } = await scenario();
  const directory = path.join(run, 'promptfoo-0001');
  const launch = JSON.parse(
    fs.readFileSync(path.join(run, 'behavior-launch.json'), 'utf8'),
  );
  const candidate = JSON.parse(
    fs.readFileSync(path.join(run, 'candidates.json'), 'utf8'),
  )[0];
  const testCase = loadBusinessCases('dev').find((row) => row.id === 'pc-07')!;
  const profile = loadProfileVariant('strict-json');
  const first = new Error('direct_first_failure');
  const write = fs.writeFileSync.bind(fs);
  controller.startService.mockImplementation(async () => {
    vi.spyOn(fs, 'writeFileSync').mockImplementation(
      (file: any, ...args: any[]) => {
        if (
          [
            path.join(directory, 'result.json'),
            path.join(directory, 'interruption.json'),
          ].includes(String(file))
        )
          throw Object.assign(new Error('secondary_failure'), { code: 'EIO' });
        return (write as any)(file, ...args);
      },
    );
    throw first;
  });
  const { attempt, createAttemptContext } =
    await import('../benchmarks/lib/attempt.js');
  const recordSequence = vi.fn(() => {
    throw Object.assign(new Error('secondary_sequence_failure'), {
      code: 'EIO',
    });
  });
  const invocation: import('../benchmarks/lib/attempt-outcome.js').AttemptInvocation =
    { owned: false, recordSequence };
  await expect(
    attempt(
      candidate,
      testCase,
      directory,
      [candidate],
      createAttemptContext({
        repository: process.cwd(),
        pinnedImage: imageA,
        timeoutMs: 180000,
        expectedRuntimeSourceHash: runtimeSourceHash(process.cwd()),
        behaviorLaunch: launch,
      }),
      1,
      {
        id: profile.id,
        profile: profile.profile,
        definitionHash: profile.definitionHash,
      },
      invocation,
    ),
  ).rejects.toBe(first);
  vi.restoreAllMocks();
  expect(invocation.result?.diagnosticCode).toBe('direct_first_failure');
  expect(invocation.result?.persistenceFailures).toHaveLength(3);
  expect(recordSequence).toHaveBeenCalledOnce();
  const file = fs
    .readdirSync(path.join(launch.controllerDirectory, 'slots'))
    .find((n) => n.endsWith('.interrupted.json'))!;
  expect(
    verifySigned(
      path.join(launch.controllerDirectory, 'slots', file),
      plan.plan.publicKey,
    ).diagnosticCode,
  ).toBe('direct_first_failure');
});
