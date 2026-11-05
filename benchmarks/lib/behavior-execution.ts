import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign,
  verify,
} from 'node:crypto';
import { hash } from './contracts.js';
import { verifyTraceTurnEvidence } from './turn-evidence.js';
import {
  safeArtifactPath,
  readReviewArtifact,
  writeImmutableReview,
} from './failure-review-artifacts.js';

export const executionArtifacts = [
  'trace.json',
  'fixture.jsonl',
  'fixture-snapshot.json',
  'fixture-state.json',
  'context-evidence.json',
  'fresh-state.json',
  'result.json',
  'service/data-eval/db/messages.db',
] as const;
export const shaFile = (file: string) =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function immutableJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeImmutableReview(file, JSON.stringify(value, null, 2) + '\n');
}
export function createExecutionKey(directory: string) {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey
    .export({ type: 'spki', format: 'pem' })
    .toString();
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    path.join(directory, 'execution.key'),
    pair.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    { mode: 0o600, flag: 'wx' },
  );
  return publicKey;
}
export function readJson(file: string) {
  if (fs.lstatSync(file).isSymbolicLink())
    throw new Error('behavior_symlink_rejected');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
export function signedRecord(file: string, body: object, keyDirectory: string) {
  if (fs.existsSync(file)) {
    const publicKey = readJson(path.join(keyDirectory, 'plan.json')).publicKey;
    if (hash(verifySigned(file, publicKey)) !== hash(body))
      throw new Error('behavior_immutable_signature_conflict');
    return;
  }
  const signature = sign(
    null,
    Buffer.from(hash(body)),
    fs.readFileSync(path.join(keyDirectory, 'execution.key')),
  ).toString('base64');
  immutableJson(file, { body, signature });
}
export function verifySigned(file: string, publicKey: string) {
  const record = readJson(file);
  if (
    !record.body ||
    typeof record.signature !== 'string' ||
    !verify(
      null,
      Buffer.from(hash(record.body)),
      publicKey,
      Buffer.from(record.signature, 'base64'),
    )
  )
    throw new Error('behavior_execution_signature_invalid');
  return record.body as Record<string, any>;
}
export function artifactsIdentity(directory: string) {
  return Object.fromEntries(
    executionArtifacts.map((relative) => [
      relative,
      shaFile(safeArtifactPath(directory, relative)),
    ]),
  );
}
export interface BehaviorLaunch {
  planHash: string;
  image: string;
  planFile: string;
  nonce: string;
  runDirectory: string;
  keyDirectory: string;
  controllerDirectory: string;
  publicKey: string;
  source: 'local_fake_model' | 'real_provider' | 'synthetic_fixture';
  candidateHash: string;
  profileHash: string;
  repairVersion: string;
  matrix: Array<{ caseId: string; repetition: number }>;
}
/** Controller state is outside per-run/attempt outputs and never mounted into a Runner. */
export function behaviorControllerPlanDirectory(planHash: string) {
  if (!/^[a-f0-9]{64}$/.test(planHash))
    throw new Error('behavior_controller_identity_invalid');
  return path.join(
    fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url))),
    'data',
    'benchmark-behavior-controller',
    planHash,
  );
}
export function behaviorControllerDirectory(planHash: string, nonce: string) {
  if (!/^[a-f0-9-]{36}$/.test(nonce))
    throw new Error('behavior_controller_identity_invalid');
  return path.join(behaviorControllerPlanDirectory(planHash), nonce);
}
export function behaviorRunIndexFile(runDirectory: string) {
  const root = path.dirname(behaviorControllerPlanDirectory('0'.repeat(64)));
  return path.join(root, 'runs', `${hash(fs.realpathSync(runDirectory))}.json`);
}
export function behaviorRunRegistered(runDirectory: string) {
  return fs.existsSync(behaviorRunIndexFile(runDirectory));
}
/** Load controller authority from the signed launch, never the output mirror. */
export function verifiedBehaviorLaunch(
  runDirectory: string,
  actualImage: string,
): BehaviorLaunch {
  const mirror = readJson(path.join(runDirectory, 'behavior-launch.json'));
  const planFile = fs.realpathSync(mirror.planFile);
  const keyDirectory = path.dirname(planFile);
  const plan = readJson(planFile);
  const { planHash, ...body } = plan;
  if (
    hash(body) !== planHash ||
    fs.realpathSync(mirror.keyDirectory) !== keyDirectory
  )
    throw new Error('behavior_launch_plan_invalid');
  const signed = verifySigned(
    path.join(keyDirectory, 'launch.json'),
    plan.publicKey,
  );
  if (
    hash(signed) !== hash(mirror) ||
    signed.planHash !== planHash ||
    signed.publicKey !== plan.publicKey ||
    signed.runDirectory !== fs.realpathSync(runDirectory) ||
    signed.image !== plan.comparability.image ||
    signed.controllerDirectory !==
      behaviorControllerDirectory(planHash, signed.nonce)
  )
    throw new Error('behavior_launch_signature_mismatch');
  const enrollment = verifySigned(
    path.join(behaviorControllerPlanDirectory(planHash), 'launch.json'),
    plan.publicKey,
  );
  if (hash(enrollment) !== hash(signed))
    throw new Error('behavior_controller_enrollment_mismatch');
  const durable = verifySigned(
    path.join(signed.controllerDirectory, 'launch.json'),
    plan.publicKey,
  );
  const runIndex = verifySigned(
    behaviorRunIndexFile(runDirectory),
    plan.publicKey,
  );
  if (hash(runIndex) !== hash(signed))
    throw new Error('behavior_controller_run_mismatch');
  if (hash(durable) !== hash(signed))
    throw new Error('behavior_controller_launch_mismatch');
  if (actualImage !== signed.image)
    throw new Error('behavior_actual_image_mismatch');
  return signed as BehaviorLaunch;
}
export function behaviorSlotId(
  launch: BehaviorLaunch,
  caseId: string,
  repetition: number,
) {
  return hash([launch.planHash, launch.nonce, caseId, repetition]);
}
export function behaviorSlotFile(
  launch: BehaviorLaunch,
  caseId: string,
  repetition: number,
  kind: 'start' | 'finish',
) {
  return path.join(
    launch.controllerDirectory,
    'slots',
    `${behaviorSlotId(launch, caseId, repetition)}.${kind}.json`,
  );
}
/** O_EXCL is the cross-process one-shot boundary, independent of run output.
 * A crash after reservation leaves a durable occupied slot, even if empty. */
