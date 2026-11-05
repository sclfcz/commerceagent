import fs from 'node:fs';
import path from 'node:path';
import { hash } from './contracts.js';

/** Per-call ownership, never shared between provider instances or attempts. */
export interface AttemptInvocation {
  owned: boolean;
  result?: Record<string, any>;
  recordSequence?: () => void;
}
export function diagnosticCode(error: unknown): string | null {
  const value = error as {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
  } | null;
  if (value?.cause) return diagnosticCode(value.cause);
  if (typeof value?.code === 'string' && /^[A-Z0-9_]+$/.test(value.code))
    return value.code;
  return typeof value?.message === 'string' &&
    /^[a-z][a-z0-9_:-]+$/i.test(value.message)
    ? value.message
    : null;
}
export function failedAttemptResult(input: {
  candidate: string;
  caseId: string;
  profileVariant: string;
  repetition: number;
  test: unknown;
  image: string;
  failure: string;
  error: unknown;
  previous?: Record<string, any> | null;
}) {
  return {
    ...(input.previous ?? {}),
    candidate: input.candidate,
    caseId: input.caseId,
    profileVariant: input.profileVariant,
    repetition: input.repetition,
    executionImage: input.image,
    caseHash: hash(input.test),
    output: input.previous?.output ?? '',
    businessPass: input.previous?.businessPass ?? null,
    measurementValid: false,
    qualityEligible: false,
    pass: false,
    measurementFailure: input.failure,
    businessFailure: null,
    failure: input.failure,
    diagnosticCode: diagnosticCode(input.error),
  };
}
export function readCandidateResult(
  directory: string,
): Record<string, any> | null {
  const file = path.join(directory, 'result.candidate.json');
  try {
    return fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, 'utf8'))
      : null;
  } catch {
    // A partial candidate write must not replace the original failure reason.
    return null;
  }
}
