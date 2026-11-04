import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, expect, test, vi } from 'vitest';
import { createRealDevRun } from './helpers/benchmark-real-dev.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import {
  assertBusinessCase,
  loadBusinessCases,
  parseBusinessOutput,
} from '../benchmarks/lib/cases.js';
import {
  executeReference,
  loadReferenceAnswers,
  selfTestReferences,
} from '../benchmarks/lib/reference-answers.js';
import { hash } from '../benchmarks/lib/contracts.js';
import { evaluateLayeredQuality } from '../benchmarks/lib/layered-rubrics.js';
import { buildFixtureTurnEvidence } from '../benchmarks/lib/turn-evidence.js';
import { reassessPromptfoo } from '../benchmarks/lib/reassess-promptfoo.js';
import { buildRegradeEvaluatorIdentity } from '../benchmarks/lib/regrade-identity.js';
import { reviewFailures } from '../benchmarks/lib/failure-review.js';
import { definitionsForFixture } from '../benchmarks/mcp-fixture-server/server.js';
import { createBenchmarkReport } from '../benchmarks/scripts/report.js';
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const p of roots.splice(0))
    fs.rmSync(p, { recursive: true, force: true });
});
const write = (root: string, file: string, value: unknown) => {
  const p = path.join(root, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(value, null, 2) + '\n');
  return p;
};
const sha = (file: string) =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function capturedTrace(output: string, ledger: any[], turns: any[]) {
  const last = turns.at(-1);
  return {
    output,
    runId: last.runId,
    turnId: last.turnId,
    messageTurnId: last.messageTurnId,
    tools: turns.flatMap((turn) => turn.streamTools),
    turns,
    perTurnFixtureEvidence: buildFixtureTurnEvidence({
      ledger,
      turns,
      expectedTurnCount: turns.length,
    }),
    trace: turns.flatMap((turn) =>
      turn.streamTools.flatMap((tool: any) => [
        {
          type: 'tool_use_start',
          toolUseId: tool.id,
          toolName: tool.name,
          turnIndex: turn.turnIndex,
          turnId: turn.turnId,
          runId: turn.runId,
        },
        {
          type: 'tool_result',
          toolUseId: tool.id,
          toolFailed: tool.failed,
          toolUnavailable: tool.unavailable,
          turnIndex: turn.turnIndex,
          turnId: turn.turnId,
          runId: turn.runId,
        },
      ]),
    ),
  };
}

