import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  EvidenceCitation,
  HumanAdjudication,
} from './failure-attribution.js';
import { hash } from './contracts.js';
import { RESPONSIBLE_MODULES } from './failure-attribution.js';

export function safeArtifactPath(root: string, relative: string): string {
  if (
    !relative ||
    path.isAbsolute(relative) ||
    relative.includes('\\') ||
    relative
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          part.toLowerCase().includes('holdout'),
      )
  )
    throw new Error('failure_review_artifact_path_invalid');
  let resolved = path.resolve(root);
  for (const part of relative.split('/')) {
    resolved = path.join(resolved, part);
    if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink())
      throw new Error('failure_review_artifact_symlink');
  }
  return resolved;
}

export function readReviewArtifact(root: string, relative: string) {
  const file = safeArtifactPath(root, relative);
  if (!fs.existsSync(file))
    return { data: null, sha256: null, error: 'missing' };
  if (!fs.lstatSync(file).isFile())
    return { data: null, sha256: null, error: 'not_a_file' };
  const bytes = fs.readFileSync(file);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  try {
    const text = bytes.toString('utf8');
    const data = relative.endsWith('.jsonl')
      ? text
          .split('\n')
          .filter((line) => line.trim())
          .map((line) => JSON.parse(line))
      : JSON.parse(text);
    return { data, sha256, error: null };
  } catch {
    return { data: null, sha256, error: 'invalid_json' };
  }
}

function resolvePointer(
  data: unknown,
  pointer: string,
): { found: boolean; value?: unknown } {
  if (!pointer.startsWith('/') || /~(?![01])/.test(pointer))
    return { found: false };
  let value = data;
  for (const component of pointer.slice(1).split('/')) {
    const key = component.replace(/~1/g, '/').replace(/~0/g, '~');
    if (
      !value ||
      typeof value !== 'object' ||
      !Object.hasOwn(value, key) ||
      (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key))
    )
      return { found: false };
    value = (value as Record<string, unknown>)[key];
  }
  return { found: true, value };
}

export function verifyCitation(root: string, citation: EvidenceCitation) {
  if (
    !citation ||
    typeof citation.artifact !== 'string' ||
    typeof citation.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(citation.sha256) ||
    typeof citation.pointer !== 'string'
  )
    throw new Error('failure_review_citation_invalid');
  const artifact = readReviewArtifact(root, citation.artifact);
  const resolved = resolvePointer(artifact.data, citation.pointer);
  if (artifact.error || artifact.sha256 !== citation.sha256 || !resolved.found)
    throw new Error('failure_review_citation_unverified');
  return { document: artifact.data, value: resolved.value };
}

