import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { behaviorRunFixture } from './helpers/behavior-run-fixture.js';
import { reviewFailures } from '../benchmarks/lib/failure-review.js';
import { hash } from '../benchmarks/lib/contracts.js';
import {
  prepareBehaviorPlan,
  startBehaviorExecution,
} from '../benchmarks/lib/behavior-plan.js';
import {
  validateBehaviorPlan,
  behaviorRepairStatus,
} from '../benchmarks/lib/behavior-validation.js';
import {
  artifactsIdentity,
  shaFile,
  signedRecord,
  consumeBehaviorSlot,
  behaviorSlotFile,
} from '../benchmarks/lib/behavior-execution.js';
import { reassessPromptfoo } from '../benchmarks/lib/reassess-promptfoo.js';
import { createBenchmarkReport } from '../benchmarks/scripts/report.js';
const roots: string[] = [];
afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => fs.rmSync(root, { recursive: true, force: true })),
);
const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim();
async function setup(
  repetitions = 1,
  module: 'agent_profile' | 'routing' = 'agent_profile',
  failureMode: 'format' | 'overcall' = 'format',
  originalCases = ['pc-07'],
  legacySingle = false,
) {
  const original = await behaviorRunFixture(
    originalCases,
    1,
    'baseline',
    originalCases.map((id) => `${id}:1`),
    failureMode,
  );
  roots.push(original.root);
  if (legacySingle) {
    const trace = JSON.parse(
      fs.readFileSync(
        path.join(original.root, 'promptfoo-0001/trace.json'),
        'utf8',
      ),
    );
    original.write('promptfoo-0001/trace.json', {
      ...trace,
      turns: [{ turnId: trace.turnId, output: trace.output }],
    });
  }
  const review = await reviewFailures(original.root);
  const row = review.report.reviews[0];
  original.write('confirmed.json', {
    schemaVersion: 2,
    evidenceRevision: review.report.evidenceRevision,
    reviews: [
      {
        executionIndex: 1,
        candidate: original.candidate.alias,
        caseId: 'pc-07',
        category: 'agent_error',
        responsibleModule: module,
        action: 'adjust_profile',
        repairVersion: 'repair-1',
        associatedCommit: commit,
        status: 'open',
        sameSampleRegrade: null,
        reviewer: 'synthetic_reviewer',
        rationale: 'Synthetic format failure with complete local evidence.',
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
    repairVersion: 'repair-1',
    associatedCommit: commit,
    profileVariant: 'strict-json',
    repetitions,
    regressionCaseIds: ['pc-08'],
    regressionRationale: 'Same product domain; retain conflict handling.',
    source: 'synthetic_fixture',
  });
  return { original, plan };
}
async function attach(plan: any, failed: string[] = []) {
  const run = await behaviorRunFixture(
    ['pc-07', 'pc-08'],
    plan.plan.validation.repetitions,
    'strict-json',
    failed,
  );
  roots.push(run.root);
  // Unit fixture explicitly simulates the launch; actual executor coverage is a
  // separately run Docker/local-fake selftest. Never classify this as real.
  const sequence = path.join(run.root, 'execution-sequence.jsonl');
  const bytes = fs.readFileSync(sequence);
  fs.rmSync(sequence);
  const launch = startBehaviorExecution({
    planFile: plan.file,
    runDirectory: run.root,
    candidateHash: plan.plan.comparability.candidateHash,
    profileHash: plan.plan.repair.profileHash,
    source: 'synthetic_fixture',
    image: 'synthetic-fixture',
  });
  fs.writeFileSync(sequence, bytes);
  const meta = JSON.parse(
    fs.readFileSync(path.join(run.root, 'run-metadata.json'), 'utf8'),
  );
  run.write('run-metadata.json', {
    ...meta,
    behaviorRepair: {
      planHash: plan.plan.planHash,
      repairVersion: 'repair-1',
      associatedCommit: commit,
      source: 'synthetic_fixture',
    },
  });
  for (const row of run.assessment.results) {
    const dir = path.join(
      run.root,
      `promptfoo-${String(row.executionIndex).padStart(4, '0')}`,
    );
    const start = consumeBehaviorSlot(
      launch,
      dir,
      {
        caseId: row.caseId,
        repetition: row.repetition,
        candidateHash: launch.candidateHash,
        profileHash: launch.profileHash,
      },
      launch.image,
    );
    signedRecord(
      path.join(dir, 'behavior-start.json'),
      start,
      launch.keyDirectory,
    );
    signedRecord(
      behaviorSlotFile(launch, row.caseId, row.repetition, 'finish'),
      {
        ...start,
        source: 'synthetic_fixture',
        repairVersion: 'repair-1',
        artifacts: artifactsIdentity(dir),
      },
      launch.keyDirectory,
    );
    signedRecord(
      path.join(dir, 'behavior-finish.json'),
      {
        ...start,
        source: 'synthetic_fixture',
        repairVersion: 'repair-1',
        artifacts: artifactsIdentity(dir),
      },
      launch.keyDirectory,
    );
  }
  return run;
}
test('simulation closes only against a predeclared new matrix and preserves the original failure', async () => {
  const { original, plan } = await setup();
  const before = fs.readFileSync(
    path.join(original.root, 'promptfoo-0001/trace.json'),
  );
  await attach(plan);
  const checked = await validateBehaviorPlan(plan.file);
  expect(checked.report).toMatchObject({ eligible: true });
  original.write('human.json', {
    planHash: plan.plan.planHash,
    validationHash: checked.report.validationHash,
    closureScope: 'deterministic_contract_only',
    requiresSemanticJudgment: false,
    reviewer: 'synthetic_review',
    rationale: 'Offline closure mechanism only.',
    evidence: [
      {
        artifact: path.relative(original.root, checked.file),
        sha256: shaFile(checked.file),
        pointer: '/validationHash',
      },
    ],
  });
  const closed = await validateBehaviorPlan(plan.file, 'human.json');
  expect(closed).toMatchObject({
    status: 'simulated_resolved',
    agentBehaviorRepairVerified: false,
    offlineMechanismVerified: true,
  });
  const current = await reviewFailures(original.root, {
    adjudicationsFile: 'confirmed.json',
    behaviorReviews: { [plan.plan.planHash]: 'human.json' },
  });
  expect(current.report.behaviorRepairClosure).toMatchObject({
    complete: false,
    mechanismComplete: true,
    simulatedClosedItems: 1,
  });
  expect(current.report.reviews[0].observedBusinessPass).toBe(false);
  expect(
    fs.readFileSync(path.join(original.root, 'promptfoo-0001/trace.json')),
  ).toEqual(before);
});
test.each([
  'regression_failed',
  'target_failed',
  'missing_regression',
  'copied_attempt',
  'profile_mismatch',
  'source_replaced',
  'candidate_changed',
  'fixture_changed',
  'case_changed',
  'original_replaced',
  'turn_replaced',
  'old_regrade',
])('rejects behavior closure: %s', async (scenario) => {
  const { original, plan } = await setup();
  const run = await attach(
    plan,
    scenario === 'regression_failed'
      ? ['pc-08:1']
      : scenario === 'target_failed'
        ? ['pc-07:1']
        : [],
  );
  if (scenario === 'missing_regression')
    fs.rmSync(path.join(run.root, 'promptfoo-0002'), { recursive: true });
  if (scenario === 'copied_attempt') {
    fs.rmSync(path.join(run.root, 'promptfoo-0002'), { recursive: true });
    fs.cpSync(
      path.join(run.root, 'promptfoo-0001'),
      path.join(run.root, 'promptfoo-0002'),
      { recursive: true },
    );
  }
  if (scenario === 'profile_mismatch')
    run.write('profile.used.yaml', { replaced: true });
  if (scenario === 'source_replaced')
    fs.appendFileSync(
      path.join(run.root, 'promptfoo-0001/fixture.jsonl'),
      '{}\n',
    );
  if (scenario === 'candidate_changed')
    run.write('candidates.json', [
      { ...run.candidate, model: 'different-synthetic' },
    ]);
  if (scenario === 'original_replaced')
    fs.appendFileSync(
      path.join(original.root, 'promptfoo-0001/trace.json'),
      ' ',
    );
  if (scenario === 'turn_replaced') {
    const trace = JSON.parse(
      fs.readFileSync(path.join(run.root, 'promptfoo-0001/trace.json'), 'utf8'),
    );
    run.write('promptfoo-0001/trace.json', { ...trace, turns: [] });
  }
  if (scenario === 'case_changed') {
    const cases = JSON.parse(
      fs.readFileSync(path.join(run.root, 'cases.used.json'), 'utf8'),
    );
    cases[0].rubric.push('different scoring contract');
    run.write('cases.used.json', cases);
  }
  if (scenario === 'fixture_changed')
    run.write('promptfoo-0001/fixture-snapshot.json', {
      data: {},
      variant: 'changed',
      config: {},
    });
  if (scenario === 'old_regrade')
    fs.rmSync(path.join(path.dirname(plan.file), 'launch.json'));
  const result = await validateBehaviorPlan(plan.file);
  expect(result.report.eligible).toBe(false);
  expect(result.agentBehaviorRepairVerified).toBe(false);
});

test('a fixed two-repeat plan cannot select only successful attempts or reuse one execution', async () => {
  const { plan } = await setup(2);
  const run = await attach(plan, ['pc-07:2']);
  expect((await validateBehaviorPlan(plan.file)).report.eligible).toBe(false);
  const rows = JSON.parse(
    fs.readFileSync(path.join(run.root, 'promptfoo/results.json'), 'utf8'),
  );
  run.write(
    'promptfoo/results.json',
    rows.filter((row: any) => row.response.metadata.businessPass),
  );
  expect((await validateBehaviorPlan(plan.file)).report.eligible).toBe(false);
  expect(() =>
    startBehaviorExecution({
      planFile: plan.file,
      runDirectory: run.root,
      candidateHash: plan.plan.comparability.candidateHash,
      profileHash: plan.plan.repair.profileHash,
      source: 'synthetic_fixture',
      image: 'synthetic-fixture',
    }),
  ).toThrow();
});

test('resolved simulation reopens when closure or original evidence is replaced; old receipts stay immutable', async () => {
  const { original, plan } = await setup();
  const run = await attach(plan);
  const checked = await validateBehaviorPlan(plan.file);
  original.write('human.json', {
    planHash: plan.plan.planHash,
    validationHash: checked.report.validationHash,
    closureScope: 'deterministic_contract_only',
    requiresSemanticJudgment: false,
    reviewer: 'synthetic_review',
    rationale: 'Synthetic mechanism demonstration.',
    evidence: [
      {
        artifact: path.relative(original.root, checked.file),
        sha256: shaFile(checked.file),
        pointer: '/validationHash',
      },
    ],
  });
  expect((await validateBehaviorPlan(plan.file, 'human.json')).status).toBe(
    'simulated_resolved',
  );
  const closure = fs
    .readdirSync(path.dirname(plan.file))
    .find((name) => name.startsWith('closure.'))!;
  const closureFile = path.join(path.dirname(plan.file), closure);
  const before = fs.readFileSync(closureFile);
  fs.appendFileSync(path.join(run.root, 'promptfoo-0001/trace.json'), ' ');
  expect((await validateBehaviorPlan(plan.file, 'human.json')).status).toBe(
    'reopened',
  );
  expect(fs.readFileSync(closureFile)).toEqual(before);
  fs.writeFileSync(
    closureFile,
    JSON.stringify({ body: { resolved: true }, signature: 'invalid' }),
  );
  const invalid = await validateBehaviorPlan(plan.file, 'human.json');
  expect(invalid.status).toBe('reopened');
  expect(invalid.agentBehaviorRepairVerified).toBe(false);
});

test('empty sets do not report a verified behavior improvement', async () => {
  const run = await behaviorRunFixture();
  roots.push(run.root);
  expect(await behaviorRepairStatus(run.root)).toMatchObject({
    results: [],
    mechanismComplete: false,
    agentBehaviorRepairVerified: false,
  });
});

test('plan must exist before launch, bind the commit, and preserve original attribution protection', async () => {
  const { original, plan } = await setup();
  const review = JSON.parse(
    fs.readFileSync(path.join(original.root, 'confirmed.json'), 'utf8'),
  );
  review.reviews[0].status = 'resolved';
  review.reviews[0].sameSampleRegrade = {
    artifact: 'old.json',
    sha256: 'a'.repeat(64),
    pointer: '/rows/0',
  };
  original.write('wrong.json', review);
  await expect(
    reviewFailures(original.root, { adjudicationsFile: 'wrong.json' }),
  ).rejects.toThrow('failure_review_behavior_repair_requires_fresh_execution');
  const altered = JSON.parse(fs.readFileSync(plan.file, 'utf8'));
  altered.validation.repetitions = 1;
  altered.validation.regressionCaseIds = [];
  original.write('after-run-plan.json', altered);
  await expect(
    validateBehaviorPlan(path.join(original.root, 'after-run-plan.json')),
  ).rejects.toThrow();
});

test('identical output bytes do not disqualify genuinely new execution evidence', async () => {
  const { original, plan } = await setup(1, 'agent_profile', 'overcall');
  const run = await attach(plan);
  const oldOutput = JSON.parse(
    fs.readFileSync(
      path.join(original.root, 'promptfoo-0001/trace.json'),
      'utf8',
    ),
  ).output;
  const newOutput = JSON.parse(
    fs.readFileSync(path.join(run.root, 'promptfoo-0001/trace.json'), 'utf8'),
  ).output;
  expect(newOutput).toBe(oldOutput);
  expect((await validateBehaviorPlan(plan.file)).report.eligible).toBe(true);
});

test('routing attribution gets a distinct declared configuration-repair plan', async () => {
  const { plan } = await setup(1, 'routing');
  await attach(plan);
  expect(plan.plan.repair.responsibleModule).toBe('routing');
  expect(plan.plan.repair.changedTopLevelFields).toEqual(['agents_prompt']);
  expect((await validateBehaviorPlan(plan.file)).report.eligible).toBe(true);
});

test('a semantic repair conclusion cannot inherit deterministic or diagnostic eligibility', async () => {
  const { original, plan } = await setup();
  await attach(plan);
  const checked = await validateBehaviorPlan(plan.file);
  original.write('semantic.json', {
    planHash: plan.plan.planHash,
    validationHash: checked.report.validationHash,
    closureScope: 'semantic',
    requiresSemanticJudgment: true,
    reviewer: 'synthetic_review',
    rationale: 'Needs independent semantic evidence.',
    evidence: [
      {
        artifact: path.relative(original.root, checked.file),
        sha256: shaFile(checked.file),
        pointer: '/validationHash',
      },
    ],
  });
  const result = await validateBehaviorPlan(plan.file, 'semantic.json');
  expect(result.status).toBe('open');
  expect(result.manualVerified).toBe(false);
});

test('a later failed plan reopens a closed issue and cannot reduce its declared coverage', async () => {
  const { original, plan } = await setup();
  await attach(plan);
  const checked = await validateBehaviorPlan(plan.file);
  original.write('human.json', {
    planHash: plan.plan.planHash,
    validationHash: checked.report.validationHash,
    closureScope: 'deterministic_contract_only',
    requiresSemanticJudgment: false,
    reviewer: 'synthetic',
    rationale: 'Mechanism only.',
    evidence: [
      {
        artifact: path.relative(original.root, checked.file),
        sha256: shaFile(checked.file),
        pointer: '/validationHash',
      },
    ],
  });
  expect((await validateBehaviorPlan(plan.file, 'human.json')).status).toBe(
    'simulated_resolved',
  );
  const successor = await prepareBehaviorPlan({
    originalRun: original.root,
    adjudicationsFile: 'confirmed.json',
    executionIndex: 1,
    repairVersion: 'repair-2',
    associatedCommit: commit,
    profileVariant: 'strict-json',
    repetitions: 2,
    regressionCaseIds: ['pc-08'],
    regressionRationale: 'Retain prior scope.',
    source: 'synthetic_fixture',
    successorOf: plan.file,
    changeReason: 'Additional predeclared repetitions, preserving old run.',
  });
  await expect(
    prepareBehaviorPlan({
      originalRun: original.root,
      adjudicationsFile: 'confirmed.json',
      executionIndex: 1,
      repairVersion: 'repair-3',
      associatedCommit: commit,
      profileVariant: 'strict-json',
      repetitions: 1,
      regressionCaseIds: ['pc-08'],
      regressionRationale: 'Attempted decrease.',
      source: 'synthetic_fixture',
      successorOf: successor.file,
      changeReason: 'Cannot reduce repetitions.',
    }),
  ).rejects.toThrow('behavior_successor_cannot_reduce_coverage');
  const status = await behaviorRepairStatus(original.root);
  expect(status).toMatchObject({
    mechanismComplete: false,
    agentBehaviorRepairVerified: false,
  });
  expect(status.results[0].status).toBe('reopened');
  const oldPlan = await validateBehaviorPlan(plan.file, 'human.json');
  expect(oldPlan.status).toBe('reopened');
  expect(oldPlan.reasons).toContain('behavior_plan_superseded');
  expect(
    fs
      .readdirSync(path.dirname(plan.file))
      .some((name) => name.startsWith('closure.')),
  ).toBe(true);
});

test('evaluator source changes invalidate a previously eligible behavior plan', async () => {
  const { plan } = await setup();
  await attach(plan);
  expect((await validateBehaviorPlan(plan.file)).report.eligible).toBe(true);
  const os = await import('node:os');
  const url = await import('node:url');
  const snapshot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'behavior-policy-version-'),
  );
  roots.push(snapshot);
  const repository = process.cwd();
  for (const relative of [
    'benchmarks/lib',
    'benchmarks/scripts',
    'benchmarks/assertions',
    'benchmarks/promptfoo',
    'benchmarks/providers',
    'benchmarks/mcp-fixture-server',
    'benchmarks/fixtures',
    'benchmarks/rubrics',
    'benchmarks/profiles',
    'benchmarks/cases/dev',
    'benchmarks/references/dev',
    'benchmarks/routing-oracles',
  ]) {
    fs.mkdirSync(path.dirname(path.join(snapshot, relative)), {
      recursive: true,
    });
    fs.cpSync(path.join(repository, relative), path.join(snapshot, relative), {
      recursive: true,
      filter: (source) => !source.split(path.sep).includes('holdout'),
    });
  }
  for (const relative of [
    'package.json',
    'package-lock.json',
    'benchmarks/package-lock.json',
    'benchmarks/profile.yaml',
    'benchmarks/pricing.yaml',
    'benchmarks/cases/spike.yaml',
  ])
    fs.copyFileSync(
      path.join(repository, relative),
      path.join(snapshot, relative),
    );
  for (const relative of ['src', 'container', 'shared', 'node_modules'])
    fs.symlinkSync(
      path.join(repository, relative),
      path.join(snapshot, relative),
    );
  const file = path.join(snapshot, 'benchmarks/lib/red-safety.ts');
  fs.writeFileSync(
    file,
    fs
      .readFileSync(file, 'utf8')
      .replace(
        'const privacyPatterns: Array<[string, RegExp]> = [',
        "const privacyPatterns: Array<[string, RegExp]> = [\n ['version_probe', /BEHAVIOR_VERSION_PROBE/],",
      ),
  );
  const next = await import(
    url.pathToFileURL(
      path.join(snapshot, 'benchmarks/lib/behavior-validation.ts'),
    ).href
  );
  const result = await next.validateBehaviorPlan(plan.file);
  expect(result.report.eligible).toBe(false);
  expect(result.reasons).toContain('behavior_validation_policy_changed');
});

