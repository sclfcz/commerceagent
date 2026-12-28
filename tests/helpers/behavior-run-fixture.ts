import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { hash } from '../../benchmarks/lib/contracts.js';
import { loadBusinessCases } from '../../benchmarks/lib/cases.js';
import {
  loadReferenceAnswers,
  executeReference,
} from '../../benchmarks/lib/reference-answers.js';
import { buildAgentProfilePrompt } from '../../src/agent-profile-prompts.js';
import { profilePromptHashes } from '../../benchmarks/lib/context.js';
import { loadProfileVariant } from '../../benchmarks/lib/profile-variants.js';
import { runtimeSourceHash } from '../../benchmarks/lib/attempt.js';
import { definitionsForFixture } from '../../benchmarks/mcp-fixture-server/server.js';
import { reassessPromptfoo } from '../../benchmarks/lib/reassess-promptfoo.js';
import { createRealDevRun } from './benchmark-real-dev.js';

export async function behaviorRunFixture(
  caseIds = ['pc-07'],
  repetitions = 1,
  variant = 'baseline',
  failedSlots: string[] = [],
  failureMode: 'format' | 'overcall' = 'format',
) {
  const seed = createRealDevRun();
  const root = fs.realpathSync(seed.runDirectory);
  const write = (relative: string, value: unknown) => {
    const f = path.join(root, relative);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(value) + '\n');
  };
  const profile = loadProfileVariant(variant);
  fs.writeFileSync(path.join(root, 'profile.used.yaml'), profile.profileYaml);
  if (variant !== 'baseline') {
    fs.writeFileSync(
      path.join(root, `profile.${variant}.used.yaml`),
      profile.profileYaml,
    );
    write(`profile.${variant}.variant.json`, {
      id: variant,
      profileHash: profile.profileHash,
      definitionHash: profile.definitionHash,
    });
  }
  const cases = loadBusinessCases('dev').filter((test) =>
    caseIds.includes(test.id),
  );
  const refs = loadReferenceAnswers('dev');
  write('preflight.json', {
    imageHash: 'synthetic-fixture',
    runtimeSourceHash: runtimeSourceHash(process.cwd()),
  });
  write('cases.used.json', cases);
  write('run-metadata.json', {
    split: 'dev',
    stage: 'synthetic_fixture',
    executionSource: 'synthetic_fixture',
    repetitions,
    ...(variant !== 'baseline'
      ? {
          profileVariant: variant,
          profileVariants: [variant],
          profileHashes: { [variant]: profile.profileHash },
          profileDefinitionHashes: { [variant]: profile.definitionHash },
        }
      : {}),
  });
  const rows = [];
  let index = 0;
  for (let repetition = 1; repetition <= repetitions; repetition++)
    for (const test of cases) {
      index++;
      const prefix = `promptfoo-${String(index).padStart(4, '0')}`;
      const directory = path.join(root, prefix);
      if (index > 1)
        fs.cpSync(seed.attemptDirectory, directory, { recursive: true });
      const observed = await executeReference(
        test,
        refs.find((ref) => ref.caseId === test.id)!,
      );
      const response = structuredClone(
        refs.find((ref) => ref.caseId === test.id)!.response,
      );
      const failed = failedSlots.includes(`${test.id}:${repetition}`);
      if (failed && failureMode === 'overcall')
        observed.ledger = Array.from(
          { length: test.tools.max_calls + 1 },
          (_, i) => ({ ...observed.ledger[0], sequence: i + 1 }),
        );
      const output =
        failed && failureMode === 'format'
          ? `\`\`\`json\n${JSON.stringify(response)}\n\`\`\``
          : JSON.stringify(response);
      const nonce = randomUUID();
      const user = `user-${nonce}`;
      const session = `session-${nonce}`;
      const workspace = `workspace-${nonce}`;
      const runId = `run-${nonce}`,
        turnId = `turn-${nonce}`,
        messageTurnId = `message-${nonce}`;
      const data = path.join(directory, 'service/data-eval');
      const fresh = JSON.parse(
        fs.readFileSync(path.join(directory, 'fresh-state.json'), 'utf8'),
      );
      Object.assign(fresh, {
        dataDirectory: data,
        userId: user,
        sessionId: session,
        workspaceJid: workspace,
      });
      write(`${prefix}/fresh-state.json`, fresh);
      const db = new Database(path.join(data, 'db/messages.db'));
      const policy = {
        reasoning: profile.profile.runtime_policy.reasoning,
        context: {
          ...profile.profile.runtime_policy.context,
          auto_compact_window: 0,
          auto_compact_percentage: 0,
        },
        skills: profile.profile.runtime_policy.skills,
        mcp: profile.profile.runtime_policy.mcp,
      };
      db.prepare(
        'UPDATE agent_profiles SET owner_user_id=?,name=?,identity_prompt=?,soul_prompt=?,agents_prompt=?,tools_prompt=?,prompt_mode=?,runtime_policy=?',
      ).run(
        user,
        profile.profile.name,
        profile.profile.identity_prompt,
        profile.profile.soul_prompt,
        profile.profile.agents_prompt,
        profile.profile.tools_prompt,
        profile.profile.prompt_mode,
        JSON.stringify(policy),
      );
      db.prepare('UPDATE usage_records SET user_id=?,agent_id=?').run(
        user,
        session,
      );
      db.prepare('UPDATE usage_events SET user_id=?,agent_id=?').run(
        user,
        session,
      );
      db.close();
      const context = JSON.parse(
        fs.readFileSync(path.join(directory, 'context-evidence.json'), 'utf8'),
      );
      context.actual.agentId = session;
      context.actual.turnId = turnId;
      context.actual.agentProfile.runtimePolicyHash = hash(policy);
      context.actual.prompt.blocks[0].hash = profilePromptHashes(
        {
          id: 'profile-1',
          name: profile.profile.name,
          version: 1,
          identityHash: 'identity-hash',
          identityPrompt: buildAgentProfilePrompt(profile.profile),
        },
        false,
      ).renderedProfileHash;
      write(`${prefix}/context-evidence.json`, context);
      const tools = observed.ledger.map((call) => ({
        id: `tool-${call.sequence}`,
        name: `mcp__commerce_fixture__${call.name}`,
        resultObserved: true,
        failed: !call.success,
        unavailable: false,
      }));
      write(`${prefix}/trace.json`, {
        output,
        runId,
        turnId,
        messageTurnId,
        reason: 'completed',
        failure: null,
        tools,
      });
      fs.writeFileSync(
        path.join(directory, 'fixture.jsonl'),
        observed.ledger.map((call) => JSON.stringify(call)).join('\n') + '\n',
      );
      write(`${prefix}/fixture-snapshot.json`, observed.fixture);
      write(`${prefix}/fixture-state.json`, observed.state);
      write(`${prefix}/result.json`, {
        candidate: seed.candidate.alias,
        caseId: test.id,
        repetition,
        output,
        businessPass: !failed,
        measurementValid: true,
        caseHash: hash(test),
        fixtureHash: hash(observed.fixture),
        toolSchemaHash: hash(
          definitionsForFixture(false, observed.fixture.data),
        ),
        runtimeSourceHash: runtimeSourceHash(process.cwd()),
        executionImage: 'synthetic-fixture',
        profileContentHash: profile.profileHash,
        profileDefinitionHash: profile.definitionHash,
      });
      rows.push({
        caseId: test.id,
        repetition,
        candidateAlias: seed.candidate.alias,
        executionIndex: index,
        ...(variant !== 'baseline' ? { profileVariant: variant } : {}),
      });
    }
  fs.writeFileSync(
    path.join(root, 'execution-sequence.jsonl'),
    rows
      .map((row) =>
        JSON.stringify({ ...row, expectedExecutionIndex: row.executionIndex }),
      )
      .join('\n') + '\n',
  );
  write('execution-order.json', {
    valid: true,
    expectedAttempts: rows.length,
    actualAttempts: rows.length,
    expected: rows,
    actual: rows,
  });
  const first = reassessPromptfoo(root, { persist: false });
  write(
    'promptfoo/results.json',
    first.results.map((row) => ({
      success: row.businessPass,
      response: {
        metadata: {
          ...row,
          actualExecutionIndex: row.executionIndex,
          expectedExecutionIndex: row.executionIndex,
        },
      },
    })),
  );
  const assessment = reassessPromptfoo(root, { persist: false });
  write('summary.json', {
    ...assessment,
    stage: 'synthetic_fixture',
    split: 'dev',
    executionSource: 'synthetic_fixture',
  });
  write('case-selftest.json', {
    caseHashes: Object.fromEntries(cases.map((test) => [test.id, hash(test)])),
  });
  for (const row of assessment.results) {
    const f = `promptfoo-${String(row.executionIndex).padStart(4, '0')}/result.json`;
    const result = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
    write(f, { ...result, business: row.businessChecks });
  }
  return { root, write, assessment, candidate: seed.candidate, profile };
}
