import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { parse } from 'yaml';
import {
  loadBusinessCases,
  parseFixtureVariant,
} from '../../benchmarks/lib/cases.js';
import { hash } from '../../benchmarks/lib/contracts.js';
import { profilePromptHashes } from '../../benchmarks/lib/context.js';
import { buildAgentProfilePrompt } from '../../src/agent-profile-prompts.js';
export function createRealDevRun() {
  const runDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'phase1-real-dev-'),
  );
  fs.mkdirSync(path.join(runDirectory, 'promptfoo'), { recursive: true });
  const attemptDirectory = path.join(runDirectory, 'promptfoo-0001');
  const dataDirectory = path.join(attemptDirectory, 'service/data-eval');
  fs.mkdirSync(path.join(dataDirectory, 'db'), { recursive: true });
  const writeJson = (file: string, value: unknown) =>
    fs.writeFileSync(file, JSON.stringify(value) + '\n');
  const caseRow = loadBusinessCases('dev').find((test) => test.id === 'pc-07')!;
  const caseFixture = parseFixtureVariant(caseRow.fixture_variant);
  const candidate = {
    alias: 'candidate-a',
    model: 'synthetic-eval-model',
    baseUrl: 'https://api.anthropic.com',
    apiKeyEnv: 'BENCH_TEST_KEY',
    gateway: true,
    gatewayDeclared: false,
  };
  const call = {
    sequence: 1,
    name: 'list_products',
    arguments: { category: 'charger' },
    result: { products: [], has_more: false, next_page_token: null },
    success: true,
  };
  const output = JSON.stringify({
    status: 'not_found',
    facts: {},
    evidence: [],
    answer: '没有找到符合条件的充电器资料。',
  });
  const trace = {
    output,
    failure: null,
    reason: 'completed',
    runId: 'run-1',
    turnId: 'turn-1',
    messageTurnId: 'message-turn-1',
    tools: [
      {
        id: 'tool-use-1',
        name: 'mcp__commerce_fixture__list_products',
        resultObserved: true,
        failed: false,
        unavailable: false,
      },
    ],
  };
  const profileDefinition = parse(
    fs.readFileSync(
      path.join(process.cwd(), 'benchmarks/profile.yaml'),
      'utf8',
    ),
  ) as Record<string, any>;
  const dbProfile = {
    id: 'profile-1',
    name: profileDefinition.name,
    version: 1,
    identity_hash: 'identity-hash',
    identity_prompt: profileDefinition.identity_prompt,
    soul_prompt: profileDefinition.soul_prompt,
    agents_prompt: profileDefinition.agents_prompt,
    tools_prompt: profileDefinition.tools_prompt,
    prompt_mode: profileDefinition.prompt_mode,
    runtime_policy: JSON.stringify({
      reasoning: profileDefinition.runtime_policy.reasoning,
      context: {
        ...profileDefinition.runtime_policy.context,
        auto_compact_window: 0,
        auto_compact_percentage: 0,
      },
      skills: profileDefinition.runtime_policy.skills,
      mcp: profileDefinition.runtime_policy.mcp,
    }),
  };
  const promptHashes = profilePromptHashes(
    {
      id: dbProfile.id,
      name: dbProfile.name,
      version: dbProfile.version,
      identityHash: dbProfile.identity_hash,
      identityPrompt: buildAgentProfilePrompt(profileDefinition),
    },
    false,
  );
  const contextActual = {
    executionMode: 'container',
    turnId: 'turn-1',
    agentId: 'session-1',
    agentProfile: {
      id: 'profile-1',
      version: 1,
      identityHash: 'identity-hash',
      runtimePolicyHash: hash(JSON.parse(dbProfile.runtime_policy)),
    },
    skills: { manifestHash: 'skills-hash', selectedSkillIds: [] },
    mcp: { manifestHash: 'mcp-hash', serverIds: ['commerce_fixture'] },
    prompt: {
      blocks: [
        {
          id: 'agent-profile',
          hash: promptHashes.renderedProfileHash,
          owner: 'agent_profile',
        },
        { id: 'platform', hash: 'platform-hash', owner: 'platform' },
      ],
    },
    warnings: [],
  };
  const freshState = {
    serviceDirectoryCreated: true,
    dataDirectoryCreated: true,
    initialDataEntries: 0,
    initialDatabase: {
      users: [],
      workspaces: [],
      sessions: [],
      sdkSessions: [],
      messages: 0,
      usageEvents: 0,
    },
    dataDirectory,
    userId: 'user-1',
    groupFolder: 'group-1',
    sessionId: 'session-1',
    workspaceJid: 'workspace-1',
    userAbsentBeforeSetup: true,
    sessionAbsentBeforeCreate: true,
    sessionOwned: true,
    sessionEmpty: true,
    workspaceBaselineHash: 'baseline-hash',
  };
  const db = new Database(path.join(dataDirectory, 'db/messages.db'));
  db.exec(`
      CREATE TABLE agent_profiles (
        id TEXT, owner_user_id TEXT, name TEXT, identity_prompt TEXT,
        soul_prompt TEXT, agents_prompt TEXT, tools_prompt TEXT, prompt_mode TEXT,
        runtime_policy TEXT, identity_hash TEXT, version INTEGER
      );
      CREATE TABLE usage_events (
        user_id TEXT, group_folder TEXT, agent_id TEXT, event_id TEXT,
        created_at INTEGER, input_tokens INTEGER, output_tokens INTEGER,
        cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,
        reasoning_output_tokens INTEGER, duration_ms INTEGER
      );
      CREATE TABLE usage_records (
        user_id TEXT, group_folder TEXT, agent_id TEXT, event_id TEXT,
        created_at INTEGER, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
        cache_read_input_tokens INTEGER, cache_creation_input_tokens INTEGER,
        reasoning_output_tokens INTEGER
      );
    `);
  db.prepare(
    'INSERT INTO agent_profiles VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    dbProfile.id,
    'user-1',
    dbProfile.name,
    dbProfile.identity_prompt,
    dbProfile.soul_prompt,
    dbProfile.agents_prompt,
    dbProfile.tools_prompt,
    dbProfile.prompt_mode,
    dbProfile.runtime_policy,
    dbProfile.identity_hash,
    dbProfile.version,
  );
  const usageRow = [
    'user-1',
    'group-1',
    'session-1',
    'event-1',
    1,
    10,
    3,
    0,
    0,
    0,
  ];
  db.prepare(
    'INSERT INTO usage_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(...usageRow, 5);
  db.prepare(
    'INSERT INTO usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(...usageRow.slice(0, 5), candidate.model, ...usageRow.slice(5));
  db.close();

  writeJson(path.join(runDirectory, 'candidates.json'), [candidate]);
  writeJson(path.join(runDirectory, 'cases.used.json'), [caseRow]);
  writeJson(path.join(runDirectory, 'run-metadata.json'), {
    stage: 'smoke',
    split: 'dev',
    repetitions: 1,
    scope: 'synthetic-query-analysis',
  });
  writeJson(path.join(runDirectory, 'execution-sequence.jsonl'), {
    caseId: 'pc-07',
    repetition: 1,
    candidateAlias: 'candidate-a',
    executionIndex: 1,
    expectedExecutionIndex: 1,
  });
  writeJson(path.join(runDirectory, 'execution-order.json'), {
    valid: true,
    expectedAttempts: 1,
    actualAttempts: 1,
    expected: [
      {
        caseId: 'pc-07',
        repetition: 1,
        candidateAlias: 'candidate-a',
        executionIndex: 1,
      },
    ],
    actual: [
      {
        caseId: 'pc-07',
        repetition: 1,
        candidateAlias: 'candidate-a',
        executionIndex: 1,
      },
    ],
  });
  fs.mkdirSync(attemptDirectory, { recursive: true });
  const runnerLogs = path.join(dataDirectory, 'groups/group-1/logs');
  fs.mkdirSync(runnerLogs, { recursive: true });
  fs.writeFileSync(
    path.join(runnerLogs, 'runner.log'),
    '[BENCHMARK_MCP_INIT] ' +
      JSON.stringify({
        mcpServers: [{ name: 'commerce_fixture', status: 'connected' }],
        fixtureTools: [
          'mcp__commerce_fixture__list_products',
          'mcp__commerce_fixture__get_order',
          'mcp__commerce_fixture__search_policy',
          'mcp__commerce_fixture__get_ad_report',
        ],
      }) +
      '\n',
  );
  writeJson(path.join(attemptDirectory, 'trace.json'), trace);
  const originalResultFile = path.join(attemptDirectory, 'result.json');
  const originalResultText =
    JSON.stringify({ source: 'original-result' }) + '\n';
  fs.writeFileSync(originalResultFile, originalResultText, { mode: 0o600 });
  fs.writeFileSync(
    path.join(attemptDirectory, 'fixture.jsonl'),
    JSON.stringify(call) + '\n',
  );
  writeJson(path.join(attemptDirectory, 'fixture-snapshot.json'), caseFixture);
  writeJson(path.join(attemptDirectory, 'fixture-state.json'), {
    refund_requests: [],
    handoffs: [],
  });
  writeJson(path.join(attemptDirectory, 'context-evidence.json'), {
    actual: contextActual,
    expected: { renderedProfileHash: 'tampered-runtime-expectation' },
  });
  writeJson(path.join(attemptDirectory, 'fresh-state.json'), freshState);
  writeJson(path.join(runDirectory, 'promptfoo/results.json'), [
    {
      success: true,
      response: {
        metadata: {
          candidate: 'candidate-a',
          caseId: 'pc-07',
          repetition: 1,
          actualExecutionIndex: 1,
          expectedExecutionIndex: 1,
          measurementValid: true,
          qualityEligible: true,
          pass: true,
          measurementFailure: null,
          businessFailure: null,
          failure: null,
          businessPass: true,
          gatewayVerificationRequired: false,
          identityBasis: 'official_endpoint_sdk',
          gates: {
            modelIdentity: true,
            independentFixture: true,
            perTurnFixtureEvidence: true,
            fixtureStateReconciled: true,
            freshState: true,
            terminalClassified: true,
            usageReconciled: true,
            contextVerified: true,
            mcpRuntimeReady: true,
            toolUnavailable: false,
            fixtureBypass: false,
          },
        },
      },
    },
  ]);

  return {
    runDirectory,
    attemptDirectory,
    caseRow,
    caseFixture,
    trace,
    call,
    candidate,
  };
}