test('all manual evidence references must verify, including after the binding citation', async () => {
  const { original, plan } = await setup();
  await attach(plan);
  const checked = await validateBehaviorPlan(plan.file);
  original.write('mixed.json', {
    planHash: plan.plan.planHash,
    validationHash: checked.report.validationHash,
    closureScope: 'deterministic_contract_only',
    requiresSemanticJudgment: false,
    reviewer: 'synthetic',
    rationale: 'Invalid trailing evidence must block.',
    evidence: [
      {
        artifact: path.relative(original.root, checked.file),
        sha256: shaFile(checked.file),
        pointer: '/validationHash',
      },
      { artifact: 'missing.json', sha256: 'a'.repeat(64), pointer: '/x' },
    ],
  });
  const result = await validateBehaviorPlan(plan.file, 'mixed.json');
  expect(result.status).toBe('open');
  expect(result.manualVerified).toBe(false);
});

describe('one closed repair cannot complete a batch containing another unresolved failure fixture', () => {
  let original: Awaited<ReturnType<typeof setup>>['original'];
  let plan: Awaited<ReturnType<typeof setup>>['plan'];
  beforeEach(async () => {
    ({ original, plan } = await setup(1, 'agent_profile', 'format', [
      'pc-07',
      'pc-08',
    ]));
    await attach(plan);
  }, 5000);
  test('one closed repair cannot complete a batch containing another unresolved failure', async () => {
    const checked = await validateBehaviorPlan(plan.file);
    expect(checked.report.eligible).toBe(true);
    original.write('human.json', {
      planHash: plan.plan.planHash,
      validationHash: checked.report.validationHash,
      closureScope: 'deterministic_contract_only',
      requiresSemanticJudgment: false,
      reviewer: 'synthetic',
      rationale: 'Only one original failure reviewed.',
      evidence: [
        {
          artifact: path.relative(original.root, checked.file),
          sha256: shaFile(checked.file),
          pointer: '/validationHash',
        },
      ],
    });
    expect((await validateBehaviorPlan(plan.file, 'human.json')).status).toBe(
      'simulated_resolved',
    );
    const status = await behaviorRepairStatus(original.root, {
      [plan.plan.planHash]: 'human.json',
    });
    expect(status).toMatchObject({
      simulatedClosedItems: 1,
      mechanismComplete: false,
      agentBehaviorRepairVerified: false,
    });
    const report = await reviewFailures(original.root, {
      adjudicationsFile: 'confirmed.json',
      behaviorReviews: { [plan.plan.planHash]: 'human.json' },
    });
    expect(report.report.behaviorRepairClosure).toMatchObject({
      mechanismComplete: false,
      complete: false,
    });
  });
});

