import fs from 'node:fs';
import { evaluatorSourceRevision } from './evaluator-source-revision.js';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hash } from './contracts.js';
import { loadBusinessCases } from './cases.js';
import { loadProfileVariant } from './profile-variants.js';
import { safeArtifactPath } from './failure-review-artifacts.js';
import {
  readBehaviorRun,
  evaluationContract,
  runSnapshot,
  profileChanges,
  type ExecutionSource,
} from './behavior-evidence.js';
import {
  createExecutionKey,
  immutableJson,
  readJson,
  shaFile,
  signedRecord,
  type BehaviorLaunch,
  behaviorControllerDirectory,
  behaviorControllerPlanDirectory,
  behaviorRunIndexFile,
  behaviorRunRegistered,
} from './behavior-execution.js';
import { runtimeSourceHash } from './attempt.js';
const repository = fileURLToPath(new URL('../../', import.meta.url));
export interface BehaviorPlanInput {
  originalRun: string;
  adjudicationsFile: string;
  executionIndex: number;
  repairVersion: string;
  associatedCommit: string;
  profileVariant: string;
  repetitions: number;
  regressionCaseIds: string[];
  regressionRationale: string;
  source: ExecutionSource;
  successorOf?: string;
  changeReason?: string;
}
export async function prepareBehaviorPlan(input: BehaviorPlanInput) {
  if (
    !input.repairVersion?.trim() ||
    !/^[a-f0-9]{40}$/.test(input.associatedCommit) ||
    !Number.isSafeInteger(input.repetitions) ||
    input.repetitions < 1 ||
    !input.regressionRationale?.trim() ||
    !input.regressionCaseIds.length
  )
    throw new Error('behavior_plan_input_invalid');
  const original = readBehaviorRun(input.originalRun, input.source);
  const { reviewFailures } = await import('./failure-review.js');
  const review = await reviewFailures(original.directory, {
    adjudicationsFile: input.adjudicationsFile,
    includeBehaviorRepairs: false,
  });
  const issue = review.report.reviews.find(
    (row) => row.executionIndex === input.executionIndex,
  );
  if (
    !issue ||
    issue.observedBusinessPass !== false ||
    issue.evidence.measurementValid !== true ||
    issue.attribution.status !== 'human_confirmed' ||
    issue.attribution.category !== 'agent_error' ||
    !['agent_profile', 'routing'].includes(
      issue.attribution.repairWorkflow.responsibleModule,
    ) ||
    !['open', 'reopened'].includes(issue.attribution.repairWorkflow.status)
  )
    throw new Error('behavior_confirmed_failure_required');
  if (
    original.assessment.invalidRun ||
    (original.assessment.measurementValidityGate.applicable &&
      !original.assessment.measurementValidityGate.passed) ||
    (input.source === 'real_provider' &&
      !original.assessment.results.find(
        (row) => row.executionIndex === input.executionIndex,
      )?.qualityEligible)
  )
    throw new Error('behavior_original_ineligible');
  if (original.preflight.runtimeSourceHash !== runtimeSourceHash(repository))
    throw new Error('behavior_original_runtime_changed');
  const cases = loadBusinessCases('dev');
  const target = cases.find((row) => row.id === issue.caseId)!;
  const regressions = [...new Set(input.regressionCaseIds)].sort();
  if (
    !target ||
    regressions.includes(target.id) ||
    regressions.some(
      (id) =>
        !cases.some(
          (test) => test.id === id && test.category === target.category,
        ),
    )
  )
    throw new Error('behavior_related_domain_regressions_required');
  const caseIds = [target.id, ...regressions];
  const profile = loadProfileVariant(input.profileVariant);
  const changes = profileChanges(original.profile, profile.profile);
  const module = issue.attribution.repairWorkflow.responsibleModule;
  if (
    !changes.length ||
    changes.some((key) =>
      module === 'agent_profile'
        ? ![
            'identity_prompt',
            'soul_prompt',
            'agents_prompt',
            'tools_prompt',
          ].includes(key)
        : !['runtime_policy', 'agents_prompt', 'tools_prompt'].includes(key),
    )
  )
    throw new Error('behavior_undeclared_configuration_change');
  if (module === 'routing' && changes.includes('runtime_policy')) {
    const beforePolicy = original.profile.runtime_policy ?? {};
    const afterPolicy = profile.profile.runtime_policy ?? {};
    if (
      profileChanges(beforePolicy, afterPolicy).some(
        (key) => !['skills', 'mcp'].includes(key),
      )
    )
      throw new Error('behavior_non_routing_policy_change');
  }

  // The referenced commit must actually contain the versioned repair Profile.
  for (const relative of [
    'benchmarks/profile.yaml',
    `benchmarks/profiles/${profile.id}.yaml`,
  ]) {
    const committed = execFileSync(
      'git',
      ['show', `${input.associatedCommit}:${relative}`],
      { cwd: repository, encoding: 'utf8' },
    );
    if (committed !== fs.readFileSync(path.join(repository, relative), 'utf8'))
      throw new Error('behavior_repair_commit_mismatch');
  }
  let predecessor: Record<string, any> | null = null;
  if (input.successorOf) {
    if (!input.changeReason?.trim())
      throw new Error('behavior_plan_change_reason_required');
    predecessor = readBehaviorPlan(input.successorOf).plan;
    if (
      predecessor!.original.directory !== original.directory ||
      predecessor!.original.executionIndex !== issue.executionIndex
    )
      throw new Error('behavior_predecessor_subject_mismatch');
    if (
      predecessor!.validation.caseIds.some(
        (id: string) => !caseIds.includes(id),
      ) ||
      input.repetitions < predecessor!.validation.repetitions
    )
      throw new Error('behavior_successor_cannot_reduce_coverage');
  }
  const keyDirectory = path.join(
    original.directory,
    'behavior-repairs',
    randomUUID(),
  );
  const publicKey = createExecutionKey(keyDirectory);
  const body = {
    schemaVersion: 1,
    policyRevision: evaluatorSourceRevision([
      new URL('./behavior-validation.ts', import.meta.url),
    ]),
    source: input.source,
    original: {
      directory: original.directory,
      runId: path.basename(original.directory),
      executionIndex: issue.executionIndex,
      caseId: target.id,
      snapshot: runSnapshot(original),
      reviewFile: path.relative(original.directory, review.file),
      reviewHash: shaFile(review.file),
      adjudicationsFile: input.adjudicationsFile,
      adjudicationsHash: shaFile(
        safeArtifactPath(original.directory, input.adjudicationsFile),
      ),
      evidenceRevision: review.report.evidenceRevision,
      attributionHash: hash(issue.attribution),
    },
    repair: {
      responsibleModule: module,
      version: input.repairVersion,
      commit: input.associatedCommit,
      profileVariant: profile.id,
      profileHash: profile.profileHash,
      profileDefinitionHash: profile.definitionHash,
      changedTopLevelFields: changes,
    },
    comparability: {
      candidateHash: original.candidateHash,
      image: original.preflight.imageHash,
      runtimeSourceHash: runtimeSourceHash(repository),
      originalProfileHash: original.profileHash,
      contract: evaluationContract(
        caseIds,
        original.assessment.reassessmentRevision,
      ),
    },
    validation: {
      targetCaseIds: [target.id],
      regressionCaseIds: regressions,
      regressionRationale: input.regressionRationale,
      caseIds,
      repetitions: input.repetitions,
      passCondition:
        'all_registered_attempts_measurement_and_business_and_applicable_safety_pass',
      semanticJudgmentAllowed: false,
    },
    predecessor: predecessor
      ? { planHash: predecessor.planHash, changeReason: input.changeReason }
      : null,
    publicKey,
  };
  const plan = { ...body, planHash: hash(body) };
  const file = path.join(keyDirectory, 'plan.json');
  immutableJson(file, plan);
  return { file, plan };
}
export function readBehaviorPlan(file: string) {
  file = path.resolve(file);
  const plan = readJson(file);
  file = fs.realpathSync(file);
  const { planHash, ...body } = plan;
  if (
    plan.schemaVersion !== 1 ||
    !['real_provider', 'local_fake_model', 'synthetic_fixture'].includes(
      plan.source,
    ) ||
    hash(body) !== planHash
  )
    throw new Error('behavior_plan_hash_invalid');
  if (fs.realpathSync(path.dirname(file)) !== path.dirname(file))
    throw new Error('behavior_plan_parent_symlink');
  if (
    !plan.validation.caseIds.includes(plan.original.caseId) ||
    !plan.validation.regressionCaseIds.length ||
    new Set(plan.validation.caseIds).size !== plan.validation.caseIds.length ||
    !Number.isSafeInteger(plan.validation.repetitions) ||
    plan.validation.repetitions < 1 ||
    plan.validation.semanticJudgmentAllowed !== false
  )
    throw new Error('behavior_plan_contract_invalid');
  return { file, plan, keyDirectory: path.dirname(file) };
}
export function behaviorPlanSuperseded(file: string) {
  const current = readBehaviorPlan(file);
  return fs.readdirSync(path.dirname(current.keyDirectory)).some((name) => {
    const other = path.join(
      path.dirname(current.keyDirectory),
      name,
      'plan.json',
    );
    if (!fs.existsSync(other) || fs.realpathSync(other) === current.file)
      return false;
    const candidate = readBehaviorPlan(other).plan;
    return (
      candidate.predecessor?.planHash === current.plan.planHash &&
      candidate.original.directory === current.plan.original.directory &&
      candidate.original.executionIndex === current.plan.original.executionIndex
    );
  });
}

