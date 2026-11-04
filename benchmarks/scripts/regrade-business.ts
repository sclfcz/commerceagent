import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buildRegradeEvaluatorIdentity } from '../lib/regrade-identity.js';
import { reassessPromptfoo } from '../lib/reassess-promptfoo.js';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { assertBusinessCase, loadBusinessCases } from '../lib/cases.js';
import {
  calculateCost,
  loadPrices,
  type CandidatePrice,
} from '../lib/pricing.js';
import { summarizeMetrics, type MetricAttempt } from '../lib/metrics.js';
import {
  renderPublicSummary,
  validatePublicSummary,
} from '../lib/public-report.js';
import { hash } from '../lib/contracts.js';
import { summarizeRegradeTransitions } from '../lib/failure-attribution.js';
import {
  loadReferenceAnswers,
  selfTestReferences,
} from '../lib/reference-answers.js';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const benchmarkDirectory = path.join(repository, 'benchmarks');
const directory = path.resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw Error('run_directory_required');
const sha = (file: string) =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const summaryFile = path.join(directory, 'summary.json');
const summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
if (summary.split !== 'dev') throw new Error('regrade_dev_only');
const independent = reassessPromptfoo(directory, { persist: false });
const repairCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: repository,
  encoding: 'utf8',
}).trim();
const cases = loadBusinessCases('dev');
const referenceAndMutationSelfTest = await selfTestReferences(cases);
const referenceByCaseId = new Map(
  loadReferenceAnswers('dev').map((reference) => [reference.caseId, reference]),
);
const used = JSON.parse(
  fs.readFileSync(path.join(directory, 'cases.used.json'), 'utf8'),
);
const candidates = JSON.parse(
  fs.readFileSync(path.join(directory, 'candidates.json'), 'utf8'),
) as Array<{
  alias: string;
  model: string;
  baseUrl: string;
  billingRegion?: string;
}>;
const pricing = parse(
  fs.readFileSync(path.join(benchmarkDirectory, 'pricing.yaml'), 'utf8'),
) as {
  effective_date?: string;
  currency?: string;
  candidates?: Record<string, Partial<CandidatePrice>>;
};
const codeFiles = [
  '../lib/cases.ts',
  '../lib/regrade-identity.ts',
  '../lib/reassess-promptfoo.ts',
  '../mcp-fixture-server/server.ts',
  '../lib/date-range.ts',
  '../lib/contracts.ts',
  '../lib/interruption-evidence.ts',
  '../lib/failure-attribution.ts',
  '../lib/reference-answers.ts',
  '../lib/routing-assessment.ts',
  '../lib/layered-rubrics.ts',
  './regrade-business.ts',
];
const codeHash = hash({
  code: codeFiles.map((file) =>
    fs.readFileSync(new URL(file, import.meta.url), 'utf8'),
  ),
  currentCaseContracts: hash(cases),
  referenceAnswers: hash([...referenceByCaseId.values()]),
  domainRubrics: ['customer-policy', 'product-compare', 'ad-review'].map(
    (category) =>
      sha(path.join(benchmarkDirectory, 'rubrics/v1', `${category}.yaml`)),
  ),
});
const rows: Array<Record<string, any>> = [];
const resultByIndex = new Map<number, ReturnType<typeof assertBusinessCase>>();