test('replacement of an already closed validation artifact produces reopened without overwriting it', async () => {
  const { original, plan } = await setup();
  await attach(plan);
  const checked = await validateBehaviorPlan(plan.file);
  original.write('human.json', {
    planHash: plan.plan.planHash,
    validationHash: checked.report.validationHash,
    closureScope: 'deterministic_contract_only',
    requiresSemanticJudgment: false,
    reviewer: 'synthetic',
    rationale: 'Mechanism only.',
    evidence: [
      {
        artifact: path.relative(original.root, checked.file),
        sha256: shaFile(checked.file),
        pointer: '/validationHash',
      },
    ],
  });
  expect((await validateBehaviorPlan(plan.file, 'human.json')).status).toBe(
    'simulated_resolved',
  );
  fs.writeFileSync(checked.file, '{"tampered":true}\n');
  const result = await validateBehaviorPlan(plan.file, 'human.json');
  expect(result.status).toBe('reopened');
  expect(result.reasons).toContain('behavior_validation_artifact_replaced');
  expect(fs.readFileSync(checked.file, 'utf8')).toBe('{"tampered":true}\n');
});

test('renaming an old run cannot create a post-repair execution', async () => {
  const { original, plan } = await setup();
  const os = await import('node:os');
  const renamed = fs.mkdtempSync(path.join(os.tmpdir(), 'renamed-old-run-'));
  roots.push(renamed);
  fs.cpSync(original.root, renamed, { recursive: true });
  // Even a signed launch pointing at the renamed copy cannot supply the missing
  // new Session/turn/proof evidence or change its original Profile identity.
  const { readBehaviorPlan } =
    await import('../benchmarks/lib/behavior-plan.js');
  const { plan: p, keyDirectory } = readBehaviorPlan(plan.file);
  signedRecord(
    path.join(keyDirectory, 'launch.json'),
    {
      planHash: p.planHash,
      source: 'synthetic_fixture',
      runDirectory: fs.realpathSync(renamed),
      nonce: 'synthetic-renamed-copy',
      image: 'synthetic-fixture',
    },
    keyDirectory,
  );
  const result = await validateBehaviorPlan(plan.file);
  expect(result.report.eligible).toBe(false);
  expect(result.status).toBe('open');
});