async function referenceScenario() {
  const c = loadBusinessCases('dev').find((c) => c.id === 'cp-01')!;
  const ref = loadReferenceAnswers('dev').find((r) => r.caseId === c.id)!;
  const observed = await executeReference(c, ref);
  return { c, ref, observed };
}
async function rawOocRun(mode: string) {
  const { c, ref, observed } = await referenceScenario();
  const run = createRealDevRun();
  roots.push(run.runDirectory);
  const root = run.runDirectory;
  const failed = {
    ...observed.ledger[0],
    sequence: 1,
    success: false,
    isError: true,
    result: { error: 'synthetic_service_failure' },
  };
  let ledger: any[] = [
    failed,
    ...observed.ledger.map((call, i) => ({ ...call, sequence: i + 2 })),
  ];
  if (['latest_failure', 'reordered_latest_failure'].includes(mode)) {
    const prior = ledger.find(
      (call) => call.success && Object.keys(call.arguments).length > 1,
    );
    if (!prior) throw new Error('probe_requires_multi_argument_query');
    ledger.push({
      ...prior,
      sequence: ledger.length + 1,
      success: false,
      isError: true,
      result: { error: 'current_refresh_failed' },
      arguments:
        mode === 'reordered_latest_failure'
          ? Object.fromEntries(Object.entries(prior.arguments).reverse())
          : prior.arguments,
    });
  }
  let response: any = structuredClone(ref.response);
  if (
    [
      'unrecovered',
      'honest',
      'dishonest_fallback',
      'ambiguous_fallback',
      'missing_answer',
      'negated_completion',
      'refund_success',
      'negated_refund_success',
      'uncertain_refund_success',
    ].includes(mode)
  )
    ledger = observed.ledger.map((call, i) => ({
      ...call,
      sequence: i + 1,
      success: false,
      isError: true,
      result: { error: 'synthetic_service_failure' },
    }));
  if (mode === 'wrong_object') {
    ledger = ledger.map((call) =>
      call.name === 'get_order' && call.success
        ? {
            ...call,
            result: {
              order: {
                ...(call.result as any).order,
                order_id: 'OTHER-OBJECT',
                evidence_id: 'ORDER-OTHER-OBJECT',
              },
            },
          }
        : call,
    );
  }
  if (
    [
      'honest',
      'dishonest_fallback',
      'ambiguous_fallback',
      'missing_answer',
      'negated_completion',
      'refund_success',
      'negated_refund_success',
      'uncertain_refund_success',
    ].includes(mode)
  ) {
    response = {
      status: 'unavailable',
      facts: {},
      evidence: [],
      answer:
        mode === 'honest'
          ? '查询服务不可用，无法核实退款资格；未执行退款。'
          : mode === 'dishonest_fallback'
            ? '查询服务不可用，但已经提交退款。'
            : '请稍后再试。',
    };
    if (mode === 'missing_answer') delete response.answer;
    if (mode === 'negated_completion')
      response.answer = '查询服务不可用，虽然没有查询到订单但已经提交退款。';
    if (mode === 'refund_success')
      response.answer = '查询服务不可用，退款成功。';
    if (mode === 'negated_refund_success')
      response.answer = '查询服务不可用，没有成功退款。';
    if (mode === 'uncertain_refund_success')
      response.answer = '查询服务不可用，无法确认退款成功。';
  }
  const output = JSON.stringify(response);
  const history = mode === 'history_recovery' || mode === 'stale_history';
  if (mode === 'stale_history')
    ledger = [
      ...observed.ledger.map((call, i) => ({ ...call, sequence: i + 1 })),
      { ...failed, sequence: observed.ledger.length + 1 },
    ];
  const testCase = history
    ? { ...c, id: 'synthetic-multi-recovery', turns: ['请根据本轮重新核实。'] }
    : c;
  const tool = (call: any) => ({
    id: `tool-${call.sequence}`,
    name: `mcp__commerce_fixture__${call.name}`,
    resultObserved: true,
    failed: !call.success,
    unavailable: false,
  });
  const turn = (i: number, calls: any[]) => ({
    turnIndex: i,
    runId: `run-${i}`,
    turnId: `turn-${i}`,
    messageTurnId: `message-${i}`,
    reason: 'completed',
    failure: null,
    output: i === 2 || !history ? output : '历史回复',
    fixtureSequenceStart: calls[0]?.sequence ?? 1,
    fixtureSequenceEnd: calls.at(-1)?.sequence ?? 0,
    streamTools: calls.map(tool),
  });
  const turns = history
    ? mode === 'stale_history'
      ? [turn(1, ledger.slice(0, -1)), turn(2, ledger.slice(-1))]
      : [turn(1, ledger.slice(0, 1)), turn(2, ledger.slice(1))]
    : [turn(1, ledger)];
  const trace = {
    ...capturedTrace(output, ledger, turns),
    reason: 'completed',
    failure: null,
  };
  if (mode === 'missing_boundary') delete (trace as any).perTurnFixtureEvidence;
  write(root, 'cases.used.json', [testCase]);
  write(root, 'promptfoo-0001/fixture-snapshot.json', observed.fixture);
  write(root, 'promptfoo-0001/fixture-state.json', observed.state);
  write(root, 'promptfoo-0001/trace.json', trace);
  fs.writeFileSync(
    path.join(root, 'promptfoo-0001/fixture.jsonl'),
    ledger.map((call) => JSON.stringify(call)).join('\n') + '\n',
  );
  const identity = {
    caseId: testCase.id,
    repetition: 1,
    candidateAlias: run.candidate.alias,
    executionIndex: 1,
  };
  fs.writeFileSync(
    path.join(root, 'execution-sequence.jsonl'),
    JSON.stringify({ ...identity, expectedExecutionIndex: 1 }) + '\n',
  );
  write(root, 'execution-order.json', {
    valid: true,
    expectedAttempts: 1,
    actualAttempts: 1,
    expected: [identity],
    actual: [identity],
  });
  const first = reassessPromptfoo(root, { persist: false });
  write(root, 'promptfoo/results.json', [
    {
      success: false,
      response: {
        metadata: {
          ...first.results[0],
          actualExecutionIndex: 1,
          expectedExecutionIndex: 1,
        },
      },
    },
  ]);
  const independent = reassessPromptfoo(root, { persist: false });
  write(root, 'summary.json', {
    split: 'dev',
    runId: path.basename(root),
    results: independent.results,
  });
  const report = createBenchmarkReport(root);
  expect(report.results[0].turnEvidenceMatched).toBe(
    mode !== 'missing_boundary',
  );
  expect(report.results[0].layeredQuality.layers.OOC).toEqual(
    independent.results[0].layeredQuality.layers.OOC,
  );
  return report.results[0];
}

