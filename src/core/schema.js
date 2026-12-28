// @ts-check
/**
 * Authoritative database schema for AutoForge (single SQLite file, `node:sqlite`).
 *
 * This file is the shared data contract between modules:
 *  - Timestamps are epoch milliseconds stored as INTEGER.
 *  - Columns holding JSON are TEXT and always contain valid JSON (never NULL unless stated).
 *  - Booleans are INTEGER 0/1.
 *  - Never edit a released migration; append a new one with the next version number.
 *
 * Table ownership (only the owning module writes; anyone may read):
 *   core      settings, secrets
 *   llm       llm_providers, llm_calls, llm_cache, llm_route_state
 *   engine    runs, run_steps, run_events, human_tasks
 *   builder   projects
 *   scheduler backlog
 *   workflows workflows, trigger_state
 *   capabilities  capabilities
 *   research  kb_sources, kb_chunks, kb_fts, kb_notes, research_sources
 *   lessons   lessons (LESSONS_TABLE_SQL in src/lessons/store.js)
 *   server    dashboard_sessions (created by src/server/sessions.js itself, not by a migration: nothing else reads
 *             it, and losing it only means signing in again)
 */

import { LESSONS_TABLE_SQL } from '../lessons/store.js';

/**
 * @typedef {{ version: number, name: string, sql: string }} Migration
 */