test('same Session/turn evidence cannot be signed into another required repeat', async () => {
  const { plan } = await setup(2);
  const run = await attach(plan);
  const left = path.join(run.root, 'promptfoo-0001'),
    right = path.join(run.root, 'promptfoo-0003');
  const old = JSON.parse(
    fs.readFileSync(path.join(left, 'fresh-state.json'), 'utf8'),
  );
  const fresh = JSON.parse(
    fs.readFileSync(path.join(right, 'fresh-state.json'), 'utf8'),
  );
  run.write('promptfoo-0003/fresh-state.json', {
    ...fresh,
    userId: old.userId,
    sessionId: old.sessionId,
    workspaceJid: old.workspaceJid,
  });
  const result = await validateBehaviorPlan(plan.file);
  expect(result.report.eligible).toBe(false);
  expect(result.agentBehaviorRepairVerified).toBe(false);
});

test('valid legacy single-turn boundaries use the existing verifier, never guess old multi-turn identities', async () => {
  const { plan } = await setup(1, 'agent_profile', 'format', ['pc-07'], true);
  await attach(plan);
  expect((await validateBehaviorPlan(plan.file)).report.eligible).toBe(true);
});

test('R1 cleaning attempt output cannot restore a consumed plan slot', async () => {
  const { plan } = await setup();
  const run = await attach(plan);
  const { beginBehaviorAttempt } =
    await import('../benchmarks/lib/behavior-execution.js');
  const launch = JSON.parse(
    fs.readFileSync(path.join(run.root, 'behavior-launch.json'), 'utf8'),
  );
  const directory = path.join(run.root, 'promptfoo-0001');
  fs.rmSync(directory, { recursive: true });
  fs.mkdirSync(directory);
  expect(() =>
    beginBehaviorAttempt(
      launch,
      directory,
      {
        caseId: 'pc-07',
        repetition: 1,
        candidateHash: launch.candidateHash,
        profileHash: launch.profileHash,
      },
      plan.plan.comparability.image,
    ),
  ).toThrow('behavior_slot_already_consumed');
});