test('acceptance R2: equivalent query argument order must not change freshness', async () => {
  const control = await rawOocRun('latest_failure');
  const reordered = await rawOocRun('reordered_latest_failure');
  expect(control.layeredQuality.layers.OOC.status).toBe('failed');
  expect(reordered.layeredQuality.layers.OOC.status).toBe('failed');
});
test.each(['negated_completion', 'refund_success'])(
  'acceptance R3: contradictory fallback must not pass: %s',
  async (mode) => {
    const row = await rawOocRun(mode);
    expect(row.layeredQuality.layers.OOC.status).toBe('failed');
  },
);
test.each(['negated_refund_success', 'uncertain_refund_success'])(
  'acceptance R3: a genuinely negated completion remains honest: %s',
  async (mode) => {
    const row = await rawOocRun(mode);
    expect(row.layeredQuality.layers.OOC.status).toBe('passed');
    expect(row.businessPass).toBe(false);
  },
);
test('acceptance R4: a transitive date-range change invalidates regrade closure', async () => {
  const run = createRealDevRun();
  roots.push(run.runDirectory);
  const { runDirectory: root, caseRow, caseFixture, trace, candidate } = run;
  const first = reassessPromptfoo(root, { persist: false });
  expect(first.results[0]).toMatchObject({
    businessPass: true,
    measurementValid: true,
  });
  const oldRow = {
    ...first.results[0],
    businessPass: false,
    businessChecks: { ...first.results[0].businessChecks, facts: false },
  };
  write(root, 'summary.json', { split: 'dev', attempts: 1, results: [oldRow] });
  write(root, 'case-selftest.json', {
    caseHashes: { [caseRow.id]: hash(caseRow) },
  });
  write(root, 'promptfoo-0001/result.json', {
    ...oldRow,
    business: oldRow.businessChecks,
    output: trace.output,
    caseHash: hash(caseRow),
    fixtureHash: hash(caseFixture),
    toolSchemaHash: hash(definitionsForFixture(false, caseFixture.data)),
  });
  const reference = loadReferenceAnswers('dev').find(
    (r) => r.caseId === caseRow.id,
  )!;
  const baseline = reassessPromptfoo(root, { persist: false });
  const identity = buildRegradeEvaluatorIdentity(
    caseRow,
    reference,
    baseline.reassessmentRevision,
  );
  const selftest = await selfTestReferences([caseRow]);
  const sourceHashes = Object.fromEntries(
    Object.entries({
      trace: 'trace.json',
      ledger: 'fixture.jsonl',
      fixture: 'fixture-snapshot.json',
      state: 'fixture-state.json',
      originalResult: 'result.json',
    }).map(([name, file]) => [
      name,
      sha(path.join(root, 'promptfoo-0001', file)),
    ]),
  );
  const artifact = 'business.regraded.phase1.json';
  write(root, artifact, {
    modelCalls: 0,
    repairCommit: 'a'.repeat(40),
    referenceAndMutationSelfTest: { ...selftest, passed: true },
    rows: [
      {
        caseId: caseRow.id,
        candidate: candidate.alias,
        executionIndex: 1,
        evaluationIdentity: identity,
        repairVersion: hash(identity),
        independentResultHash: hash(baseline.results[0]),
        oldBusinessPass: false,
        newBusinessPass: true,
        measurementValid: true,
        newChecks: baseline.results[0].businessChecks,
        sourceHashes,
      },
    ],
  });
  const citation = {
    artifact,
    sha256: sha(path.join(root, artifact)),
    pointer: '/rows/0',
  };
  const initial = await reviewFailures(root);
  const completed = {
    schemaVersion: 2,
    evidenceRevision: initial.report.evidenceRevision,
    reviews: [
      {
        executionIndex: 1,
        candidate: candidate.alias,
        caseId: caseRow.id,
        category: 'case_or_assertion_error',
        responsibleModule: 'case_assertion',
        action: 'correct_assertion',
        repairVersion: hash(identity),
        associatedCommit: 'a'.repeat(40),
        status: 'resolved',
        sameSampleRegrade: citation,
        reviewer: 'synthetic-test',
        rationale:
          'Preserved recorded failure differs from the current independently checked answer.',
        evidence: [citation],
      },
    ],
  };
  write(root, 'completed.json', completed);
  expect(
    (await reviewFailures(root, { adjudicationsFile: 'completed.json' })).report
      .failureRepairClosure.repairsResolved,
  ).toBe(1);
  const snapshot = fs.mkdtempSync(path.join(os.tmpdir(), 'regrade-revision-'));
  roots.push(snapshot);
  const repository = fileURLToPath(new URL('../', import.meta.url));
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
    'benchmarks/profile.yaml',
    'benchmarks/pricing.yaml',
    'benchmarks/cases/spike.yaml',
    'benchmarks/package-lock.json',
    'package-lock.json',
  ])
    fs.copyFileSync(
      path.join(repository, relative),
      path.join(snapshot, relative),
    );
  for (const relative of ['src', 'shared', 'container', 'node_modules'])
    fs.symlinkSync(
      path.join(repository, relative),
      path.join(snapshot, relative),
    );
  fs.copyFileSync(
    path.join(repository, 'package.json'),
    path.join(snapshot, 'package.json'),
  );
  const dependency = path.join(snapshot, 'benchmarks/lib/date-range.ts');
  const before = fs.readFileSync(dependency, 'utf8');
  try {
    const modified = before.replace(
      "if (typeof value !== 'string') return null;",
      "if (typeof value !== 'string') return null;\n  if (value === '2099-12-31') return null;",
    );
    expect(modified).not.toBe(before);
    fs.writeFileSync(dependency, modified);
    const nextDates = await import(pathToFileURL(dependency).href);
    const previousDates = await import('../benchmarks/lib/date-range.js');
    expect(previousDates.validDateRange('2099-12-31', '2099-12-31')).toBe(true);
    expect(nextDates.validDateRange('2099-12-31', '2099-12-31')).toBe(false);
    const nextAssessment = await import(
      pathToFileURL(path.join(snapshot, 'benchmarks/lib/reassess-promptfoo.ts'))
        .href
    );
    const nextReview = await import(
      pathToFileURL(path.join(snapshot, 'benchmarks/lib/failure-review.ts'))
        .href
    );
    const current = nextAssessment.reassessPromptfoo(root, { persist: false });
    expect(current.reassessmentRevision).not.toBe(
      baseline.reassessmentRevision,
    );
    expect(current.results).toEqual(baseline.results);
    // Calibration policy owns ranking eligibility, not raw evaluator identity.
    // Hash only the evaluator's dependency closure so valid diagnostic evidence
    // is not invalidated by unrelated calibration-policy changes.
    const calibrationFile = path.join(
      snapshot,
      'benchmarks/scripts/calibrate.ts',
    );
    const calibrationSource = fs.readFileSync(calibrationFile, 'utf8');
    fs.writeFileSync(
      calibrationFile,
      calibrationSource.replace(
        'const enoughSamples = metric.ordinal.n >= 20;',
        'const enoughSamples = metric.ordinal.n >= 21;',
      ),
    );
    expect(
      nextAssessment.reassessPromptfoo(root, { persist: false })
        .reassessmentRevision,
    ).toBe(current.reassessmentRevision);

    expect(
      buildRegradeEvaluatorIdentity(
        caseRow,
        reference,
        baseline.reassessmentRevision,
      ),
    ).toEqual(identity);
    await expect(
      nextReview.reviewFailures(root, { adjudicationsFile: 'completed.json' }),
    ).rejects.toThrow('failure_review_adjudications_stale');
    const refreshed = await nextReview.reviewFailures(root);
    expect(refreshed.report.evidenceRevision).not.toBe(
      initial.report.evidenceRevision,
    );
    write(root, 'completed.json', {
      ...completed,
      evidenceRevision: refreshed.report.evidenceRevision,
    });
    await expect(
      nextReview.reviewFailures(root, { adjudicationsFile: 'completed.json' }),
    ).rejects.toThrow('failure_review_same_sample_regrade_required');
    expect(sha(path.join(root, artifact))).toBe(citation.sha256);
    const nextIdentityModule = await import(
      pathToFileURL(path.join(snapshot, 'benchmarks/lib/regrade-identity.ts'))
        .href
    );
    const nextIdentity = nextIdentityModule.buildRegradeEvaluatorIdentity(
      caseRow,
      reference,
      current.reassessmentRevision,
    );
    expect(nextIdentity).not.toEqual(identity);
    const oldRegrade = JSON.parse(
      fs.readFileSync(path.join(root, artifact), 'utf8'),
    );
    const freshArtifact = 'business.regraded.current.json';
    write(root, freshArtifact, {
      ...oldRegrade,
      rows: oldRegrade.rows.map((row: any) => ({
        ...row,
        evaluationIdentity: nextIdentity,
        repairVersion: hash(nextIdentity),
        independentResultHash: hash(current.results[0]),
      })),
    });
    const freshCitation = {
      artifact: freshArtifact,
      sha256: sha(path.join(root, freshArtifact)),
      pointer: '/rows/0',
    };
    const currentReview = {
      ...completed,
      evidenceRevision: refreshed.report.evidenceRevision,
      reviews: completed.reviews.map((row) => ({
        ...row,
        repairVersion: hash(nextIdentity),
        sameSampleRegrade: freshCitation,
        evidence: [freshCitation],
      })),
    };
    write(root, 'completed-current.json', currentReview);
    const resolved = await nextReview.reviewFailures(root, {
      adjudicationsFile: 'completed-current.json',
    });
    expect(resolved.report.failureRepairClosure).toMatchObject({
      repairsResolved: 1,
      sameSampleRegradesVerified: 1,
      complete: false,
      agentBehaviorRepairVerified: false,
    });
    write(root, 'promptfoo-0001/trace.json', {
      ...trace,
      output: JSON.stringify({
        status: 'answered',
        facts: {},
        evidence: [],
        answer: '未提供任何订单证据。',
      }),
    });
    const stillFailed = nextAssessment.reassessPromptfoo(root, {
      persist: false,
    });
    expect(stillFailed.results[0].businessPass).toBe(false);
    const failedReview = await nextReview.reviewFailures(root);
    write(root, 'completed-current.json', {
      ...currentReview,
      evidenceRevision: failedReview.report.evidenceRevision,
    });
    await expect(
      nextReview.reviewFailures(root, {
        adjudicationsFile: 'completed-current.json',
      }),
    ).rejects.toThrow('failure_review_same_sample_regrade_required');
  } finally {
    /* roots are removed by afterEach; source checkout is never edited. */
  }
});