export function consumeBehaviorSlot(
  launch: BehaviorLaunch,
  directory: string,
  subject: {
    caseId: string;
    repetition: number;
    candidateHash: string;
    profileHash: string;
  },
  actualImage: string,
) {
  const authority = verifiedBehaviorLaunch(launch.runDirectory, actualImage);
  if (
    hash(authority) !== hash(launch) ||
    fs.realpathSync(path.dirname(directory)) !==
      fs.realpathSync(authority.runDirectory) ||
    subject.candidateHash !== authority.candidateHash ||
    subject.profileHash !== authority.profileHash ||
    !authority.matrix.some(
      (row) =>
        row.caseId === subject.caseId && row.repetition === subject.repetition,
    )
  )
    throw new Error('behavior_attempt_launch_mismatch');
  const start = {
    ...subject,
    planHash: authority.planHash,
    launchNonce: authority.nonce,
    slotId: behaviorSlotId(authority, subject.caseId, subject.repetition),
    attemptNonce: randomUUID(),
    directory: fs.realpathSync(directory),
    actualImage,
  };
  const signature = sign(
    null,
    Buffer.from(hash(start)),
    fs.readFileSync(path.join(authority.keyDirectory, 'execution.key')),
  ).toString('base64');
  const file = behaviorSlotFile(
    authority,
    subject.caseId,
    subject.repetition,
    'start',
  );
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let descriptor: number;
  try {
    descriptor = fs.openSync(file, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error('behavior_slot_already_consumed');
    throw error;
  }
  try {
    fs.writeFileSync(
      descriptor,
      JSON.stringify({ body: start, signature }, null, 2) + '\n',
    );
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  const parent = fs.openSync(path.dirname(file), 'r');
  try {
    fs.fsyncSync(parent);
  } finally {
    fs.closeSync(parent);
  }
  return start;
}
export function beginBehaviorAttempt(
  launch: BehaviorLaunch,
  directory: string,
  subject: {
    caseId: string;
    repetition: number;
    candidateHash: string;
    profileHash: string;
  },
  actualImage: string,
  onAcquired?: (start: ReturnType<typeof consumeBehaviorSlot>) => void,
) {
  if (fs.readdirSync(directory).length)
    throw new Error('behavior_attempt_launch_mismatch');
  const start = consumeBehaviorSlot(launch, directory, subject, actualImage);
  onAcquired?.(start);
  // Copy the exact controller-signed start; loss of this mirror cannot release it.
  immutableJson(
    path.join(directory, 'behavior-start.json'),
    readJson(
      behaviorSlotFile(launch, subject.caseId, subject.repetition, 'start'),
    ),
  );
  return start;
}
export function finishBehaviorAttempt(
  launch: BehaviorLaunch,
  directory: string,
) {
  const start = verifySigned(
    path.join(directory, 'behavior-start.json'),
    launch.publicKey,
  );
  // Called only after the existing attempt stops its own service and fixture.
  // An interruption remains an incomplete registered attempt, never a success.
  if (!fs.existsSync(path.join(directory, 'result.json'))) return;
  const durableStart = verifySigned(
    behaviorSlotFile(launch, start.caseId, start.repetition, 'start'),
    launch.publicKey,
  );
  if (hash(durableStart) !== hash(start))
    throw new Error('behavior_slot_start_mismatch');
  const finished = {
    ...start,
    source: launch.source,
    repairVersion: launch.repairVersion,
    artifacts: artifactsIdentity(directory),
  };
  // The output proof is prepared first. The controller finish is the final
  // commit step; cleanup and sequence persistence have already succeeded.
  signedRecord(
    path.join(directory, 'behavior-finish.json'),
    finished,
    launch.keyDirectory,
  );
  signedRecord(
    behaviorSlotFile(launch, start.caseId, start.repetition, 'finish'),
    finished,
    launch.keyDirectory,
  );
}
export function interruptBehaviorAttempt(
  launch: BehaviorLaunch,
  start: ReturnType<typeof consumeBehaviorSlot>,
  reason: { failure: string; diagnosticCode: string | null },
) {
  const durable = verifySigned(
    behaviorSlotFile(launch, start.caseId, start.repetition, 'start'),
    launch.publicKey,
  );
  if (hash(start) !== hash(durable))
    throw new Error('behavior_slot_start_mismatch');
  // The admitted start plus the controller are sufficient. Run output can be
  // unreadable/unwritable; do not require a result, interruption or mirror.
  // This tombstone dominates a finish without editing its original signature.
  signedRecord(
    path.join(
      launch.controllerDirectory,
      'slots',
      start.slotId + '.interrupted.json',
    ),
    {
      ...start,
      status: 'interrupted',
      failure: reason.failure,
      diagnosticCode: reason.diagnosticCode,
    },
    launch.keyDirectory,
  );
}

/** Independent readers must also see aborts when output-side recovery failed. */
export function readControllerInterruption(
  runDirectory: string,
  subject: { caseId: string; repetition: number },
) {
  if (!behaviorRunRegistered(runDirectory)) return null;
  const index = readJson(behaviorRunIndexFile(runDirectory));
  const launch = verifiedBehaviorLaunch(runDirectory, index.body?.image);
  const file = path.join(
    launch.controllerDirectory,
    'slots',
    behaviorSlotId(launch, subject.caseId, subject.repetition) +
      '.interrupted.json',
  );
  if (!fs.existsSync(file)) return null;
  const interrupted = verifySigned(file, launch.publicKey);
  const start = verifySigned(
    behaviorSlotFile(launch, subject.caseId, subject.repetition, 'start'),
    launch.publicKey,
  );
  const { status, failure, diagnosticCode, ...identity } = interrupted;
  if (
    hash(identity) !== hash(start) ||
    status !== 'interrupted' ||
    !['environment', 'context_mismatch', 'collection_incomplete'].includes(
      failure,
    ) ||
    (diagnosticCode !== null &&
      (typeof diagnosticCode !== 'string' ||
        !/^[a-z0-9_:-]+$/i.test(diagnosticCode)))
  )
    throw new Error('behavior_controller_interruption_invalid');
  return { file, failure, diagnosticCode };
}
export function rawExecutionIdentity(runDirectory: string, index: number) {
  const directory = safeArtifactPath(
    runDirectory,
    `promptfoo-${String(index).padStart(4, '0')}`,
  );
  const fresh = readReviewArtifact(directory, 'fresh-state.json').data;
  const trace = readReviewArtifact(directory, 'trace.json').data;
  if (!fresh || !trace) throw new Error('behavior_fresh_identity_missing');
  const ledger = readReviewArtifact(directory, 'fixture.jsonl').data;
  if (!Array.isArray(ledger)) throw new Error('behavior_turn_evidence_missing');
  const turns = verifyTraceTurnEvidence({
    trace,
    ledger,
    expectedTurnCount: trace.expectedTurnCount ?? trace.turns?.length ?? 1,
  });
  if (!turns.matched) throw new Error('behavior_turn_evidence_missing');
  return {
    directory: fs.realpathSync(directory),
    dataDirectory: fs.realpathSync(fresh.dataDirectory),
    userId: fresh.userId,
    sessionId: fresh.sessionId,
    workspaceJid: fresh.workspaceJid,
    runIds: turns.evidence.turns.map((turn) => turn.runId),
    turnIds: turns.evidence.turns.map((turn) => turn.turnId),
    messageTurnIds: turns.evidence.turns.map((turn) => turn.messageTurnId),
  };
}