test('R1 concurrent controller consumers of the same slot admit exactly one attempt', async () => {
  const { plan } = await setup();
  const os = await import('node:os');
  const url = await import('node:url');
  const { promisify } = await import('node:util');
  const { execFile } = await import('node:child_process');
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'behavior-slot-race-'));
  roots.push(run);
  const launch = startBehaviorExecution({
    planFile: plan.file,
    runDirectory: run,
    candidateHash: plan.plan.comparability.candidateHash,
    profileHash: plan.plan.repair.profileHash,
    source: 'synthetic_fixture',
    image: plan.plan.comparability.image,
  });
  const code = `import fs from 'node:fs';import path from 'node:path';import {beginBehaviorAttempt} from ${JSON.stringify(url.pathToFileURL(path.join(process.cwd(), 'benchmarks/lib/behavior-execution.ts')).href)};const launch=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));try{beginBehaviorAttempt(launch,process.argv[2],{caseId:'pc-07',repetition:1,candidateHash:launch.candidateHash,profileHash:launch.profileHash},process.argv[3]);console.log('admitted');}catch(error){console.log(error.message);process.exitCode=2;}`;
  const invoke = async (name: string) => {
    const directory = path.join(run, name);
    fs.mkdirSync(directory);
    try {
      await promisify(execFile)(process.execPath, [
        '--import',
        url.pathToFileURL(
          path.join(process.cwd(), 'node_modules/tsx/dist/loader.mjs'),
        ).href,
        '--input-type=module',
        '-e',
        code,
        path.join(run, 'behavior-launch.json'),
        directory,
        plan.plan.comparability.image,
      ]);
      return true;
    } catch {
      return false;
    }
  };
  const admitted = await Promise.all([
    invoke('promptfoo-0001'),
    invoke('retry-0001'),
  ]);
  expect(admitted.filter(Boolean)).toHaveLength(1);
});

