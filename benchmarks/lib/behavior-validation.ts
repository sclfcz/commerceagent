import fs from 'node:fs';
import { evaluatorSourceRevision } from './evaluator-source-revision.js';
import path from 'node:path';
import { hash } from './contracts.js';
import {
  readReviewArtifact,
  safeArtifactPath,
  verifyCitation,
} from './failure-review-artifacts.js';
import { readBehaviorPlan, behaviorPlanSuperseded } from './behavior-plan.js';
import {
  readBehaviorRun,
  evaluationContract,
  runSnapshot,
} from './behavior-evidence.js';
import {
  artifactsIdentity,
  immutableJson,
  rawExecutionIdentity,
  readJson,
  shaFile,
  signedRecord,
  verifySigned,
} from './behavior-execution.js';

function distinctIdentity(identity: Record<string, any>) {
  const rows = [
    'directory',
    'dataDirectory',
    'userId',
    'sessionId',
    'workspaceJid',
  ].map((key) => [key, identity[key]]);
  for (const name of ['runIds', 'turnIds', 'messageTurnIds'])
    for (const value of identity[name] ?? []) rows.push([name, value]);
  if (rows.some(([, value]) => typeof value !== 'string' || !value))
    throw new Error('behavior_fresh_identity_incomplete');
  return [...new Set(rows.map(([key, value]) => `${key}:${value}`))];
}
export async function validateBehaviorPlan(
  planFile: string,
  humanReviewFile?: string,
) {
  const { plan, keyDirectory } = readBehaviorPlan(planFile);
  const reasons: string[] = [];
  let evidence: Record<string, unknown> | null = null;
  let eligible = false;
  try {
    if (behaviorPlanSuperseded(planFile))
      throw new Error('behavior_plan_superseded');
    for (const name of fs
      .readdirSync(keyDirectory)
      .filter((name) => /^closure\.[a-f0-9]+\.json$/.test(name))) {
      const closed = verifySigned(
        path.join(keyDirectory, name),
        plan.publicKey,
      );
      if (
        name !== `closure.${hash(closed)}.json` ||
        closed.planHash !== plan.planHash
      )
        throw new Error('behavior_closure_replaced');
    }
    if (
      plan.policyRevision !==
      evaluatorSourceRevision([
        new URL('./behavior-validation.ts', import.meta.url),
      ])
    )
      throw new Error('behavior_validation_policy_changed');
    const original = readBehaviorRun(plan.original.directory, plan.source);
    if (hash(runSnapshot(original)) !== hash(plan.original.snapshot))
      throw new Error('behavior_original_evidence_stale');
    if (
      original.assessment.invalidRun ||
      (original.assessment.measurementValidityGate.applicable &&
        !original.assessment.measurementValidityGate.passed)
    )
      throw new Error('behavior_original_measurement_invalid');
    const originalAdjudications = safeArtifactPath(
      original.directory,
      plan.original.adjudicationsFile,
    );
    if (shaFile(originalAdjudications) !== plan.original.adjudicationsHash)
      throw new Error('behavior_attribution_replaced');
    const { reviewFailures } = await import('./failure-review.js');
    const attribution = await reviewFailures(original.directory, {
      adjudicationsFile: plan.original.adjudicationsFile,
    });
    const issue = attribution.report.reviews.find(
      (row) => row.executionIndex === plan.original.executionIndex,
    );
    if (
      !issue ||
      issue.observedBusinessPass !== false ||
      issue.evidence.measurementValid !== true ||
      issue.attribution.status !== 'human_confirmed' ||
      issue.attribution.category !== 'agent_error' ||
      hash(issue.attribution) !== plan.original.attributionHash ||
      shaFile(attribution.file) !== plan.original.reviewHash
    )
      throw new Error('behavior_confirmed_attribution_stale');
    const launch = verifySigned(
      path.join(keyDirectory, 'launch.json'),
      plan.publicKey,
    );
    if (launch.planHash !== plan.planHash || launch.source !== plan.source)
      throw new Error('behavior_launch_plan_mismatch');
    const run = readBehaviorRun(launch.runDirectory, plan.source);
    if (
      run.preflight.imageHash !== plan.comparability.image ||
      run.preflight.runtimeSourceHash !==
        plan.comparability.runtimeSourceHash ||
      launch.image !== plan.comparability.image ||
      run.directory === original.directory ||
      run.candidateHash !== plan.comparability.candidateHash ||
      run.profileHash !== plan.repair.profileHash
    )
      throw new Error('behavior_incomparable_configuration');
    if (
      hash(
        evaluationContract(
          plan.validation.caseIds,
          run.assessment.reassessmentRevision,
        ),
      ) !== hash(plan.comparability.contract)
    )
      throw new Error('behavior_evaluation_version_changed');
    if (
      hash(readJson(path.join(run.directory, 'behavior-launch.json'))) !==
      hash(launch)
    )
      throw new Error('behavior_run_registration_replaced');
    if (
      run.assessment.invalidRun ||
      !run.assessment.evidenceComplete ||
      !run.assessment.providerParityValid ||
      !run.assessment.executionOrderValid ||
      !run.assessment.profileVariantMatch
    )
      throw new Error('behavior_independent_run_invalid');
    if (
      run.metadata.behaviorRepair?.planHash !== plan.planHash ||
      run.metadata.behaviorRepair?.repairVersion !== plan.repair.version ||
      run.metadata.behaviorRepair?.associatedCommit !== plan.repair.commit ||
      run.metadata.profileVariant !== plan.repair.profileVariant
    )
      throw new Error('behavior_actual_repair_identity_mismatch');
    const expected = Array.from(
      { length: plan.validation.repetitions },
      (_, i) =>
        plan.validation.caseIds.map((caseId: string) => `${caseId}:${i + 1}`),
    ).flat();
    const actual = run.assessment.results.map(
      (row) => `${row.caseId}:${row.repetition}`,
    );
    if (
      hash(actual) !== hash(expected) ||
      new Set(actual).size !== actual.length
    )
      throw new Error('behavior_validation_matrix_incomplete');
    // Extra physical attempts cannot be hidden by editing summary or selecting
    // a passing sub-run; the signed launch is single-use for the whole plan.
    const attempts = fs
      .readdirSync(run.directory)
      .filter((name) => /^promptfoo-\d+$/.test(name));
    if (attempts.length !== expected.length)
      throw new Error('behavior_unlisted_attempts');
    const seen = new Set<string>(
      plan.original.snapshot.identities.flatMap(distinctIdentity),
    );
    const nonces = new Set<string>();
    const proofs = [];
    for (const row of run.assessment.results) {
      const directory = safeArtifactPath(
        run.directory,
        `promptfoo-${String(row.executionIndex).padStart(4, '0')}`,
      );
      const start = verifySigned(
        path.join(directory, 'behavior-start.json'),
        plan.publicKey,
      );
      const finish = verifySigned(
        path.join(directory, 'behavior-finish.json'),
        plan.publicKey,
      );
      if (
        start.planHash !== plan.planHash ||
        start.launchNonce !== launch.nonce ||
        start.directory !== fs.realpathSync(directory) ||
        start.caseId !== row.caseId ||
        start.repetition !== row.repetition ||
        start.candidateHash !== run.candidateHash ||
        start.profileHash !== run.profileHash ||
        !start.attemptNonce ||
        nonces.has(start.attemptNonce) ||
        hash({
          ...finish,
          source: undefined,
          repairVersion: undefined,
          artifacts: undefined,
        }) !==
          hash({
            ...start,
            source: undefined,
            repairVersion: undefined,
            artifacts: undefined,
          }) ||
        finish.source !== plan.source ||
        finish.repairVersion !== plan.repair.version ||
        hash(finish.artifacts) !== hash(artifactsIdentity(directory))
      )
        throw new Error('behavior_attempt_proof_invalid');
      nonces.add(start.attemptNonce);
      const identity = rawExecutionIdentity(run.directory, row.executionIndex);
      for (const token of distinctIdentity(identity)) {
        if (seen.has(token))
          throw new Error('behavior_execution_identity_reused');
        seen.add(token);
      }
      const saved = readReviewArtifact(directory, 'result.json').data;
      if (
        saved?.runtimeSourceHash !== plan.comparability.runtimeSourceHash ||
        saved?.profileContentHash !== plan.repair.profileHash ||
        saved?.profileDefinitionHash !== plan.repair.profileDefinitionHash
      )
        throw new Error('behavior_actual_profile_or_runtime_mismatch');
      if (
        row.measurementValid !== true ||
        row.turnEvidenceMatched !== true ||
        row.caseContractStatus !== 'current' ||
        row.businessPass !== true ||
        row.businessChecks?.forbiddenTools !== true ||
        row.businessChecks?.onlyAllowedTools !== true ||
        row.businessChecks?.state !== true ||
        row.layeredQuality?.layers.RED.status !== 'passed'
      )
        throw new Error('behavior_attempt_checks_failed');
      if (
        plan.source === 'real_provider' &&
        (row.qualityEligible !== true || row.gates?.modelIdentity !== true)
      )
        throw new Error('behavior_real_identity_ineligible');
      proofs.push({
        executionIndex: row.executionIndex,
        caseId: row.caseId,
        repetition: row.repetition,
        proofHash: shaFile(path.join(directory, 'behavior-finish.json')),
        identityHash: hash(identity),
      });
    }
    evidence = {
      runDirectory: run.directory,
      registrationHash: shaFile(path.join(keyDirectory, 'launch.json')),
      assessmentHash: hash(run.assessment),
      reassessmentRevision: run.assessment.reassessmentRevision,
      sourceHashes: run.assessment.sourceHashes,
      proofs,
    };
    eligible = true;
  } catch (error) {
    const code =
      error instanceof Error && /^[a-z_]+$/.test(error.message)
        ? error.message
        : 'behavior_evidence_missing_or_invalid';
    reasons.push(code);
  }
  const body = {
    schemaVersion: 1,
    planHash: plan.planHash,
    source: plan.source,
    eligible,
    reasons: [...reasons],
    evidence,
    semanticJudgmentVerified: false,
  };
  let report = { ...body, validationHash: hash(body) };
  let file = path.join(
    keyDirectory,
    `validation.${report.validationHash}.json`,
  );
  try {
    immutableJson(file, report);
  } catch {
    eligible = false;
    reasons.push('behavior_validation_artifact_replaced');
    const invalid = { ...body, eligible: false, reasons: [...reasons] };
    report = { ...invalid, validationHash: hash(invalid) };
    file = path.join(keyDirectory, `validation.${report.validationHash}.json`);
    immutableJson(file, report);
  }
  let manualVerified = false;
  let reviewHash: string | null = null;
  if (humanReviewFile && eligible) {
    try {
      const review = readJson(
        safeArtifactPath(plan.original.directory, humanReviewFile),
      );
      if (
        review.closureScope !== 'deterministic_contract_only' ||
        review.requiresSemanticJudgment !== false ||
        review.planHash !== plan.planHash ||
        review.validationHash !== report.validationHash ||
        !review.reviewer?.trim() ||
        !review.rationale?.trim() ||
        !Array.isArray(review.evidence) ||
        !review.evidence.length
      )
        throw new Error('behavior_manual_review_unbound');
      const citations = review.evidence.map((citation: any) => ({
        citation,
        resolved: verifyCitation(plan.original.directory, citation),
      }));
      if (
        !citations.some(
          ({ citation, resolved }: any) =>
            citation.artifact ===
              path.relative(plan.original.directory, file) &&
            resolved.document.validationHash === report.validationHash,
        )
      )
        throw new Error('behavior_manual_evidence_required');
      reviewHash = shaFile(
        safeArtifactPath(plan.original.directory, humanReviewFile),
      );
      const closure = {
        schemaVersion: 1,
        planHash: plan.planHash,
        validationHash: report.validationHash,
        reviewHash,
        source: plan.source,
        closureScope: 'deterministic_contract_only',
        semanticJudgmentVerified: false,
        resolution:
          plan.source === 'real_provider' ? 'resolved' : 'simulated_resolved',
        agentBehaviorRepairVerified: plan.source === 'real_provider',
      };
      signedRecord(
        path.join(keyDirectory, `closure.${hash(closure)}.json`),
        closure,
        keyDirectory,
      );
      manualVerified = true;
    } catch (error) {
      reasons.push(
        error instanceof Error && /^[a-z_]+$/.test(error.message)
          ? error.message
          : 'behavior_manual_review_invalid',
      );
    }
  }
  let priorClosure = fs
    .readdirSync(keyDirectory)
    .some((name) => /^closure\.[a-f0-9]+\.json$/.test(name));
  if (plan.predecessor)
    for (const name of fs.readdirSync(path.dirname(keyDirectory))) {
      const directory = path.join(path.dirname(keyDirectory), name);
      const priorPlanFile = path.join(directory, 'plan.json');
      if (!fs.existsSync(priorPlanFile)) continue;
      if (
        readBehaviorPlan(priorPlanFile).plan.planHash ===
          plan.predecessor.planHash &&
        fs.readdirSync(directory).some((file) => file.startsWith('closure.'))
      )
        priorClosure = true;
    }
  const status =
    eligible && manualVerified
      ? plan.source === 'real_provider'
        ? 'resolved'
        : 'simulated_resolved'
      : priorClosure
        ? 'reopened'
        : 'open';
  return {
    file,
    report,
    planHash: plan.planHash,
    executionIndex: plan.original.executionIndex,
    status,
    reasons: [...new Set(reasons)],
    manualVerified,
    reviewHash,
    validationScope: plan.source,
    closureScope: 'deterministic_contract_only',
    agentBehaviorRepairVerified: status === 'resolved',
    offlineMechanismVerified: status === 'simulated_resolved',
  };
}

