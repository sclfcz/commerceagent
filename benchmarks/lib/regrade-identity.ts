import fs from 'node:fs';
import { hash } from './contracts.js';
import type { BusinessCase } from './cases.js';
import { loadDomainRubric } from './layered-rubrics.js';

/** Content identity of the evaluator, not an assertion that the Agent changed. */
export function buildRegradeEvaluatorIdentity(
  test: BusinessCase,
  reference: unknown,
) {
  const rubric = loadDomainRubric(test.category);
  return {
    evaluatorHash: hash(
      [
        './cases.ts',
        './date-range.ts',
        './contracts.ts',
        './interruption-evidence.ts',
        './reference-answers.ts',
        './reassess-promptfoo.ts',
        '../mcp-fixture-server/server.ts',
        './routing-assessment.ts',
        './layered-rubrics.ts',
        './regrade-identity.ts',
        '../scripts/regrade-business.ts',
      ].map((file) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')),
    ),
    currentCaseHash: hash(test),
    referenceAnswerHash: hash(reference),
    rubricVersion: rubric.version,
    rubricHash: hash(rubric),
  };
}