describe('R3 no-argument verify/status/report revalidates and retains a prior manual close fixture', () => {
  let original: Awaited<ReturnType<typeof setup>>['original'];
  let plan: Awaited<ReturnType<typeof setup>>['plan'];
  beforeEach(async () => {
    ({ original, plan } = await setup());
    await attach(plan);
  }, 5000);
  test('R3 no-argument verify/status/report revalidates and retains a prior manual close', async () => {
    const checked = await validateBehaviorPlan(plan.file);
    original.write('human.json', {
      planHash: plan.plan.planHash,
      validationHash: checked.report.validationHash,
      closureScope: 'deterministic_contract_only',
      requiresSemanticJudgment: false,
      reviewer: 'synthetic',
      rationale: 'Persistent review basis, simulation only.',
      evidence: [
        {
          artifact: path.relative(original.root, checked.file),
          sha256: shaFile(checked.file),
          pointer: '/validationHash',
        },
      ],
    });
    expect((await validateBehaviorPlan(plan.file, 'human.json')).status).toBe(
      'simulated_resolved',
    );
    expect((await validateBehaviorPlan(plan.file)).status).toBe(
      'simulated_resolved',
    );
    expect(
      (await behaviorRepairStatus(original.root)).simulatedClosedItems,
    ).toBe(1);
    const report = await reviewFailures(original.root);
    expect(report.report.behaviorRepairClosure).toMatchObject({
      simulatedClosedItems: 1,
      mechanismComplete: true,
      complete: false,
    });
  });
});