/** @type {Migration[]} */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'initial',
    sql: /* sql */ `
-- ───────────────────────── core ─────────────────────────
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,               -- JSON
  updated_at INTEGER NOT NULL
);

CREATE TABLE secrets (
  name       TEXT PRIMARY KEY,            -- e.g. "llm.freellmapi.key"
  ciphertext BLOB NOT NULL,               -- AES-256-GCM
  iv         BLOB NOT NULL,
  tag        BLOB NOT NULL,
  hint       TEXT NOT NULL DEFAULT '',    -- masked preview, e.g. "••••a1b2"
  updated_at INTEGER NOT NULL
);

-- ───────────────────────── llm ─────────────────────────
CREATE TABLE llm_providers (
  id          TEXT PRIMARY KEY,           -- slug: "freellmapi", "groq", "ollama", …
  kind        TEXT NOT NULL,              -- freellmapi | openai | ollama | mock
  label       TEXT NOT NULL,
  base_url    TEXT NOT NULL,              -- ends with /v1 (no trailing slash)
  secret_name TEXT,                       -- secrets.name holding the API key / URL token, NULL = keyless
  options     TEXT NOT NULL DEFAULT '{}', -- JSON ProviderOptions
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE llm_calls (                  -- one row per HTTP attempt (the usage ledger)
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  ts                INTEGER NOT NULL,
  run_id            TEXT,
  role              TEXT NOT NULL,        -- plan | code | review | fast | chat
  purpose           TEXT,                 -- free-form label, e.g. "build.spec"
  provider_id       TEXT NOT NULL,
  model             TEXT NOT NULL,        -- model requested
  routed_via        TEXT,                 -- actual upstream "<platform>/<model>" when the proxy reports it
  status            TEXT NOT NULL,        -- ok | rate_limited | quota | server_error | timeout | network | auth | model_gone | bad_request | context | empty | invalid_output | cancelled
  http_status       INTEGER,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms        INTEGER NOT NULL DEFAULT 0,
  cached            INTEGER NOT NULL DEFAULT 0,
  error             TEXT
);
CREATE INDEX llm_calls_ts ON llm_calls (ts);
CREATE INDEX llm_calls_run ON llm_calls (run_id);
CREATE INDEX llm_calls_provider_ts ON llm_calls (provider_id, ts);

CREATE TABLE llm_cache (
  key          TEXT PRIMARY KEY,          -- sha256 of the canonical request
  response     TEXT NOT NULL,             -- JSON LlmResult
  bytes        INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
);
CREATE INDEX llm_cache_last_used ON llm_cache (last_used_at);

CREATE TABLE llm_route_state (
  route_key            TEXT PRIMARY KEY,  -- "<provider_id>|<model>"
  cooldown_until       INTEGER NOT NULL DEFAULT 0,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error           TEXT,
  last_ok_at           INTEGER,
  disabled_reason      TEXT,              -- set when two requests were refused (401/403); the router asks again about once an hour
  updated_at           INTEGER NOT NULL
);

-- ───────────────────────── engine ─────────────────────────
CREATE TABLE runs (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL,         -- build | workflow | research | … (registered handler name)
  title            TEXT NOT NULL,
  status           TEXT NOT NULL,         -- queued | running | waiting_human | waiting_quota | sleeping | paused | succeeded | failed | cancelled
  input            TEXT NOT NULL DEFAULT '{}',
  output           TEXT,                  -- JSON, set on success
  error            TEXT,                  -- JSON serializeError(), set on failure
  priority         INTEGER NOT NULL DEFAULT 0,   -- higher runs first
  parent_run_id    TEXT,
  project_id       TEXT,
  workflow_id      TEXT,
  backlog_id       TEXT,
  trigger          TEXT NOT NULL DEFAULT 'manual', -- manual | cli | schedule | webhook | event | backlog | child
  ignore_window    INTEGER NOT NULL DEFAULT 0,   -- 1 = may run outside production windows
  progress         TEXT NOT NULL DEFAULT '{}',   -- JSON { phase, percent, detail }
  attempt          INTEGER NOT NULL DEFAULT 0,   -- number of times the handler was (re)entered
  wake_at          INTEGER,               -- for sleeping / waiting_quota
  wait_reason      TEXT,
  locked_by        TEXT,                  -- worker id holding the run
  heartbeat_at     INTEGER,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  pause_requested  INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  started_at       INTEGER,
  finished_at      INTEGER,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX runs_status ON runs (status, priority DESC, created_at);
CREATE INDEX runs_project ON runs (project_id);
CREATE INDEX runs_workflow ON runs (workflow_id);
CREATE INDEX runs_parent ON runs (parent_run_id);

CREATE TABLE run_steps (                  -- memoised durable steps
  run_id      TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  status      TEXT NOT NULL,              -- running | done | failed
  result      TEXT,                       -- JSON, set when done
  error       TEXT,                       -- JSON, set when failed
  attempt     INTEGER NOT NULL DEFAULT 1,
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  PRIMARY KEY (run_id, key)
);

CREATE TABLE run_events (                 -- append-only run log
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id  TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  ts      INTEGER NOT NULL,
  level   TEXT NOT NULL,                  -- debug | info | warn | error
  type    TEXT NOT NULL,                  -- log | status | phase | step | llm | command | human | artifact
  message TEXT NOT NULL,
  data    TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX run_events_run ON run_events (run_id, id);

CREATE TABLE human_tasks (
  id           TEXT PRIMARY KEY,
  run_id       TEXT NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
  step_key     TEXT NOT NULL,
  kind         TEXT NOT NULL,             -- approval | input | choice
  title        TEXT NOT NULL,
  body         TEXT NOT NULL DEFAULT '',  -- markdown shown to the person
  schema       TEXT,                      -- JSON Schema of the expected answer (kind = input)
  options      TEXT,                      -- JSON [{ value, label }] (kind = choice)
  status       TEXT NOT NULL,             -- pending | answered | cancelled
  answer       TEXT,                      -- JSON
  answered_via TEXT,                      -- dashboard | cli | api | auto
  created_at   INTEGER NOT NULL,
  answered_at  INTEGER,
  UNIQUE (run_id, step_key)
);
CREATE INDEX human_tasks_status ON human_tasks (status, created_at);

-- ───────────────────────── builder ─────────────────────────
CREATE TABLE projects (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,       -- directory name under the projects dir
  name        TEXT NOT NULL,
  kind        TEXT NOT NULL,              -- app | capability | workflow
  dir         TEXT NOT NULL,              -- absolute path
  stack       TEXT,                       -- stack template id, NULL for blueprint builds
  blueprint   TEXT,                       -- blueprint name when built from one
  status      TEXT NOT NULL,              -- building | verified | unverified | failed | archived
  request     TEXT NOT NULL,              -- the original natural-language request
  summary     TEXT NOT NULL DEFAULT '{}', -- JSON ProjectSummary (spec digest, verify results, how to run)
  last_run_id TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- ───────────────────────── scheduler ─────────────────────────
CREATE TABLE backlog (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'build',   -- run kind to create
  input      TEXT NOT NULL DEFAULT '{}',      -- JSON run input
  status     TEXT NOT NULL,                   -- pending | started | done | failed | skipped
  priority   INTEGER NOT NULL DEFAULT 0,
  run_id     TEXT,
  note       TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX backlog_status ON backlog (status, priority DESC, created_at);

-- ───────────────────────── workflows ─────────────────────────
CREATE TABLE workflows (
  id         TEXT PRIMARY KEY,            -- slug
  name       TEXT NOT NULL,
  definition TEXT NOT NULL,               -- JSON WorkflowDefinition
  enabled    INTEGER NOT NULL DEFAULT 1,
  origin     TEXT NOT NULL DEFAULT '{}',  -- JSON { builtIn?, runId?, capability? }
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE trigger_state (
  workflow_id   TEXT NOT NULL REFERENCES workflows (id) ON DELETE CASCADE,
  trigger_index INTEGER NOT NULL,
  last_fired_at INTEGER,
  next_fire_at  INTEGER,
  PRIMARY KEY (workflow_id, trigger_index)
);

-- ───────────────────────── capabilities ─────────────────────────
CREATE TABLE capabilities (
  name         TEXT NOT NULL,
  version      TEXT NOT NULL,
  kind         TEXT NOT NULL,             -- tool | blueprint | workflow
  dir          TEXT NOT NULL,             -- absolute install path
  manifest     TEXT NOT NULL,             -- JSON CapabilityManifest
  status       TEXT NOT NULL,             -- active | disabled | superseded | failed
  origin       TEXT NOT NULL DEFAULT '{}',-- JSON { builtIn?, projectId?, runId? }
  validation   TEXT NOT NULL DEFAULT '{}',-- JSON report of the install checks
  installed_at INTEGER NOT NULL,
  PRIMARY KEY (name, version)
);
CREATE INDEX capabilities_status ON capabilities (status);

-- ───────────────────────── research base ─────────────────────────
CREATE TABLE kb_sources (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL,             -- url | file | text | note
  uri          TEXT NOT NULL DEFAULT '',
  title        TEXT NOT NULL,
  collection   TEXT NOT NULL DEFAULT 'general',
  content_hash TEXT NOT NULL,
  bytes        INTEGER NOT NULL DEFAULT 0,
  meta         TEXT NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX kb_sources_dedupe ON kb_sources (collection, content_hash);
CREATE INDEX kb_sources_uri ON kb_sources (uri);

CREATE TABLE kb_chunks (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES kb_sources (id) ON DELETE CASCADE,
  ord       INTEGER NOT NULL,
  text      TEXT NOT NULL,
  tokens    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX kb_chunks_source ON kb_chunks (source_id, ord);

-- rowid of kb_fts == kb_chunks.id ; kept in sync by the research module (insert/delete together)
CREATE VIRTUAL TABLE kb_fts USING fts5 (
  title,
  text,
  source_id UNINDEXED,
  collection UNINDEXED,
  tokenize = 'porter unicode61'
);

CREATE TABLE kb_notes (
  id         TEXT PRIMARY KEY,
  topic      TEXT NOT NULL,
  question   TEXT NOT NULL,
  answer_md  TEXT NOT NULL,
  citations  TEXT NOT NULL DEFAULT '[]',  -- JSON [{ n, title, uri, sourceId }]
  collection TEXT NOT NULL DEFAULT 'general',
  run_id     TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX kb_notes_created ON kb_notes (created_at);
`,
  },
  { version: 2, name: 'lessons', sql: LESSONS_TABLE_SQL },
  {
    version: 3,
    name: 'roadmaps and research sources',
    sql: /* sql */ `
-- An item of a roadmap: which one, how often it was tried, and when the next attempt may begin.
ALTER TABLE backlog ADD COLUMN roadmap TEXT;
ALTER TABLE backlog ADD COLUMN item_key TEXT;
ALTER TABLE backlog ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE backlog ADD COLUMN max_attempts INTEGER NOT NULL DEFAULT 1;
ALTER TABLE backlog ADD COLUMN not_before INTEGER;
CREATE UNIQUE INDEX backlog_roadmap ON backlog (roadmap, item_key) WHERE roadmap IS NOT NULL;

-- A tool forgets everything between two calls, so its pauses, limits and results are remembered here.
CREATE TABLE research_sources (
  tool         TEXT PRIMARY KEY,           -- "builtin.web" or "cap.<capability>.<tool>"
  last_call_at INTEGER,
  day          TEXT,                       -- UTC date that calls_today belongs to
  calls_today  INTEGER NOT NULL DEFAULT 0,
  rest_until   INTEGER,
  failures     INTEGER NOT NULL DEFAULT 0, -- in a row
  last_error   TEXT,
  last_ok_at   INTEGER,
  calls        INTEGER NOT NULL DEFAULT 0,
  results      INTEGER NOT NULL DEFAULT 0,
  claims       INTEGER NOT NULL DEFAULT 0  -- checked claims in reports that rest on this source
);
`,
  },
];

/** Run statuses that will never change again. */
export const TERMINAL_RUN_STATUSES = /** @type {const} */ (['succeeded', 'failed', 'cancelled']);

/** Every run status. */
export const RUN_STATUSES = /** @type {const} */ ([
  'queued',
  'running',
  'waiting_human',
  'waiting_quota',
  'sleeping',
  'paused',
  'succeeded',
  'failed',
  'cancelled',
]);

/** LLM roles the router knows about. */
export const LLM_ROLES = /** @type {const} */ (['plan', 'code', 'review', 'fast', 'chat']);