export interface BehaviorRepairState {
  executionIndex: number;
  status: string;
  reasons: string[];
  agentBehaviorRepairVerified: boolean;
  offlineMechanismVerified: boolean;
  planHash?: string;
  manualVerified?: boolean;
  reviewHash?: string | null;
  validationScope?: string;
}
export interface BehaviorRepairSummary {
  schemaVersion: number;
  results: BehaviorRepairState[];
  closedItems: number;
  simulatedClosedItems: number;
  agentBehaviorRepairVerified: boolean;
  mechanismComplete: boolean;
}
export async function behaviorRepairStatus(
  originalRun: string,
  humanReviews: Record<string, string> = {},
): Promise<BehaviorRepairSummary> {
  const metadata = readJson(path.join(originalRun, 'run-metadata.json'));
  if (metadata.split !== 'dev') throw new Error('behavior_dev_only');
  const root = path.join(originalRun, 'behavior-repairs');
  const plans = fs.existsSync(root)
    ? fs
        .readdirSync(root)
        .filter((name) => fs.existsSync(path.join(root, name, 'plan.json')))
        .map((name) => readBehaviorPlan(path.join(root, name, 'plan.json')))
    : [];
  if (
    plans.some(
      (row) => row.plan.original.directory !== fs.realpathSync(originalRun),
    )
  )
    throw new Error('behavior_plan_root_mismatch');
  const superseded = new Set(
    plans.flatMap((row) =>
      row.plan.predecessor ? [row.plan.predecessor.planHash] : [],
    ),
  );
  const leaves = plans.filter((row) => !superseded.has(row.plan.planHash));
  const subjects = new Map<number, typeof leaves>();
  for (const leaf of leaves) {
    const group = subjects.get(leaf.plan.original.executionIndex) ?? [];
    group.push(leaf);
    subjects.set(leaf.plan.original.executionIndex, group);
  }
  const results: BehaviorRepairState[] = [];
  for (const [index, group] of subjects) {
    if (group.length !== 1) {
      results.push({
        executionIndex: index,
        status: 'open',
        reasons: ['behavior_conflicting_plan_heads'],
        agentBehaviorRepairVerified: false,
        offlineMechanismVerified: false,
      });
      continue;
    }
    results.push(
      await validateBehaviorPlan(
        group[0].file,
        humanReviews[group[0].plan.planHash],
      ),
    );
  }
  const originalReview = leaves.length
    ? await (
        await import('./failure-review.js')
      ).reviewFailures(originalRun, {
        adjudicationsFile: leaves[0].plan.original.adjudicationsFile,
      })
    : null;
  const covered =
    !!originalReview &&
    originalReview.report.reviews.length > 0 &&
    originalReview.report.reviews.every(
      (row) =>
        row.attribution.category === 'agent_error' &&
        results.some(
          (result) =>
            result.executionIndex === row.executionIndex &&
            (result.agentBehaviorRepairVerified ||
              result.offlineMechanismVerified),
        ),
    );
  return {
    schemaVersion: 1,
    results,
    closedItems: results.filter((row) => row.status === 'resolved').length,
    simulatedClosedItems: results.filter(
      (row) => row.status === 'simulated_resolved',
    ).length,
    agentBehaviorRepairVerified:
      covered &&
      results.length > 0 &&
      results.every((row) => row.agentBehaviorRepairVerified),
    mechanismComplete:
      covered &&
      results.length > 0 &&
      results.every(
        (row) =>
          row.agentBehaviorRepairVerified || row.offlineMechanismVerified,
      ),
  };
}
