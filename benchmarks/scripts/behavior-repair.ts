import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareBehaviorPlan, readBehaviorPlan } from '../lib/behavior-plan.js';
import {
  validateBehaviorPlan,
  behaviorRepairStatus,
} from '../lib/behavior-validation.js';
import { immutableJson } from '../lib/behavior-execution.js';
import type { ExecutionSource } from '../lib/behavior-evidence.js';
const required = (args: string[], name: string) => {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1] || args[index + 1].startsWith('--'))
    throw new Error('behavior_option_required');
  return args[index + 1];
};
export async function runBehaviorRepair(args = process.argv.slice(2)) {
  const [command, subject, ...options] = args;
  if (!subject) throw new Error('behavior_usage');
  if (command === 'plan')
    return prepareBehaviorPlan({
      originalRun: path.resolve(subject),
      adjudicationsFile: required(options, '--adjudications'),
      executionIndex: Number(required(options, '--execution-index')),
      repairVersion: required(options, '--repair-version'),
      associatedCommit: required(options, '--commit'),
      profileVariant: required(options, '--profile-variant'),
      repetitions: Number(required(options, '--repetitions')),
      regressionCaseIds: required(options, '--regression-cases').split(','),
      regressionRationale: required(options, '--regression-rationale'),
      source: required(options, '--source') as ExecutionSource,
      ...(options.includes('--supersedes')
        ? {
            successorOf: required(options, '--supersedes'),
            changeReason: required(options, '--change-reason'),
          }
        : {}),
    });
  if (command === 'verify')
    return validateBehaviorPlan(
      subject,
      options.includes('--human-review')
        ? required(options, '--human-review')
        : undefined,
    );
  if (command === 'review-template') {
    const validation = await validateBehaviorPlan(subject);
    const { plan, keyDirectory } = readBehaviorPlan(subject);
    if (!validation.report.eligible)
      throw new Error('behavior_validation_not_eligible');
    const file = path.join(
      keyDirectory,
      `human-review.${validation.report.validationHash}.template.json`,
    );
    immutableJson(file, {
      schemaVersion: 1,
      planHash: plan.planHash,
      validationHash: validation.report.validationHash,
      closureScope: 'deterministic_contract_only',
      requiresSemanticJudgment: null,
      reviewer: null,
      rationale: null,
      evidence: [
        {
          artifact: path.relative(plan.original.directory, validation.file),
          sha256: (await import('../lib/behavior-execution.js')).shaFile(
            validation.file,
          ),
          pointer: '/validationHash',
        },
      ],
    });
    return { file };
  }
  if (command === 'status') {
    const mapping = options.includes('--human-reviews')
      ? JSON.parse(
          fs.readFileSync(required(options, '--human-reviews'), 'utf8'),
        )
      : {};
    return behaviorRepairStatus(path.resolve(subject), mapping);
  }
  throw new Error('behavior_usage');
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  void runBehaviorRepair()
    .then((result) => {
      const row = result as any;
      process.stdout.write(
        JSON.stringify({
          stage: 'behavior_repair',
          artifact: row.file
            ? row.plan
              ? path.relative(row.plan.original.directory, row.file)
              : path.basename(row.file)
            : null,
          planHash: row.plan?.planHash ?? row.planHash ?? null,
          status: row.status ?? null,
          reasons: row.reasons ?? [],
          source: row.plan?.source ?? row.validationScope ?? null,
          closedItems: row.closedItems ?? null,
          simulatedClosedItems: row.simulatedClosedItems ?? null,
          agentBehaviorRepairVerified: row.agentBehaviorRepairVerified ?? false,
          modelCalls: 0,
        }) + '\n',
      );
      if (row.report?.eligible === false) process.exitCode = 1;
    })
    .catch((error) => {
      process.stderr.write(
        `${error instanceof Error && /^behavior_[a-z_]+$/.test(error.message) ? error.message : 'behavior_evidence_check_failed'}\n`,
      );
      process.exitCode = 1;
    });