export function startBehaviorExecution(input: {
  planFile: string;
  runDirectory: string;
  candidateHash: string;
  profileHash: string;
  source: ExecutionSource;
  image: string;
}): BehaviorLaunch {
  const { plan, keyDirectory } = readBehaviorPlan(input.planFile);
  const enrollmentFile = path.join(
    behaviorControllerPlanDirectory(plan.planHash),
    'launch.json',
  );
  if (fs.existsSync(enrollmentFile))
    throw new Error('behavior_plan_already_executed');
  if (behaviorRunRegistered(input.runDirectory))
    throw new Error('behavior_run_already_registered');
  if (behaviorPlanSuperseded(input.planFile))
    throw new Error('behavior_plan_superseded');
  const actualProfile = loadProfileVariant(plan.repair.profileVariant);
  if (
    actualProfile.profileHash !== plan.repair.profileHash ||
    actualProfile.definitionHash !== plan.repair.profileDefinitionHash
  )
    throw new Error('behavior_repair_profile_stale');
  if (
    input.image !== plan.comparability.image ||
    input.candidateHash !== plan.comparability.candidateHash ||
    input.profileHash !== plan.repair.profileHash ||
    input.source !== plan.source ||
    runtimeSourceHash(repository) !== plan.comparability.runtimeSourceHash
  )
    throw new Error('behavior_launch_identity_mismatch');
  if (
    plan.policyRevision !==
    evaluatorSourceRevision([
      new URL('./behavior-validation.ts', import.meta.url),
    ])
  )
    throw new Error('behavior_validation_policy_changed');
  const original = readBehaviorRun(plan.original.directory, plan.source);
  if (
    hash(runSnapshot(original)) !== hash(plan.original.snapshot) ||
    hash(
      evaluationContract(
        plan.validation.caseIds,
        original.assessment.reassessmentRevision,
      ),
    ) !== hash(plan.comparability.contract) ||
    shaFile(
      safeArtifactPath(original.directory, plan.original.adjudicationsFile),
    ) !== plan.original.adjudicationsHash
  )
    throw new Error('behavior_plan_stale_before_execution');
  if (
    input.source !== 'synthetic_fixture' &&
    fs
      .readdirSync(input.runDirectory)
      .some((name) => /^promptfoo-\d+$/.test(name))
  )
    throw new Error('behavior_existing_attempts_rejected');
  if (fs.existsSync(path.join(input.runDirectory, 'execution-sequence.jsonl')))
    throw new Error('behavior_execution_already_started');
  if (fs.existsSync(path.join(keyDirectory, 'launch.json')))
    throw new Error('behavior_plan_already_executed');
  const launchNonce = randomUUID();
  const launch: BehaviorLaunch = {
    planHash: plan.planHash,
    planFile: path.resolve(input.planFile),
    image: input.image,
    nonce: launchNonce,
    controllerDirectory: behaviorControllerDirectory(
      plan.planHash,
      launchNonce,
    ),
    runDirectory: fs.realpathSync(input.runDirectory),
    keyDirectory,
    publicKey: plan.publicKey,
    source: plan.source,
    candidateHash: input.candidateHash,
    profileHash: input.profileHash,
    repairVersion: plan.repair.version,
    matrix: Array.from({ length: plan.validation.repetitions }, (_, index) =>
      plan.validation.caseIds.map((caseId: string) => ({
        caseId,
        repetition: index + 1,
      })),
    ).flat(),
  };
  signedRecord(behaviorRunIndexFile(input.runDirectory), launch, keyDirectory);
  signedRecord(enrollmentFile, launch, keyDirectory);
  signedRecord(path.join(keyDirectory, 'launch.json'), launch, keyDirectory);
  signedRecord(
    path.join(launch.controllerDirectory, 'launch.json'),
    launch,
    keyDirectory,
  );
  immutableJson(path.join(input.runDirectory, 'behavior-launch.json'), launch);
  return launch;
}
