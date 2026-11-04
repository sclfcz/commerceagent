import { hash } from './contracts.js';
import type { BusinessCase } from './cases.js';
import { loadDomainRubric } from './layered-rubrics.js';

/** Content identity of the evaluator, not an assertion that the Agent changed. */
export function buildRegradeEvaluatorIdentity(
  test: BusinessCase,
  reference: unknown,
  reassessmentRevision: string,
) {
  if (typeof reassessmentRevision !== 'string' || !reassessmentRevision.trim())
    throw new Error('regrade_reassessment_revision_required');
  const rubric = loadDomainRubric(test.category);
  return {
    // Use the independent evaluator's own version, including its dependencies.
    evaluatorHash: reassessmentRevision,
    reassessmentRevision,
    currentCaseHash: hash(test),
    referenceAnswerHash: hash(reference),
    rubricVersion: rubric.version,
    rubricHash: hash(rubric),
  };
}