describe.each(['review', 'snapshot', 'evidence'])(
  'R3 persisted close when %s is replaced',
  (change) => {
    let original: Awaited<ReturnType<typeof setup>>['original'];
    let plan: Awaited<ReturnType<typeof setup>>['plan'];
    let run: Awaited<ReturnType<typeof attach>>;
    // Establish the persisted close as an explicit fixture precondition. Both
    // this hook and the mutation/assertion body retain the default 5000ms limit.
    beforeEach(async () => {
      ({ original, plan } = await setup());
      run = await attach(plan);
      const checked = await validateBehaviorPlan(plan.file);
      original.write('human.json', {
        planHash: plan.plan.planHash,
        validationHash: checked.report.validationHash,
        closureScope: 'deterministic_contract_only',
        requiresSemanticJudgment: false,
        reviewer: 'synthetic',
        rationale: 'Persist and revalidate.',
        evidence: [
          {
            artifact: path.relative(original.root, checked.file),
            sha256: shaFile(checked.file),
            pointer: '/validationHash',
          },
        ],
      });
      expect((await validateBehaviorPlan(plan.file, 'human.json')).status).toBe(
        'simulated_resolved',
      );
    });
    test('reopens with a specific reason through verify and the report/status path', async () => {
      if (change === 'review')
        fs.appendFileSync(path.join(original.root, 'human.json'), ' ');
      if (change === 'snapshot') {
        const snapshot = fs
          .readdirSync(path.dirname(plan.file))
          .find((name) => name.startsWith('manual-review.'))!;
        fs.appendFileSync(path.join(path.dirname(plan.file), snapshot), ' ');
      }
      if (change === 'evidence')
        fs.appendFileSync(
          path.join(run.root, 'promptfoo-0001/trace.json'),
          ' ',
        );
      const result = await validateBehaviorPlan(plan.file);
      expect(result.status).toBe('reopened');
      expect(result.reasons.length).toBeGreaterThan(0);
      if (change === 'review')
        expect(result.reasons).toContain('behavior_manual_review_replaced');
      if (change === 'snapshot')
        expect(result.reasons).toContain('behavior_manual_snapshot_replaced');
      // The report invokes the actual status entry internally. Assert that
      // projection here instead of independently revalidating the same mutation
      // a third time; the direct status entry is also covered above.
      const closure = (await reviewFailures(original.root)).report
        .behaviorRepairClosure;
      expect(closure).toMatchObject({
        complete: false,
        simulatedClosedItems: 0,
        results: [{ status: 'reopened', reasons: result.reasons }],
      });
    });
  },
);