export function readAdjudications(
  root: string,
  relative: string,
  evidenceRevision: string,
  attempts: Array<{
    executionIndex: number;
    candidate: string;
    caseId: string;
  }>,
  regradeBindings: Map<
    number,
    {
      evaluationIdentity: Record<string, unknown>;
      independentResult: Record<string, any> | null;
    }
  > = new Map(),
) {
  const artifact = readReviewArtifact(root, relative);
  const document = artifact.data as Record<string, any> | null;
  if (
    artifact.error ||
    document?.schemaVersion !== 2 ||
    !Array.isArray(document.reviews)
  )
    throw new Error('failure_review_adjudications_invalid');
  if (document.evidenceRevision !== evidenceRevision)
    throw new Error('failure_review_adjudications_stale');
  const decisions = new Map<number, HumanAdjudication>();
  const seen = new Set<number>();
  for (const row of document.reviews as Array<
    HumanAdjudication & { category: string | null }
  >) {
    if (!row || typeof row !== 'object')
      throw new Error('failure_review_adjudication_invalid');
    const attempt = attempts.find(
      (item) => item.executionIndex === row.executionIndex,
    );
    if (
      !attempt ||
      seen.has(row.executionIndex) ||
      attempt.candidate !== row.candidate ||
      attempt.caseId !== row.caseId
    )
      throw new Error('failure_review_adjudication_subject_mismatch');
    seen.add(row.executionIndex);
    if (row.category === null) {
      if (
        row.reviewer ||
        row.rationale ||
        !Array.isArray(row.evidence) ||
        row.evidence.length ||
        row.responsibleModule !== 'unresolved' ||
        row.action !== 'needs_investigation' ||
        row.repairVersion !== null ||
        row.associatedCommit !== null ||
        row.status !== 'unresolved' ||
        row.sameSampleRegrade !== null
      )
        throw new Error('failure_review_adjudication_incomplete');
      continue;
    }
    if (!Array.isArray(row.evidence) || !row.evidence.length)
      throw new Error('failure_review_adjudication_evidence_required');
    if (
      !RESPONSIBLE_MODULES.includes(row.responsibleModule) ||
      typeof row.action !== 'string' ||
      !row.action.trim() ||
      !['unresolved', 'open', 'resolved', 'reopened'].includes(row.status) ||
      (row.category === 'unresolved' &&
        (row.responsibleModule !== 'unresolved' || row.status !== 'unresolved'))
    )
      throw new Error('failure_review_repair_fields_invalid');
    const responsibleModules: Record<string, string[]> = {
      measurement_error: ['measurement'],
      data_or_fixture_error: ['fixture'],
      case_or_assertion_error: ['case_assertion'],
      judge_input_or_prompt_error: ['judge_input'],
      rubric_error: ['rubric'],
      agent_error: ['agent_profile', 'routing'],
      unresolved: ['unresolved'],
    };
    if (!responsibleModules[row.category]?.includes(row.responsibleModule))
      throw new Error('failure_review_responsible_module_category_mismatch');
    const ownPrefix = `promptfoo-${String(row.executionIndex).padStart(4, '0')}/`;
    let scopedJudgeEvidence = false;
    let scopedObservedEvidence = false;
    let scopedRubricEvidence = false;
    if (row.status === 'resolved' && row.responsibleModule !== 'case_assertion')
      throw new Error(
        'failure_review_behavior_repair_requires_fresh_execution',
      );
    let sameSampleRegradeVerified = false;
    for (const citation of row.evidence) {
      const resolved = verifyCitation(root, citation);
      if (
        citation.artifact.startsWith('promptfoo-') &&
        !citation.artifact.startsWith(ownPrefix)
      )
        throw new Error('failure_review_citation_subject_mismatch');
      if (
        citation.artifact === 'cases.used.json' ||
        citation.artifact === 'summary.json'
      ) {
        const parts = citation.pointer.slice(1).split('/');
        const subject =
          citation.artifact === 'cases.used.json'
            ? resolved.document?.[parts[0]]
            : resolved.document?.results?.[parts[1]];
        if (
          citation.artifact === 'cases.used.json'
            ? subject?.id !== row.caseId
            : parts[0] !== 'results' ||
              subject?.executionIndex !== row.executionIndex ||
              subject?.candidate !== row.candidate ||
              subject?.caseId !== row.caseId
        )
          throw new Error('failure_review_citation_subject_mismatch');
        scopedRubricEvidence ||=
          citation.artifact === 'cases.used.json' && parts[1] === 'rubric';
      }
      if (
        citation.artifact.startsWith('judge/') &&
        resolved.value &&
        typeof resolved.value === 'object'
      ) {
        const subject = resolved.value as Record<string, unknown>;
        scopedJudgeEvidence ||=
          subject.executionIndex === row.executionIndex &&
          subject.caseId === row.caseId;
      }
      scopedObservedEvidence ||= [
        'trace.json',
        'fixture.jsonl',
        'fixture-state.json',
      ].some((name) => citation.artifact === ownPrefix + name);
      if (
        row.status === 'resolved' &&
        row.sameSampleRegrade &&
        isDeepStrictEqual(citation, row.sameSampleRegrade)
      ) {
        const parts = citation.pointer.slice(1).split('/');
        const rowValue = resolved.value as Record<string, any> | undefined;
        const selfTest = resolved.document?.referenceAndMutationSelfTest;
        const binding = regradeBindings.get(attempt.executionIndex);
        const independent = binding?.independentResult;
        sameSampleRegradeVerified =
          !!binding &&
          !!independent &&
          independent.caseId === attempt.caseId &&
          independent.candidate === attempt.candidate &&
          independent.businessPass === true &&
          independent.measurementValid === true &&
          rowValue?.candidate === attempt.candidate &&
          isDeepStrictEqual(
            rowValue?.evaluationIdentity,
            binding.evaluationIdentity,
          ) &&
          row.repairVersion === hash(binding.evaluationIdentity) &&
          rowValue?.repairVersion === row.repairVersion &&
          resolved.document?.repairCommit === row.associatedCommit &&
          rowValue?.independentResultHash === hash(independent) &&
          isDeepStrictEqual(rowValue?.newChecks, independent.businessChecks) &&
          citation.artifact.startsWith('business.regraded.') &&
          parts[0] === 'rows' &&
          rowValue?.caseId === attempt.caseId &&
          rowValue?.executionIndex === attempt.executionIndex &&
          rowValue?.oldBusinessPass === false &&
          rowValue?.newBusinessPass === true &&
          rowValue?.measurementValid === true &&
          resolved.document?.modelCalls === 0 &&
          selfTest?.passed === true &&
          Number.isSafeInteger(selfTest?.cases) &&
          selfTest.cases > 0 &&
          Number.isSafeInteger(selfTest?.rejectedMutations) &&
          selfTest.rejectedMutations > 0;
        for (const [name, relative] of Object.entries({
          trace: `${ownPrefix}trace.json`,
          ledger: `${ownPrefix}fixture.jsonl`,
          fixture: `${ownPrefix}fixture-snapshot.json`,
          state: `${ownPrefix}fixture-state.json`,
          originalResult: `${ownPrefix}result.json`,
        })) {
          const observed = readReviewArtifact(root, relative);
          if (
            observed.error ||
            rowValue?.sourceHashes?.[name] !== observed.sha256
          )
            sameSampleRegradeVerified = false;
        }
      }
    }
    if (row.category === 'judge_input_or_prompt_error' && !scopedJudgeEvidence)
      throw new Error('failure_review_judge_evidence_required');
    if (row.category === 'agent_error' && !scopedObservedEvidence)
      throw new Error('failure_review_agent_evidence_required');
    if (row.category === 'rubric_error' && !scopedRubricEvidence)
      throw new Error('failure_review_rubric_evidence_required');
    if (
      row.status === 'resolved' &&
      (!row.repairVersion?.trim() ||
        !/^[a-f0-9]{40,64}$/i.test(row.associatedCommit ?? '') ||
        !sameSampleRegradeVerified)
    )
      throw new Error('failure_review_same_sample_regrade_required');
    decisions.set(row.executionIndex, {
      ...row,
      sameSampleRegradeVerified,
    } as HumanAdjudication);
  }
  return { decisions, sha256: artifact.sha256 };
}

export function writeImmutableReview(file: string, content: string): void {
  if (fs.existsSync(file)) {
    if (
      fs.lstatSync(file).isSymbolicLink() ||
      fs.readFileSync(file, 'utf8') !== content
    )
      throw new Error('failure_review_immutable_conflict');
    return;
  }
  fs.writeFileSync(file, content, { flag: 'wx', mode: 0o600 });
}
