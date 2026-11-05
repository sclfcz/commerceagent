import fs from 'node:fs';
import path from 'node:path';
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
export function signedRecord(
  file: string,
  body: Record<string, unknown>,
  keyDirectory: string,
) {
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
  nonce: string;
  runDirectory: string;
  keyDirectory: string;
  publicKey: string;
  source: 'local_fake_model' | 'real_provider' | 'synthetic_fixture';
  candidateHash: string;
  profileHash: string;
  repairVersion: string;
  matrix: Array<{ caseId: string; repetition: number }>;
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
) {
  if (
    fs.realpathSync(path.dirname(directory)) !==
      fs.realpathSync(launch.runDirectory) ||
    fs.readdirSync(directory).length ||
    subject.candidateHash !== launch.candidateHash ||
    subject.profileHash !== launch.profileHash ||
    !launch.matrix.some(
      (row) =>
        row.caseId === subject.caseId && row.repetition === subject.repetition,
    )
  )
    throw new Error('behavior_attempt_launch_mismatch');
  signedRecord(
    path.join(directory, 'behavior-start.json'),
    {
      ...subject,
      planHash: launch.planHash,
      launchNonce: launch.nonce,
      attemptNonce: randomUUID(),
      directory: fs.realpathSync(directory),
    },
    launch.keyDirectory,
  );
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
  signedRecord(
    path.join(directory, 'behavior-finish.json'),
    {
      ...start,
      source: launch.source,
      repairVersion: launch.repairVersion,
      artifacts: artifactsIdentity(directory),
    },
    launch.keyDirectory,
  );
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