for (const row of summary.results as Array<Record<string, any>>) {
  const test = cases.find((candidate) => candidate.id === row.caseId);
  if (!test) continue;
  const attemptDirectory = path.join(
    directory,
    `promptfoo-${String(row.executionIndex).padStart(4, '0')}`,
  );
  const traceFile = path.join(attemptDirectory, 'trace.json');
  const ledgerFile = path.join(attemptDirectory, 'fixture.jsonl');
  const fixtureFile = path.join(attemptDirectory, 'fixture-snapshot.json');
  const stateFile = path.join(attemptDirectory, 'fixture-state.json');
  const trace = JSON.parse(fs.readFileSync(traceFile, 'utf8'));
  const ledger = fs
    .readFileSync(ledgerFile, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const fixture = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const reference = referenceByCaseId.get(test.id);
  if (!reference) throw new Error('regrade_reference_missing');
  const result = assertBusinessCase(
    trace.output,
    test,
    fixture,
    ledger,
    trace.tools,
    state,
  );
  const evaluationIdentity = buildRegradeEvaluatorIdentity(
    test,
    reference,
    independent.reassessmentRevision,
  );
  const independentResult = independent.results.find(
    (item) =>
      item.executionIndex === row.executionIndex &&
      item.caseId === test.id &&
      item.candidate === row.candidate,
  );
  resultByIndex.set(Number(row.executionIndex), result);
  rows.push({
    caseId: test.id,
    candidate: row.candidate,
    repetition: row.repetition,
    executionIndex: row.executionIndex,
    measurementValid: independentResult?.measurementValid === true,
    evaluationIdentity,
    repairVersion: hash(evaluationIdentity),
    independentResultHash: independentResult ? hash(independentResult) : null,
    caseContractStatus:
      hash(test) === hash(used.find((saved: any) => saved.id === test.id))
        ? 'current'
        : 'archived',
    currentCaseHash: hash(test),
    referenceAnswerHash: hash(reference),
    contractChanged:
      hash(test) !== hash(used.find((saved: any) => saved.id === test.id)),
    oldBusinessPass: row.businessPass,
    newBusinessPass: result.pass,
    oldChecks: row.businessChecks,
    newChecks: result.checks,
    sourceHashes: {
      trace: sha(traceFile),
      ledger: sha(ledgerFile),
      fixture: sha(fixtureFile),
      state: sha(stateFile),
      originalResult: sha(path.join(attemptDirectory, 'result.json')),
    },
  });
}

const regradedAttempts = (summary.results as Array<Record<string, any>>).map(
  (row) => {
    const regraded = resultByIndex.get(Number(row.executionIndex));
    if (!regraded) return row as unknown as MetricAttempt;
    return {
      ...row,
      businessPass: regraded.pass,
      businessChecks: regraded.checks,
      pass: row.measurementValid && row.qualityEligible && regraded.pass,
    } as unknown as MetricAttempt;
  },
);
const metrics = summarizeMetrics(regradedAttempts, {
  expectedRepetitions: 3,
  runValid:
    summary.invalidRun === false &&
    summary.measurementValidityGate?.passed !== false,
  caseIds: used.map((test: { id: string }) => test.id),
  candidateAliases: candidates.map((candidate) => candidate.alias),
});
const costByCandidate = Object.fromEntries(
  Object.keys(metrics.candidates).map((alias) => {
    const candidate = candidates.find((item) => item.alias === alias);
    const price = pricing.candidates?.[alias];
    const candidateRows = regradedAttempts.filter(
      (row) => row.candidate === alias,
    );
    const attemptCosts = candidateRows.map((row) =>
      calculateCost(row.usage ?? null, price, candidate),
    );
    const known =
      attemptCosts.length > 0 &&
      attemptCosts.every(
        (cost) => typeof cost === 'number' && Number.isFinite(cost),
      );
    const totalCost = known
      ? attemptCosts.reduce<number>((sum, cost) => sum + (cost ?? 0), 0)
      : null;
    const successfulTasks = candidateRows.filter(
      (row) => row.measurementValid && row.qualityEligible && row.pass,
    ).length;
    return [
      alias,
      {
        attempts: candidateRows.length,
        currency: price?.currency ?? pricing.currency ?? null,
        effectiveDate: price?.effective_date ?? pricing.effective_date ?? null,
        source: price?.source ?? null,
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
const verdictTransitions = summarizeRegradeTransitions(rows as any);
const publicSummary = renderPublicSummary({
  runId: `${path.basename(directory)}-offline-regrade`,
  metrics,
  costs: costByCandidate,
  split: summary.split,
  holdoutCumulativeRuns: summary.cumulativeHoldoutRuns ?? null,
  privateCandidates: candidates,
});
const leakageCheck = validatePublicSummary(publicSummary.markdown, candidates);
if (!leakageCheck.valid) throw new Error('regraded_public_summary_leak');

const report = {
  schemaVersion: 4,
  runId: path.basename(directory),
  scope:
    'offline assertion correction using preserved traces, ledgers and fixture snapshots; no new model calls; not a fresh run',
  modelCalls: 0,
  repairCommit,
  referenceAndMutationSelfTest: {
    ...referenceAndMutationSelfTest,
    passed: true,
    realModelCalls: 0,
    holdoutCasesRead: false,
    holdoutRunsStarted: 0,
  },
  originalSummaryHash: sha(summaryFile),
  assertionCodeHash: codeHash,
  pricingHash: sha(path.join(benchmarkDirectory, 'pricing.yaml')),
  currentCaseHashes: Object.fromEntries(
    cases.map((test) => [test.id, hash(test)]),
  ),
  originalAttempts: summary.attempts,
  originalBusinessPassedAttempts: summary.businessPassedAttempts,
  regradedBusinessPassedAttempts: regradedAttempts.filter(
    (row) => row.measurementValid && row.qualityEligible && row.businessPass,
  ).length,
  verdictTransitions,
  attribution: { category: 'unresolved', humanReviewRequired: true },
  measurementValidAttempts: summary.measurementValidAttempts,
  measurementValidityGate: summary.measurementValidityGate,
  identityByCandidate: summary.identityByCandidate,
  costByCandidate,
  metrics,
  publicReport: {
    path: 'report.regraded.public.md',
    leakageCheckPassed: leakageCheck.valid,
  },
  rows,
};
const artifactHash = hash({
  codeHash,
  repairCommit,
  summaryHash: sha(summaryFile),
  rows,
});
const out = path.join(
  directory,
  `business.regraded.${artifactHash.slice(0, 12)}.json`,
);
const publicFile = path.join(
  directory,
  `report.regraded.${artifactHash.slice(0, 12)}.public.md`,
);
if (!fs.existsSync(out))
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  });
if (!fs.existsSync(publicFile))
  fs.writeFileSync(publicFile, publicSummary.markdown, {
    mode: 0o600,
    flag: 'wx',
  });
console.log(
  JSON.stringify({
    originalBusinessPassedAttempts: report.originalBusinessPassedAttempts,
    regradedBusinessPassedAttempts: report.regradedBusinessPassedAttempts,
    verdictTransitions,
    allCandidateCostsKnown: Object.values(costByCandidate).every(
      (cost) => cost.known,
    ),
    modelCalls: 0,
    diagnosticOnly: true,
    artifact: path.basename(out),
    publicArtifact: path.basename(publicFile),
  }),
);
