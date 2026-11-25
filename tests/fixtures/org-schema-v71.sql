-- Selected table definitions from schema v71 (commit 4d06f42), before org columns.
CREATE TABLE router_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'member',
  status TEXT NOT NULL DEFAULT 'active',
  permissions TEXT NOT NULL DEFAULT '[]',
  must_change_password INTEGER NOT NULL DEFAULT 0,
  disable_reason TEXT,
  notes TEXT,
  avatar_emoji TEXT,
  avatar_color TEXT,
  ai_name TEXT,
  ai_avatar_emoji TEXT,
  ai_avatar_color TEXT,
  ai_avatar_url TEXT,
  default_require_mention INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT,
  deleted_at TEXT,
  avatar_url TEXT,
  subscription_plan_id TEXT
);

CREATE TABLE registered_groups (
  jid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  folder TEXT NOT NULL,
  added_at TEXT NOT NULL,
  container_config TEXT,
  created_by TEXT,
  is_home INTEGER DEFAULT 0,
  execution_mode TEXT DEFAULT 'container',
  custom_cwd TEXT,
  init_source_path TEXT,
  init_git_url TEXT,
  avatar_url TEXT,
  selected_skills TEXT,
  target_agent_id TEXT,
  target_main_jid TEXT,
  reply_policy TEXT DEFAULT 'source_only',
  require_mention INTEGER DEFAULT 0,
  mcp_mode TEXT DEFAULT 'inherit',
  selected_mcps TEXT,
  activation_mode TEXT DEFAULT 'auto',
  audience_mode TEXT NOT NULL DEFAULT 'everyone',
  owner_im_id TEXT,
  owner_claim_source TEXT,
  conversation_source TEXT DEFAULT 'manual',
  conversation_nav_mode TEXT DEFAULT 'horizontal',
  binding_mode TEXT DEFAULT 'single_context',
  native_context_type TEXT DEFAULT 'none',
  feishu_chat_mode TEXT,
  feishu_group_message_type TEXT,
  sender_allowlist TEXT,
  channel_account_id TEXT
);