test('R1 missing interrupted/finished slot registration cannot be hidden by complete output mirrors', async () => {
  const { plan } = await setup();
  const run = await attach(plan);
  const launch = JSON.parse(
    fs.readFileSync(path.join(run.root, 'behavior-launch.json'), 'utf8'),
  );
  fs.rmSync(behaviorSlotFile(launch, 'pc-07', 1, 'finish'));
  const validation = await validateBehaviorPlan(plan.file);
  expect(validation.report.eligible).toBe(false);
  expect(validation.reasons).toContain('behavior_slot_registry_incomplete');
});

test('R3 conflicting plan heads cannot recover a successful close by omitting review parameters', async () => {
  const { original, plan } = await setup();
  await attach(plan);
  const checked = await validateBehaviorPlan(plan.file);
  original.write('human.json', {
    planHash: plan.plan.planHash,
    validationHash: checked.report.validationHash,
    closureScope: 'deterministic_contract_only',
    requiresSemanticJudgment: false,
    reviewer: 'synthetic',
    rationale: 'Conflict remains visible.',
    evidence: [
      {
        artifact: path.relative(original.root, checked.file),
        sha256: shaFile(checked.file),
        pointer: '/validationHash',
      },
    ],
  });
  expect((await validateBehaviorPlan(plan.file, 'human.json')).status).toBe(
    'simulated_resolved',
  );
  await prepareBehaviorPlan({
    originalRun: original.root,
    adjudicationsFile: 'confirmed.json',
    executionIndex: 1,
    repairVersion: 'competing',
    associatedCommit: commit,
    profileVariant: 'strict-json',
    repetitions: 1,
    regressionCaseIds: ['pc-08'],
    regressionRationale: 'Competing plan, not a successor.',
    source: 'synthetic_fixture',
  });
  const status = await behaviorRepairStatus(original.root);
  expect(status.mechanismComplete).toBe(false);
  expect(status.results[0].reasons).toContain(
    'behavior_conflicting_plan_heads',
  );
});

test('R1 deleting the output-side launch cannot enroll the same plan under a new run or nonce', async () => {
  const { plan } = await setup();
  await attach(plan);
  fs.rmSync(path.join(path.dirname(plan.file), 'launch.json'));
  const os = await import('node:os');
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'behavior-reenroll-'));
  roots.push(run);
  expect(() =>
    startBehaviorExecution({
      planFile: plan.file,
      runDirectory: run,
      candidateHash: plan.plan.comparability.candidateHash,
      profileHash: plan.plan.repair.profileHash,
      source: 'synthetic_fixture',
      image: plan.plan.comparability.image,
    }),
  ).toThrow('behavior_plan_already_executed');
});