CREATE TABLE workspaces (
  jid TEXT PRIMARY KEY,
  folder TEXT NOT NULL,
  owner_user_id TEXT,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  is_home INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE agent_profiles (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  identity_prompt TEXT NOT NULL DEFAULT '',
  soul_prompt TEXT NOT NULL DEFAULT '',
  agents_prompt TEXT NOT NULL DEFAULT '',
  tools_prompt TEXT NOT NULL DEFAULT '',
  prompt_mode TEXT NOT NULL DEFAULT 'append',
  include_claude_preset INTEGER NOT NULL DEFAULT 1,
  avatar_emoji TEXT,
  avatar_color TEXT,
  avatar_url TEXT,
  model_config_id TEXT,
  runtime_policy TEXT NOT NULL DEFAULT '{}',
  identity_hash TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE channel_accounts (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  secret_ref TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  is_legacy_default INTEGER NOT NULL DEFAULT 0,
  auth_mode TEXT NOT NULL DEFAULT 'credentials',
  auth_status TEXT NOT NULL DEFAULT 'draft',
  transport_status TEXT NOT NULL DEFAULT 'disconnected',
  status TEXT NOT NULL DEFAULT 'disconnected',
  default_agent_profile_id TEXT,
  default_workspace_jid TEXT,
  last_error TEXT,
  connected_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(owner_user_id, provider, name)
);

CREATE TABLE scheduled_tasks (
  id TEXT PRIMARY KEY,
  group_folder TEXT NOT NULL,
  chat_jid TEXT NOT NULL,
  prompt TEXT NOT NULL,
  schedule_type TEXT NOT NULL,
  schedule_value TEXT NOT NULL,
  context_mode TEXT DEFAULT 'isolated',
  execution_type TEXT DEFAULT 'agent',
  script_command TEXT,
  next_run TEXT,
  last_run TEXT,
  last_result TEXT,
  status TEXT DEFAULT 'active',
  created_at TEXT NOT NULL,
  created_by TEXT,
  notify_channels TEXT,
  running_until TEXT,
  runner_id TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT '',
  deleted_at TEXT,
  execution_mode TEXT,
  workspace_jid TEXT,
  workspace_folder TEXT,
  delivery_route_jid TEXT
);

CREATE TABLE agent_builder_drafts (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  source_group TEXT NOT NULL,
  source_chat_jid TEXT NOT NULL,
  target_agent_profile_id TEXT,
  base_agent_version INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'ready',
  definition_json TEXT NOT NULL,
  assumptions_json TEXT NOT NULL DEFAULT '[]',
  prepared_turn_id TEXT,
  confirmation_phrase TEXT NOT NULL DEFAULT '',
  published_agent_profile_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE billing_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  tier INTEGER NOT NULL DEFAULT 0,
  monthly_cost_usd REAL NOT NULL DEFAULT 0,
  monthly_token_quota INTEGER,
  monthly_cost_quota REAL,
  daily_cost_quota REAL,
  weekly_cost_quota REAL,
  daily_token_quota INTEGER,
  weekly_token_quota INTEGER,
  rate_multiplier REAL NOT NULL DEFAULT 1.0,
  trial_days INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  display_price TEXT,
  highlight INTEGER NOT NULL DEFAULT 0,
  max_groups INTEGER,
  max_concurrent_containers INTEGER,
  max_im_channels INTEGER,
  max_mcp_servers INTEGER,
  max_storage_mb INTEGER,
  allow_overage INTEGER NOT NULL DEFAULT 0,
  features TEXT NOT NULL DEFAULT '[]',
  is_default INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE user_balances (
  user_id TEXT PRIMARY KEY,
  balance_usd REAL NOT NULL DEFAULT 0,
  total_deposited_usd REAL NOT NULL DEFAULT 0,
  total_consumed_usd REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE balance_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  amount_usd REAL NOT NULL,
  balance_after REAL NOT NULL,
  description TEXT,
  reference_type TEXT,
  reference_id TEXT,
  actor_id TEXT,
  source TEXT NOT NULL DEFAULT 'system_adjustment',
  operator_type TEXT NOT NULL DEFAULT 'system',
  notes TEXT,
  idempotency_key TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE user_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  started_at TEXT NOT NULL,
  expires_at TEXT,
  cancelled_at TEXT,
  trial_ends_at TEXT,
  notes TEXT,
  auto_renew INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (plan_id) REFERENCES billing_plans(id)
);

CREATE TABLE redeem_code_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL,
  user_id TEXT NOT NULL,
  redeemed_at TEXT NOT NULL
);

CREATE TABLE billing_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  user_id TEXT NOT NULL,
  actor_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE daily_usage (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  total_input_tokens INTEGER NOT NULL DEFAULT 0,
  total_output_tokens INTEGER NOT NULL DEFAULT 0,
  total_cost_usd REAL NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, date)
);

CREATE TABLE monthly_usage (
  user_id TEXT NOT NULL,
  month TEXT NOT NULL,
  total_input_tokens INTEGER NOT NULL DEFAULT 0,
  total_output_tokens INTEGER NOT NULL DEFAULT 0,
  total_cost_usd REAL NOT NULL DEFAULT 0,
  message_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, month)
);

CREATE TABLE usage_events (
  event_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  group_folder TEXT NOT NULL,
  agent_id TEXT,
  message_id TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_output_tokens INTEGER NOT NULL DEFAULT 0,
  provider_estimated_cost_usd REAL NOT NULL DEFAULT 0,
  billed_cost_usd REAL NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  num_turns INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE usage_records (
  id TEXT PRIMARY KEY,
  event_id TEXT,
  user_id TEXT NOT NULL,
  group_folder TEXT NOT NULL,
  agent_id TEXT,
  message_id TEXT,
  model TEXT NOT NULL DEFAULT 'unknown',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
  cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  provider_estimated_cost_usd REAL NOT NULL DEFAULT 0,
  billed_cost_usd REAL NOT NULL DEFAULT 0,
  duration_ms INTEGER DEFAULT 0,
  num_turns INTEGER DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'agent',
  usage_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE usage_daily_summary (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  model TEXT NOT NULL,
  date TEXT NOT NULL,
  total_input_tokens INTEGER NOT NULL DEFAULT 0,
  total_output_tokens INTEGER NOT NULL DEFAULT 0,
  total_cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  total_cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
  total_reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  total_cost_usd REAL NOT NULL DEFAULT 0,
  request_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, model, date)
);

INSERT INTO router_state (key, value) VALUES ('schema_version', '71');
