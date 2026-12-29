/**
 * Shared type contract for AutoForge.
 *
 * Every cross-module data shape and service interface lives here. Implementation files reference these
 * with JSDoc, e.g.  `@typedef {import('../types.js').Run} Run`  or  `@implements {import('../types.js').Engine}`.
 * This file has no runtime counterpart: it exists only for `npm run typecheck` and for readers.
 *
 * Change policy: this is the integration contract. Extend it (additively) when a module genuinely needs a new
 * shape; never silently diverge from it in an implementation.
 */

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Generic
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

/** The subset of JSON Schema understood by src/core/schema-validate.js. */
export interface JsonSchema {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null' | Array<'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null'>;
  title?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  default?: unknown;
}

export interface ValidationIssue {
  /** Dotted path to the offending value, `""` for the root. */
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  errors: ValidationIssue[];
}

export interface Clock {
  /** Epoch milliseconds. */
  now(): number;
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string, data?: Record<string, unknown>): void;
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
  error(message: string, data?: Record<string, unknown>): void;
  /** New logger whose scope is `<parent>.<scope>`. */
  child(scope: string): Logger;
}

/** Absolute paths used by AutoForge. Built by core/paths.js. */
export interface Paths {
  /** Install directory (contains package.json). */
  root: string;
  /** Data directory. Default `<root>/data`; override with env FORGE_HOME. */
  home: string;
  dbFile: string;
  logsDir: string;
  cacheDir: string;
  tmpDir: string;
  secretKeyFile: string;
  lockFile: string;
  /** Where built projects live: env FORGE_PROJECTS, `<home>/projects` when a home was chosen, else `<root>/projects`. */
  projectsDir: string;
  /** Installed (user/builder-added) capabilities: `<home>/capabilities`. */
  capabilitiesDir: string;
  /** Capabilities shipped with AutoForge: `<root>/capabilities`. */
  builtinCapabilitiesDir: string;
  /** Blueprints shipped with AutoForge: `<root>/blueprints`. */
  blueprintsDir: string;
  /** Workflow definitions shipped with AutoForge: `<root>/workflows`. */
  builtinWorkflowsDir: string;
  /** Dashboard static assets: `<root>/ui`. */
  uiDir: string;
}

export type SqlValue = string | number | bigint | null | Uint8Array;
/** Positional array, or an object whose keys match `:name` / `$name` / `@name` placeholders (bare keys, no prefix). */
export type SqlParams = SqlValue[] | Record<string, SqlValue>;

/** Thin synchronous wrapper over node:sqlite DatabaseSync (core/db.js). */
export interface Db {
  readonly file: string;
  exec(sql: string): void;
  run(sql: string, params?: SqlParams): { changes: number; lastInsertRowid: number };
  get<T = Record<string, unknown>>(sql: string, params?: SqlParams): T | undefined;
  all<T = Record<string, unknown>>(sql: string, params?: SqlParams): T[];
  /**
   * Run `fn` inside a transaction (BEGIN IMMEDIATE … COMMIT, ROLLBACK on throw). Nested calls use savepoints.
   * `fn` MUST be synchronous: no awaits inside a transaction.
   */
  tx<T>(fn: () => T): T;
  close(): void;
}

/** JSON key/value settings persisted in the `settings` table (core/settings.js). */
export interface SettingsStore {
  /** Stored value deep-merged over `fallback` when both are plain objects; otherwise stored value or fallback. */
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  /** All settings (optionally only keys starting with `prefix`). */
  all(prefix?: string): Record<string, unknown>;
}

/** Encrypted-at-rest secrets (API keys). Values never leave the process except to the provider they belong to. */
export interface SecretStore {
  set(name: string, value: string): void;
  get(name: string): string | undefined;
  has(name: string): boolean;
  delete(name: string): void;
  /** Masked preview such as `••••a1b2`. */
  hint(name: string): string | undefined;
  list(): Array<{ name: string; hint: string; updatedAt: number }>;
}

/** In-process publish/subscribe (core/events.js). Topics are dotted, e.g. `run.status`. */
export interface EventBus {
  emit(topic: string, payload: Record<string, unknown>): void;
  /** `pattern` is an exact topic, a prefix ending in `.*` (e.g. `run.*`), or `*` for everything. Returns unsubscribe. */
  on(pattern: string, listener: (topic: string, payload: Record<string, unknown>) => void): () => void;
}

/** Result of running an external command through core/proc.js. */
export interface CommandResult {
  /** Exit code, or null when the process was killed by a signal / never started. */
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  /** stdout and stderr interleaved in arrival order (what a terminal would have shown). */
  output: string;
  timedOut: boolean;
  /** True when output exceeded `maxOutputBytes` and was cut (the process keeps running to completion). */
  truncated: boolean;
  /** True when the executable could not be found / started. */
  spawnFailed: boolean;
  durationMs: number;
}

export interface CommandSpec {
  /** Short label shown in logs and reports, e.g. `unit tests`. */
  name: string;
  cmd: string;
  args: string[];
  timeoutMs?: number;
  env?: Record<string, string>;
}

export interface RunCommandOptions {
  cmd: string;
  args?: string[];
  cwd: string;
  /** Extra environment variables. The child gets a sanitised base environment, never AutoForge secrets. */
  env?: Record<string, string>;
  /** Default 120000. */
  timeoutMs?: number;
  /** Default 200000 (applies to stdout+stderr combined). */
  maxOutputBytes?: number;
  stdin?: string;
  signal?: AbortSignal;
  /** Called with each chunk as it arrives (already decoded as UTF-8). */
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
}

/** A long-running child process started through core/proc.js (e.g. a built app's dev server). */
export interface ManagedProcess {
  readonly pid: number | undefined;
  readonly startedAt: number;
  /** Resolves when the process exits. */
  readonly exited: Promise<{ code: number | null; signal: string | null }>;
  /** Most recent output (bounded ring buffer). */
  recentOutput(): string;
  isRunning(): boolean;
  /** Kill the whole process tree; resolves once it is gone. Safe to call twice. */
  stop(graceMs?: number): Promise<void>;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * LLM gateway (src/llm)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export type Role = 'plan' | 'code' | 'review' | 'fast' | 'chat';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ProviderLimits {
  /** Requests per minute / day, tokens per minute / day. Missing = unknown / unlimited. */
  rpm?: number;
  rpd?: number;
  tpm?: number;
  tpd?: number;
  /** Max simultaneous requests to this provider. Default 2. */
  concurrency?: number;
}

export interface ProviderOptions {
  /** Extra HTTP headers sent with every request. */
  headers?: Record<string, string>;
  /**
   * How the secret is presented:
   *  - `bearer`    Authorization: Bearer <secret>   (default)
   *  - `url-token` FreeLLMAPI revocable URL token: requests go to `<origin>/v1/t/<secret>/…`, no auth header
   *  - `none`      keyless (local Ollama, LM Studio)
   */
  auth?: 'bearer' | 'url-token' | 'none';
  limits?: ProviderLimits;
  /** Use SSE streaming for completions. Default true. */
  stream?: boolean;
  /** Total time budget for one attempt. Default 600000. */
  timeoutMs?: number;
  /** Give up when a streamed answer has not begun after this long; the next model is asked. Default: `timeoutMs`. */
  headersTimeoutMs?: number;
  /** Abort a stream that produced nothing for this long. Default 120000. */
  idleTimeoutMs?: number;
  /** Whether `response_format: { type: 'json_object' }` may be sent. Default true for freellmapi, false otherwise. */
  jsonMode?: boolean;
  /**
   * Extra fields merged into every chat-completions request body, for provider-specific parameters such as
   * `{ "reasoning_effort": "low" }`. Core fields (model, messages, stream) cannot be overridden.
   */
  extraBody?: Record<string, unknown>;
  /** Model ids discovered through GET /models, newest discovery wins. */
  models?: string[];
  modelsFetchedAt?: number;
}

export interface ProviderConfig {
  /** Slug, unique. */
  id: string;
  kind: 'freellmapi' | 'openai' | 'ollama' | 'mock';
  label: string;
  /** Chat-completions base, ends with `/v1` style path and has no trailing slash, e.g. `http://localhost:3001/v1`. */
  baseUrl: string;
  /** Name in the SecretStore, or null for keyless providers. */
  secretName: string | null;
  options: ProviderOptions;
  enabled: boolean;
}

/** One candidate (provider, model) for a role. Routes are tried in array order. */
export interface Route {
  provider: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
}

export type RoutesByRole = Record<Role, Route[]>;

export interface LlmRequest {
  role: Role;
  messages: ChatMessage[];
  /** Ledger label such as `build.spec`; keep it short and stable. */
  purpose?: string;
  runId?: string;
  temperature?: number;
  maxTokens?: number;
  /** Ask the provider for a JSON object (response_format) when it supports that. The text is still validated by the caller. */
  jsonMode?: boolean;
  stop?: string[];
  /** Default: settings `llm.defaults.cacheEnabled`. Set false to force a fresh completion. */
  cache?: boolean;
  /** Change this to obtain a different sample for an otherwise identical prompt (e.g. the repair attempt number). */
  cacheSalt?: string;
  signal?: AbortSignal;
  /** Default true: when the model stops because of the output-token limit, ask it to continue and stitch the pieces. */
  continueOnLength?: boolean;
  /** Hint for FreeLLMAPI routing (`X-FreeLLM-Task-Type`). Default: `code` for roles plan/code/review, `chat` otherwise. */
  taskType?: 'code' | 'chat';
  /**
   * `completeJson`: keep rejected answers in the cache. Set when `cacheSalt` already belongs to one attempt of one run:
   * the run gets back what it had after a pause, and nobody else can.
   */
  keepRejected?: boolean;
}

export interface LlmUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** True when the provider did not report usage and the numbers are local estimates. */
  estimated: boolean;
}

export interface LlmResult {
  text: string;
  finishReason: 'stop' | 'length' | 'content_filter' | 'tool_calls' | 'unknown';
  usage: LlmUsage;
  providerId: string;
  /** Model id that was requested (e.g. `auto:smart`). */
  model: string;
  /** Actual upstream `<platform>/<model>` when known (FreeLLMAPI `X-Routed-Via`), else null. */
  routedVia: string | null;
  cached: boolean;
  latencyMs: number;
  /** How many automatic "continue" round-trips were stitched into `text`. */
  continuations: number;
  /** Where the answer is kept in the cache; needed by `LlmRouter.forget`. Absent when it is not cached. */
  cacheKey?: string;
}

export interface RouteStatus {
  role: Role;
  provider: string;
  model: string;
  available: boolean;
  /** Epoch ms when it becomes usable again, 0 when available. */
  cooldownUntil: number;
  consecutiveFailures: number;
  lastError: string | null;
  disabledReason: string | null;
  /** The provider said that it does not offer this model (any more); `lastError` holds its words. */
  modelGone?: boolean;
  /**
   * Why the route is not used right now, in words for a person; absent when it may be used. `gone_once`: the provider
   * answered once that it does not offer the model and is asked again; `gone`: confirmed, rests a day; `missing`:
   * not installed on a local server; `resting`: an ordinary pause; `disabled`: refused twice; asked again about once an hour.
   */
  note?: { state: 'gone_once' | 'gone' | 'missing' | 'resting' | 'disabled'; until: number | null; text: string };
}

export interface RouterStatus {
  routes: RouteStatus[];
  /** Calls / tokens recorded in the ledger since local midnight. */
  today: { calls: number; okCalls: number; promptTokens: number; completionTokens: number };
  /** Per-role: null when a route is usable now, else the epoch ms to wait for. */
  nextAvailableAt: Record<Role, number | null>;
  configured: boolean;
}

export interface LlmRouter {
  /**
   * Complete a chat request for a role, failing over across that role's routes.
   * @throws LlmUnavailableError when no route can serve now (carries `retryAt`)
   * @throws LlmContextError when every usable route refused the prompt because of its size
   * @throws LlmBadRequestError / LlmAuthError when retrying elsewhere cannot help
   * @throws CancelledError when `signal` aborts
   */
  complete(request: LlmRequest): Promise<LlmResult>;
  /**
   * Complete and parse a JSON value that validates against `schema`; on invalid output the model is shown the
   * validation errors and asked again (at most `maxRepairs`, default 2).
   * @throws LlmInvalidOutputError when still invalid afterwards
   */
  completeJson<T = unknown>(
    request: LlmRequest & { schema: JsonSchema; schemaName?: string; example?: unknown; maxRepairs?: number },
  ): Promise<{ value: T; result: LlmResult }>;
  /**
   * Remove an answer from the cache because it turned out to be unusable, so that the same request is asked again.
   * `completeJson` does this itself for answers that do not validate.
   */
  forget?(result: LlmResult): void;
  status(): RouterStatus;
  /** null = some route for the role is usable now; otherwise the earliest epoch ms worth retrying. */
  nextAvailableAt(role: Role): number | null;
  /** Re-read providers, routes and defaults from the database (call after settings change). */
  reload(): void;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Durable run engine (src/engine)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_human'
  | 'waiting_quota'
  | 'sleeping'
  | 'paused'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type RunTrigger = 'manual' | 'cli' | 'schedule' | 'webhook' | 'event' | 'backlog' | 'child';

export interface RunProgress {
  phase?: string;
  /** 0–100 */
  percent?: number;
  detail?: string;
  /** How often a person has retried the run (`Engine.retryRun`). */
  retries?: number;
}

export interface SerializedError {
  name: string;
  code: string;
  message: string;
  details: Record<string, unknown>;
  retryable: boolean;
  stack?: string;
}

export interface Run {
  id: string;
  kind: string;
  title: string;
  status: RunStatus;
  input: unknown;
  output: unknown;
  error: SerializedError | null;
  priority: number;
  parentRunId: string | null;
  projectId: string | null;
  workflowId: string | null;
  backlogId: string | null;
  trigger: RunTrigger;
  ignoreWindow: boolean;
  progress: RunProgress;
  attempt: number;
  wakeAt: number | null;
  waitReason: string | null;
  cancelRequested: boolean;
  pauseRequested: boolean;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  updatedAt: number;
}

export interface NewRun {
  kind: string;
  title: string;
  input?: unknown;
  priority?: number;
  parentRunId?: string;
  projectId?: string;
  workflowId?: string;
  backlogId?: string;
  trigger?: RunTrigger;
  ignoreWindow?: boolean;
}

export interface RunStep {
  runId: string;
  key: string;
  status: 'running' | 'done' | 'failed';
  result: unknown;
  error: SerializedError | null;
  attempt: number;
  startedAt: number;
  finishedAt: number | null;
}

export type RunEventType = 'log' | 'status' | 'phase' | 'step' | 'llm' | 'command' | 'human' | 'artifact';

export interface RunEvent {
  id: number;
  runId: string;
  ts: number;
  level: LogLevel;
  type: RunEventType;
  message: string;
  data: Record<string, unknown>;
}

export interface HumanTaskRequest {
  kind: 'approval' | 'input' | 'choice';
  title: string;
  /** Markdown shown to the person. */
  body?: string;
  /** Required for kind `input`: schema of the answer object. */
  schema?: JsonSchema;
  /** Required for kind `choice`. */
  options?: Array<{ value: string; label: string }>;
}

/**
 * Answer shapes by kind:
 *   approval → { approved: boolean, comment?: string }
 *   input    → an object valid against `schema`
 *   choice   → { value: string, comment?: string }
 */
export interface HumanTask extends HumanTaskRequest {
  id: string;
  runId: string;
  stepKey: string;
  status: 'pending' | 'answered' | 'cancelled';
  answer: unknown;
  answeredVia: string | null;
  createdAt: number;
  answeredAt: number | null;
}

/**
 * Handed to every run handler. All durable state goes through this object so a run can be resumed
 * after a crash, a quota pause or a human gate simply by calling the handler again.
 */
export interface RunContext<I = unknown> {
  readonly runId: string;
  readonly input: I;
  /** 1 on first entry, incremented each time the handler is re-entered after a suspension or restart. */
  readonly attempt: number;
  /** Aborts on cancel, pause and shutdown. Pass it to every LLM call and command. */
  readonly signal: AbortSignal;
  readonly services: Services;
  /** Current run row (re-read on access). */
  getRun(): Run;
  log(level: LogLevel, message: string, data?: Record<string, unknown>): void;
  event(type: RunEventType, message: string, data?: Record<string, unknown>, level?: LogLevel): void;
  progress(progress: RunProgress): void;
  /**
   * Durable step. The first successful execution stores `fn`'s JSON-serialisable result under `key`; later calls
   * with the same key (same run) return the stored result without running `fn`. A step that throws is recorded
   * as failed and re-executed on the next entry. `fn` must be idempotent.
   *  - LlmUnavailableError thrown inside is converted into a `waiting_quota` suspension.
   *  - `retries` re-runs `fn` in place on retryable ForgeErrors (default 0).
   */
  step<T>(key: string, fn: () => Promise<T> | T, options?: { retries?: number }): Promise<T>;
  /** Ask a person. Suspends the run (`waiting_human`) until answered; returns the answer on re-entry. */
  human<T = unknown>(key: string, request: HumanTaskRequest): Promise<T>;
  /** Durable timers: the deadline is fixed on first call and survives restarts. */
  sleep(key: string, ms: number): Promise<void>;
  sleepUntil(key: string, epochMs: number): Promise<void>;
  /**
   * Run another registered kind as a child run and return its output. The child is created once (memoised by
   * `key`), inherits priority and ignoreWindow, and the parent suspends until the child is terminal.
   * @throws ForgeError (code E_CHILD_FAILED, details.childRunId / details.error) when the child failed or was cancelled
   */
  child<O = unknown>(key: string, run: Pick<NewRun, 'kind' | 'title' | 'input' | 'projectId' | 'workflowId'>): Promise<O>;
  /** Attach the run to a project (sets runs.project_id). */
  setProject(projectId: string): void;
  /** Cooperative cancellation point: throws CancelledError if cancel was requested, suspends if pause was requested. */
  checkpoint(): void;
}

export type RunHandler<I = any, O = any> = (ctx: RunContext<I>, input: I) => Promise<O>;

export interface RunFilter {
  status?: RunStatus[];
  kind?: string;
  projectId?: string;
  workflowId?: string;
  parentRunId?: string;
  limit?: number;
  offset?: number;
}

export interface Engine {
  registerKind(kind: string, handler: RunHandler): void;
  hasKind(kind: string): boolean;
  createRun(run: NewRun): Run;
  /** @throws NotFoundError */
  getRun(id: string): Run;
  findRun(id: string): Run | undefined;
  /** Newest first. */
  listRuns(filter?: RunFilter): Run[];
  /** Oldest first. */
  listEvents(runId: string, options?: { afterId?: number; limit?: number }): RunEvent[];
  listSteps(runId: string): RunStep[];
  cancelRun(id: string): Run;
  pauseRun(id: string): Run;
  /** paused → queued. */
  /** Continue a paused run. With `now`, a run that waits for model capacity is asked again at once. */
  resumeRun(id: string, options?: { now?: boolean }): Run;
  /** failed | cancelled → queued, keeping completed steps so work continues where it stopped. */
  retryRun(id: string): Run;
  listHumanTasks(filter?: { status?: HumanTask['status']; runId?: string }): HumanTask[];
  /** @throws NotFoundError */
  getHumanTask(id: string): HumanTask;
  /** Validates the answer, stores it and re-queues the run. @throws ValidationError | ConflictError */
  answerHumanTask(id: string, answer: unknown, via: string): HumanTask;
  /** Ids of runs that count as `running` although their worker is dead: killed, or silent for a minute. */
  listInterrupted(): string[];
  /**
   * Re-queue runs left `running` by a dead worker (see `listInterrupted`). Returns how many.
   * `force` re-queues every run this process is not executing; only the holder of the daemon lock may use it.
   */
  recoverOrphans(options?: { force?: boolean }): number;
  /**
   * Start as many runnable runs as concurrency allows and return immediately with the number started.
   * Runnable = queued, or sleeping / waiting_quota whose wake_at has passed.
   * When `withinWindow` is false only runs with ignoreWindow are eligible.
   * `closedUntil` is asked at every checkpoint of the runs started here: null while the production window is open,
   * otherwise when the next one starts (`at: null` = not known). A run without ignoreWindow then sleeps until that
   * time; it also continues as soon as a tick finds a window open.
   */
  tick(options?: { withinWindow?: boolean; closedUntil?: () => { at: number | null } | null }): number;
  activeCount(): number;
  /**
   * Execute one run inline until it reaches a terminal state or a suspension this call cannot resolve.
   * `waitForTimers` (default true) sleeps through `sleeping` / `waiting_quota` up to `maxWaitMs`.
   */
  runToCompletion(runId: string, options?: { waitForTimers?: boolean; maxWaitMs?: number }): Promise<Run>;
  /** Resolves when no run is executing in this process. */
  idle(): Promise<void>;
  /** Abort active runs (they return to `queued`) and stop accepting work. */
  shutdown(): Promise<void>;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Tools (src/tools)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export type ToolRisk = 'safe' | 'write' | 'exec' | 'network';

export interface ToolContext {
  /** Absolute workspace root the tool is confined to, or null when the tool needs no file access. */
  workspace: string | null;
  runId?: string;
  signal?: AbortSignal;
  services: Services;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

export interface ToolDefinition {
  /** Dotted lowercase name, e.g. `fs.read`, `kb.search`, `cap.<capability>.<tool>`. */
  name: string;
  description: string;
  inputSchema: JsonSchema;
  risk: ToolRisk;
  /** `builtin` or `capability:<name>`. */
  source: string;
  /** Per-call time limit in milliseconds (or a function of the input). Default: the registry's limit. */
  timeoutMs?: number | ((input: any, ctx: ToolContext) => number);
  handler: (input: any, ctx: ToolContext) => Promise<unknown>;
}

export interface ToolRegistry {
  register(tool: ToolDefinition): void;
  unregister(name: string): void;
  get(name: string): ToolDefinition | undefined;
  list(filter?: { source?: string; risk?: ToolRisk[] }): ToolDefinition[];
  /** Validate input against the tool schema, run it and return a JSON-serialisable result. */
  invoke(name: string, input: unknown, ctx: ToolContext): Promise<unknown>;
  /** Prompt-ready description (name, purpose, input schema) of the given tools, or all tools. */
  describe(names?: string[]): string;
}

/** Decides which external commands generated code and agents may run (src/tools/policy.js). */
export interface SafetySettings {
  /** Executable base names that may be launched, e.g. `node`, `npm`, `python`. */
  allowedCommands: string[];
  /** Extra regular expressions (source strings) that reject a command line when they match. */
  deniedPatterns: string[];
  /** Whether package installs that hit the network (`npm install`, `pip install`) are allowed. */
  allowNetworkInstall: boolean;
  commandTimeoutMs: number;
  maxOutputBytes: number;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Research base (src/research)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export interface KbSource {
  id: string;
  kind: 'url' | 'file' | 'text' | 'note';
  uri: string;
  title: string;
  collection: string;
  contentHash: string;
  bytes: number;
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
  chunkCount?: number;
}

export interface KbHit {
  chunkId: number;
  sourceId: string;
  title: string;
  uri: string;
  collection: string;
  /** Short highlighted excerpt. */
  snippet: string;
  /** Full chunk text. */
  text: string;
  /** Higher is better. */
  score: number;
}

export interface KbNote {
  id: string;
  topic: string;
  question: string;
  answerMd: string;
  /** `quote`, `date`, `kind` and `tool` (where it was found) come from the deep research bot. */
  citations: Array<{
    n: number; title: string; uri: string; sourceId?: string;
    quote?: string; date?: string; kind?: string; tool?: string;
  }>;
  collection: string;
  runId: string | null;
  createdAt: number;
}

export interface ResearchBase {
  /** Adds (or returns the existing identical) source and indexes its chunks. */
  addText(input: { title: string; text: string; uri?: string; collection?: string; kind?: KbSource['kind']; meta?: Record<string, unknown> }): KbSource;
  /** Fetches the page through the WebClient, then addText. */
  addUrl(url: string, options?: { collection?: string }): Promise<KbSource>;
  addFile(filePath: string, options?: { collection?: string; title?: string }): KbSource;
  search(query: string, options?: { limit?: number; collection?: string }): KbHit[];
  getSource(id: string): (KbSource & { text: string }) | undefined;
  listSources(options?: { collection?: string; limit?: number; offset?: number }): KbSource[];
  removeSource(id: string): boolean;
  saveNote(note: Omit<KbNote, 'id' | 'createdAt'>): KbNote;
  listNotes(options?: { collection?: string; limit?: number }): KbNote[];
  stats(): { sources: number; chunks: number; notes: number; collections: string[] };
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  engine: string;
}

export interface WebPage {
  url: string;
  title: string;
  /** Readable plain text extracted from the page. */
  text: string;
  contentType: string;
  bytes: number;
  /** True when the page was larger than the size cap and `text` is only its beginning. */
  truncated?: boolean;
  /** The beginning of the page as it was sent; only when asked for with `withHtml`, and only for HTML. */
  html?: string;
}

export interface WebClient {
  /**
   * Tries the configured engines in order; returns [] when those that answered found nothing.
   * @throws ForgeError E_SEARCH_FAILED when no engine answered at all, or none is set up
   */
  search(query: string, options?: { limit?: number; signal?: AbortSignal }): Promise<WebSearchResult[]>;
  /** @throws PolicyError for blocked URLs, ForgeError for fetch problems */
  fetchPage(
    url: string, options?: { maxBytes?: number; timeoutMs?: number; signal?: AbortSignal; withHtml?: boolean },
  ): Promise<WebPage>;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Capabilities & blueprints (src/capabilities)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export interface CapabilityToolSpec {
  /** Local tool name (lowercase, digits, dashes, dots); registered as `cap.<capability>.<name>`. */
  name: string;
  description: string;
  inputSchema: JsonSchema;
  risk?: ToolRisk;
  timeoutMs?: number;
  /** What the tool is for. The contract of the role is checked when the capability is installed. */
  offers?: ToolOffer;
}

/** What the deep research bot can use a tool for (src/capabilities/roles.js). */
export type ResearchRole = 'research.search' | 'research.read' | 'research.check' | 'research.date';

export type ResearchField =
  'general' | 'science' | 'medicine' | 'software' | 'experience' | 'numbers' | 'law' | 'books' | 'news' | 'archive';

/** How a source that is searched wants to be asked (src/capabilities/roles.js). */
export type ResearchAsk = 'words' | 'few words' | 'name';

export interface ToolOffer {
  role: ResearchRole;
  goodFor: ResearchField[];
  /** Only for the role research.search. Default "words". "name": one name, maybe with a version: "fastify 5.0.0". */
  asks?: ResearchAsk;
  /** The only hosts the tool may ask, over https. Empty for a tool that needs no network. */
  hosts: string[];
  /** Relative path of the recorded cases, `{ cases: ReplayCase[] }`, that the tool has to pass. */
  contract: string;
  limits?: {
    /** Shortest time between two calls. */
    pauseMs?: number;
    perDay?: number;
  };
}

/** One request and its recorded answer. Parameters are compared by name and value, never by order. */
export interface ReplayExchange {
  request: {
    method?: 'GET' | 'POST';
    /** Address without a query. */
    url: string;
    /** `$set`: names joined with commas, which may be sent in any order. */
    query?: Record<string, string | number | { $set: string }>;
    /** Parameters that may be sent or left out. */
    optional?: string[];
    body?: unknown;
  };
  response: { status?: number; headers?: Record<string, string>; body: string | object };
  /** How often this request may be made. Default 1. */
  times?: number;
}

export interface ReplayCase {
  name: string;
  /** Where the answer comes from, for people: real, or in the real form with made values. */
  note?: string;
  input: Record<string, unknown>;
  exchanges: ReplayExchange[];
  /** The result. `{ "$any": "text" }` in it stands for any text that is not empty. */
  expect?: unknown;
  /** Name of the error the tool has to throw instead of answering. */
  expectError?: 'RateLimited' | 'SourceError';
}

/** `item.json` of a kit: everything about a small program except its code. */
export interface KitItem {
  /** Which rules hold for the program: `rules/<form>.md` of its roadmap. */
  form: 'search' | 'read' | 'check' | 'data' | 'date' | 'package';
  manifest: CapabilityManifest;
  spec: Omit<Spec, 'stack'>;
  plan: Plan;
  /** What the source's interface is, for the model that writes the program. */
  facts: string;
}

/** `capability.json` at the root of a capability directory. */
export interface CapabilityManifest {
  name: string;
  /** semver `major.minor.patch` */
  version: string;
  kind: 'tool' | 'blueprint' | 'workflow';
  title?: string;
  description: string;
  keywords?: string[];
  /** kind `tool`: ES module (relative path) exporting `tools`, an object mapping tool name → async (input, ctx) => result. */
  entry?: string;
  tools?: CapabilityToolSpec[];
  /** kind `workflow`: relative paths of workflow definition JSON files. */
  workflows?: string[];
  /** kind `blueprint`: relative path of the blueprint.json. */
  blueprint?: string;
  /** Command that must exit 0 before the capability is activated. Runs with cwd = capability dir. */
  test?: { cmd: string; args: string[]; timeoutMs?: number };
  /** Example tool invocations executed after tests; each must succeed (and match `expect` when given). */
  selfcheck?: Array<{ tool: string; input: unknown; expect?: JsonSchema }>;
}

export interface CapabilityRecord {
  name: string;
  version: string;
  kind: CapabilityManifest['kind'];
  dir: string;
  manifest: CapabilityManifest;
  status: 'active' | 'disabled' | 'superseded' | 'failed';
  /**
   * `startAgain`: ids of its workflows that were on when it was switched off or replaced by another version;
   * switching it on, or going back to it, brings them back. `editedWorkflows`: workflows of it that a person changed.
   */
  origin: {
    builtIn?: boolean; projectId?: string; runId?: string; startAgain?: string[]; editedWorkflows?: string[];
    /** The kit it was built from. The next tool from the same kit may take its place. */
    kit?: string;
    /** The version of another origin that was in use before this one; the first rollback returns to it. */
    replacedVersion?: string;
  };
  validation: { ok: boolean; checks: Array<{ name: string; ok: boolean; detail: string; skipped?: boolean }> };
  installedAt: number;
}

export interface CapabilityRegistry {
  /** Install built-in capabilities that are missing or outdated and register every active capability's tools, blueprints and workflows. */
  loadAll(): Promise<void>;
  /** The version a rollback of this capability would return to, or null when there is none. */
  rollbackVersion(name: string): string | null;
  /** Point records at their own files again after a crash during an installation; returns what was repaired. */
  repairFolders(): Array<{ name: string; version: string; dir: string; at: number }>;
  list(): CapabilityRecord[];
  get(name: string): CapabilityRecord | undefined;
  /**
   * Validate (manifest, entry syntax, tests, selfchecks in an isolated child process), copy into the capabilities
   * directory and activate. A failed validation leaves the previously active version untouched. Files of the same
   * version that are replaced are kept as version `x.y.z+n`, so that `rollback` can bring them back.
   * `replace` allows replacing a capability of another origin (another project, or one that comes with AutoForge).
   * Only a person may ask for that; an automatic install must never set it.
   * @throws ValidationError with the validation report
   * @throws ConflictError when the name belongs to a capability of another origin and `replace` is not set
   */
  installFromDir(dir: string, options?: { origin?: CapabilityRecord['origin']; signal?: AbortSignal; replace?: boolean }): Promise<CapabilityRecord>;
  disable(name: string): void;
  enable(name: string): Promise<void>;
  /** Re-activate the previous version. @throws ConflictError when there is none */
  rollback(name: string): Promise<CapabilityRecord>;
  remove(name: string): void;
  /** Run one tool of an active capability in an isolated child process. */
  invokeTool(capability: string, tool: string, input: unknown, options?: { timeoutMs?: number; signal?: AbortSignal; workspace?: string | null }): Promise<unknown>;
}

/** `blueprint.json`: a verified, parameterised project template the builder can instantiate. */
export interface BlueprintManifest {
  name: string;
  version: string;
  title: string;
  description: string;
  /** Lowercase words/phrases used to match build requests. */
  keywords: string[];
  /** Directory (relative to blueprint.json) copied to create a project. */
  templateDir: string;
  /** Path (relative to the project root) of the JSON config file the builder generates. */
  configFile: string;
  /** Schema the generated config must satisfy. */
  configSchema: JsonSchema;
  /** Guidance given to the LLM for turning a request into the config. */
  customization: {
    guidance: string;
    /** Glob-free list of project-relative files the LLM may additionally edit (content/theme files). */
    editableFiles?: string[];
    /**
     * Dotted config paths holding facts a model must never make up (phone numbers, e-mail, addresses…). A generated
     * value at such a path is kept only if it appears literally in the request or was supplied by the person;
     * otherwise it is blanked and reported as something the person still has to fill in.
     */
    noInvent?: string[];
  };
  /** Commands (cwd = project root) that must all pass for the project to count as verified. */
  verify: CommandSpec[];
  /** How to run the instantiated project. `portEnv` is the env var that sets the listening port. */
  run: { cmd: string; args: string[]; env?: Record<string, string>; portEnv: string; defaultPort: number; healthPath: string };
  /** Project-relative docs the final report should point to. */
  docs?: string[];
  /** Ids of the lessons (`knowledge/lessons`) that the template was built with; build reports list them. */
  implementsLessons?: string[];
}

export interface BlueprintRecord {
  manifest: BlueprintManifest;
  /** Absolute directory containing blueprint.json. */
  dir: string;
  source: string;
}

export interface BlueprintLibrary {
  register(dir: string, source: string): BlueprintRecord;
  unregister(name: string): void;
  list(): BlueprintRecord[];
  get(name: string): BlueprintRecord | undefined;
  /** Best keyword match for a request with a score in [0,1]; null when nothing matches reasonably. */
  match(request: string): { blueprint: BlueprintRecord; score: number; matched: string[] } | null;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Builder (src/builder)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export interface BuildGates {
  /** Pause for human approval after the spec, after the plan, and before marking the project released. */
  spec?: boolean;
  plan?: boolean;
  release?: boolean;
}

/** Input of run kind `build`. */
export interface BuildInput {
  /** What to build, in plain language. */
  request: string;
  /** Preferred project name (a unique slug is derived). */
  name?: string;
  /** `auto` picks a blueprint when one matches well, else builds from scratch. Default `auto`. */
  mode?: 'auto' | 'blueprint' | 'scratch';
  /** Force a specific blueprint (implies mode `blueprint`). */
  blueprint?: string;
  /** What to produce. Default `app`. */
  kind?: 'app' | 'capability' | 'workflow';
  gates?: BuildGates;
  /** Use the research base / web research before specifying. Default `auto` (only when the request has unknowns). */
  research?: 'auto' | 'on' | 'off';
  limits?: { maxRepairRounds?: number; maxReviewRounds?: number; maxFiles?: number };
  /** Blueprint config values supplied by the person; they always win over generated values. */
  config?: Record<string, unknown>;
  /** kind `capability`: install into the registry after verification. Default true. */
  install?: boolean;
  /**
   * Build from a kit, `<roadmap>/<item>`: specification, plan and tests are fixed, the model writes the code. Only a
   * roadmap or a person at the command line sets this; the API refuses it.
   */
  kit?: string;
  /** The version of that kit when a roadmap asked for it: the item is done when its tool has at least this version. */
  kitVersion?: string;
  /**
   * Add to a project that was built in steps: one wish, or what is still missing (`missing`). `yes`: ask nobody. The
   * `request` is not read then.
   */
  step?: {
    project: string; wish?: string; missing?: boolean; yes?: boolean;
    /**
     * Start the step for one wish of the request that is in no feature: its place in `growth.unmet`, from 0. The wish is
     * then its quote. When `wish` is given as well it must be that quote, so that a list that has changed is noticed.
     */
    unmet?: number;
  };
  /** Run every check on a project that was built in steps, and store the result. No model is asked. */
  check?: { project: string };
  /**
   * A person does not need a wish of the request that is in no feature: take it off `growth.unmet` (place from 0; with
   * `quote` only when it is still that one), then do what `check` does, so that the state of the project is up to date.
   */
  strike?: { project: string; unmet: number; quote?: string };
}

export interface SpecFeature {
  /** Short id such as `F1`. */
  id: string;
  title: string;
  description: string;
  /** Observable, testable statements. */
  acceptance: string[];
  /** Ids of earlier features that this one uses. Only on stacks that are built in steps. */
  needs?: string[];
}

/** A feature of a project that is built in steps (builder/growth.js). */
export interface GrowthFeature {
  id: string;
  /** Set for `kept`: 3 → its files are named 03-… */
  number?: number;
  title: string;
  description: string;
  statements: Array<{ id: string; text: string; test: string | null; alreadyTrue?: boolean }>;
  needs?: string[];
  state: 'kept' | 'missing' | 'skipped';
  attempts: number;
  /** Why it is not in the project. */
  why?: string;
  files?: { added: string[]; changed: string[] };
  /** Every file that a model wrote for it. */
  wrote?: Array<{ path: string; lines: number; model: string }>;
  /** Serious findings of the review that nobody has resolved. */
  open?: string[];
  /** Files of it that no review has seen, and why. */
  notReviewed?: { files: string[]; why: string };
  /** The words of the person who asked for it, without passwords and keys. */
  wish?: string;
  /** The run that moved it into the project. */
  run?: string;
}

/** A step that is being moved into the project. Stored before the first file is moved, gone when it is settled. */
export interface PendingStep {
  /** The run that built it. */
  run: string;
  /** Its working copy in the folder of that run, such as "s2.1". */
  name: string;
  /** What is stored about it when it is in the project. */
  record: import('./builder/steps/index.js').StepRecord;
  /** The project before the step, path → digest. */
  opened: Record<string, string>;
  /** The project with the step, as it had passed every check. */
  accepted: Record<string, string>;
  judged: Record<string, unknown>;
  wish: string;
  /** The entry of `unmet` that it was started for and that it fulfils beyond doubt. */
  quote?: string;
  /** The entry of `unmet` that it was started for and that stays: the wish was cut, or the person corrected it. */
  stays?: string;
  /** What the wish was too large for. */
  later: ProjectGrowth['suggestions'];
  /** What the checks said about the project with it. */
  checked?: NonNullable<ProjectSummary['verify']>;
  /** Its run asks a person about the release when everything is in order. */
  release?: boolean;
}

/** What a project that is built in steps consists of, and what is missing (builder/growth.js). */
export interface ProjectGrowth {
  /** Everything that was asked for, in order. */
  features: GrowthFeature[];
  /** Steps that were not kept, the newest last. Only the newest attempt can still be read. */
  tried: Array<{ at: number; wish: string; title: string; statements: string[]; why: string; lastFailedDir?: string; run?: string }>;
  /** What a wish that was too large was cut into, not built. */
  suggestions: Array<{ title: string; description: string; statements: string[] }>;
  /** Wishes of the request that are in no feature, in the words of the request. */
  unmet: Array<{ quote: string; why: string }>;
  /** What the reviewing model named as missing in words that do not stand in the request. It counts for nothing, but is told. */
  uncompared?: string[];
  /** Set when nobody could compare the request with the features; the reason. */
  notCompared?: string;
  /** Tests of features that are in the project: path → digest. */
  locks: Record<string, string>;
  /** Goes up with every change of what is in the project. A run that began with an older one must not go on. */
  version?: number;
  /** The run that made this version. */
  versionBy?: string;
  /** Set while a step is moved into the project; also after a run was interrupted there. */
  pending?: PendingStep;
}

export interface Spec {
  title: string;
  summary: string;
  /** Stack template id (see builder/stacks). */
  stack: string;
  users: string[];
  features: SpecFeature[];
  dataModel: Array<{ entity: string; fields: string[] }>;
  /** Pages, endpoints or commands the product exposes. */
  interfaces: string[];
  nonGoals: string[];
  assumptions: string[];
  risks: string[];
}

export interface PlanFile {
  /** Project-relative POSIX path. */
  path: string;
  purpose: string;
  kind: 'source' | 'test' | 'config' | 'doc' | 'asset';
  /** Names this file exports / provides (functions, routes, elements). */
  exports: string[];
  /** Paths of files in this plan that must be written first. */
  dependsOn: string[];
  /** Target size; files are kept small so they fit one completion. */
  approxLines: number;
  /** Feature ids this file helps deliver. */
  covers: string[];
}

export interface Plan {
  overview: string;
  files: PlanFile[];
  /** Third-party packages (kept to a minimum; empty for zero-dependency stacks). */
  dependencies: Array<{ name: string; version?: string; dev?: boolean; reason: string }>;
  testStrategy: string;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  skipped: boolean;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** Trimmed combined output (head + tail). */
  output: string;
  /** Why it was skipped or could not run. */
  reason?: string;
}

export interface Failure {
  /** Name of the check that produced it. */
  check: string;
  /** e.g. failing test name or `syntax error in src/x.js`. */
  title: string;
  /** Trimmed error text. */
  detail: string;
  /** Project-relative files implicated (from stack traces / messages); may be empty. */
  files: string[];
  /** The files themselves are at fault, also when they are tests (a test that is skipped or checks nothing). */
  ownFault?: boolean;
  /** For files that a check has examined line by line: everything it said about each of them. */
  lines?: Record<string, string[]>;
}

export interface VerifyResult {
  ok: boolean;
  checks: CheckResult[];
  testsPassed: number | null;
  testsFailed: number | null;
  failures: Failure[];
  /** Comparable quality score: higher is better; equals 1 when everything passes. */
  score: number;
  /** Observations that block nothing but that the person should see. */
  notes?: string[];
  /** Those of `notes` that a test of the foundation wrote: what it could not try. The person is told with the step. */
  told?: string[];
}

export interface ReviewIssue {
  severity: 'high' | 'medium' | 'low';
  file: string;
  title: string;
  detail: string;
  suggestion: string;
  /** The code it is about, copied from the file. */
  quote?: string;
  /** Whether that code was really found in the file; other findings are notes and block nothing. */
  confirmed?: boolean;
  /** Why this review only makes remarks, whatever they are about (a build from a kit). */
  remark?: string;
  /** Whether the reviewer has confirmed, with the old and the new code in view, that the defect is gone. */
  resolved?: boolean;
  /** How it ended (builder/findings.js). `upheld` and `open` keep a project from being verified. */
  end?: 'resolved' | 'dismissed' | 'upheld' | 'open';
  /** Why it ended that way, in one sentence. */
  why?: string;
  /** Independent verdicts asked for so far. */
  verdicts?: number;
  /** The code a dismissal was about: with other code the same finding is open again. */
  judgedCode?: string;
  /** Id of the lesson from earlier projects that the finding rests on. Only ids that the reviewer was given. */
  lesson?: string;
}

export interface ProjectSummary {
  /** One-paragraph description. */
  description?: string;
  mode?: 'blueprint' | 'scratch';
  features?: string[];
  files?: number;
  verify?: { ok: boolean; testsPassed: number | null; testsFailed: number | null; checks: Array<{ name: string; ok: boolean; skipped: boolean }> };
  /** How to start it, for people and for the process manager. */
  run?: { cmd: string; args: string[]; env?: Record<string, string>; portEnv?: string; defaultPort?: number; healthPath?: string } | null;
  /** Things the person still has to do (fill in a phone number, add a key…). */
  todo?: string[];
  /** Honest list of what is not done or not verified. */
  knownIssues?: string[];
  models?: string[];
  llmCalls?: number;
  reportFile?: string;
  /** Every check passed, but no second model could read the code, or not all of it; the reason. Shown as "checks passed, not reviewed". */
  notReviewed?: string;
  /** Next to `notReviewed` when there was a review: how many of the source files that were written it has not seen. */
  reviewGap?: { files: number; of: number };
  /**
   * Every other check passed, but the pages could not be opened, because the builder found no browser; the reason. The
   * status is then "unverified", shown as "checks passed, pages not tried in a browser".
   */
  pagesNotTried?: string;
  /** Only for a project that is built in steps: its features. */
  growth?: ProjectGrowth;
  /** Next to `growth`: the specification that every step works with. */
  spec?: Spec;
  /**
   * Every check passed, but features or wishes are missing; which. The status is then "unverified", shown as "Verified
   * in part (6 of 8 features)".
   */
  partial?: string;
  /** A person was asked whether to release the project and said no. Only a later yes takes this away, no check does. */
  releaseRefused?: { at: number; comment: string };
  /**
   * A step is in the project whose run was to ask a person about the release, and nobody has answered yet. The status is
   * "unverified" until somebody does: that run when it goes on, or a later step that is kept. No check takes it away.
   */
  releaseOpen?: { run: string };
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  kind: 'app' | 'capability' | 'workflow';
  dir: string;
  stack: string | null;
  blueprint: string | null;
  status: 'building' | 'verified' | 'unverified' | 'failed' | 'archived';
  request: string;
  summary: ProjectSummary;
  lastRunId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectStore {
  /** Creates the row and an empty project directory with a unique slug. */
  create(input: { name: string; kind: Project['kind']; request: string; stack?: string | null; blueprint?: string | null; runId?: string }): Project;
  get(id: string): Project | undefined;
  getBySlug(slug: string): Project | undefined;
  list(filter?: { status?: Project['status'][]; kind?: Project['kind'] }): Project[];
  update(id: string, patch: Partial<Pick<Project, 'name' | 'status' | 'stack' | 'blueprint' | 'summary' | 'lastRunId'>>): Project;
  /**
   * Marks archived; with `deleteFiles` also removes the directory, unless it lies outside AutoForge's project folders.
   * `message` says in one sentence what happened to the files and where they are.
   */
  archive(id: string, options?: { deleteFiles?: boolean }): { filesDeleted: boolean; dir: string; message: string };
}

/** Output of run kind `build`. */
export interface StepOutcome {
  /** Absent when it is not in the project. */
  id?: string;
  title: string;
  state: 'kept' | 'not kept';
  statements: Array<{ id: string; text: string; test: string | null; alreadyTrue?: boolean }>;
  why?: string;
  /** The person was shown what would be built and said no. */
  declined?: boolean;
  /** Where the attempt that failed can be read. */
  lastFailedDir?: string;
  /** What the tests of the foundation could not try, one sentence each (`VerifyResult.told`). It decides nothing. */
  notes?: string[];
  /** The wish of the request that it was started for and that is still on the list, and why. */
  wishStays?: { quote: string; why: string };
}

export interface BuildOutput {
  projectId: string;
  projectDir: string;
  status: Project['status'];
  mode: 'blueprint' | 'scratch';
  verify: VerifyResult | null;
  reportFile: string;
  /** `why`: the reason in one sentence when it was not installed. */
  capability?: { name: string; version: string; installed: boolean; why?: string };
  workflowId?: string;
  /** Every check passed, but nobody has reviewed the code, or not all of it; the reason. Shown as "checks passed, not reviewed". */
  notReviewed?: string;
  /** See `ProjectSummary.reviewGap`. */
  reviewGap?: { files: number; of: number };
  /** See `ProjectSummary.pagesNotTried`. */
  pagesNotTried?: string;
  /** Only for a project that is built in steps. */
  growth?: { kept: number; of: number };
  /** See `ProjectSummary.partial`. */
  partial?: string;
  /** See `ProjectSummary.releaseRefused`. */
  releaseRefused?: { at: number; comment: string };
  /** See `ProjectSummary.releaseOpen`. */
  releaseOpen?: { run: string };
  /** Another run has stored the state of the project since: this one has changed nothing, and `status` is what is stored. */
  outdated?: boolean;
  /** What became of the steps that a person asked for (`BuildInput.step`). */
  steps?: StepOutcome[];
  /** The wish that a person took off the list (`BuildInput.strike`). */
  struck?: { quote: string };
}

/** Starts / stops built projects on demand (src/builder/processes.js). */
export interface ProcessManager {
  /** @throws ConflictError when already running, ConfigError when the project has no run command */
  start(projectId: string): Promise<{ port: number; url: string; pid: number | undefined }>;
  stop(projectId: string): Promise<void>;
  status(projectId: string): { running: boolean; port?: number; url?: string; startedAt?: number; recentOutput?: string };
  list(): Array<{ projectId: string; port: number; url: string; startedAt: number }>;
  stopAll(): Promise<void>;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Declarative workflows (src/workflows)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

/**
 * Condition language (no code evaluation). Operands may be literals or `{{path}}` templates.
 *   { eq: [a, b] } { ne: [a, b] } { gt: [a, b] } { gte: [a, b] } { lt: [a, b] } { lte: [a, b] }
 *   { contains: [haystack, needle] } { exists: a } { truthy: a } { and: [c…] } { or: [c…] } { not: c }
 */
export type Condition =
  | { eq: [unknown, unknown] }
  | { ne: [unknown, unknown] }
  | { gt: [unknown, unknown] }
  | { gte: [unknown, unknown] }
  | { lt: [unknown, unknown] }
  | { lte: [unknown, unknown] }
  | { contains: [unknown, unknown] }
  | { exists: unknown }
  | { truthy: unknown }
  | { and: Condition[] }
  | { or: Condition[] }
  | { not: Condition };

export type WorkflowTrigger =
  | { type: 'manual' }
  | { type: 'schedule'; cron: string; input?: Record<string, unknown> }
  | { type: 'webhook'; path: string; secretRef?: string }
  | { type: 'event'; event: string; where?: Condition };

interface StepBase {
  /** Unique within the workflow; `[a-z][a-z0-9_]*`. Results are available as `steps.<id>.output`. */
  id: string;
  name?: string;
  /** Skip the step unless the condition holds. */
  if?: Condition;
  /** Continue the workflow when this step fails (its output becomes `{ error }`). */
  continueOnError?: boolean;
}

export type WorkflowStep =
  | (StepBase & { type: 'llm'; role?: Role; system?: string; prompt: string; json?: JsonSchema })
  | (StepBase & { type: 'agent'; goal: string; tools?: string[]; role?: Role; maxSteps?: number; workspace?: string })
  | (StepBase & { type: 'tool'; tool: string; input?: unknown; workspace?: string })
  | (StepBase & { type: 'shell'; cmd: string; args?: string[]; cwd?: string; timeoutMs?: number; failOnNonZero?: boolean })
  | (StepBase & { type: 'http'; method?: string; url: string; headers?: Record<string, string>; body?: unknown; timeoutMs?: number; failOnHttpError?: boolean })
  | (StepBase & { type: 'human'; kind: HumanTaskRequest['kind']; title: string; body?: string; schema?: JsonSchema; options?: Array<{ value: string; label: string }> })
  | (StepBase & { type: 'branch'; condition: Condition; then: WorkflowStep[]; else?: WorkflowStep[] })
  | (StepBase & { type: 'foreach'; items: unknown; as?: string; steps: WorkflowStep[]; maxItems?: number })
  | (StepBase & { type: 'build'; request: string; mode?: BuildInput['mode']; blueprint?: string; kind?: BuildInput['kind']; gates?: BuildGates })
  | (StepBase & {
      type: 'research'; question: string; depth?: 'quick' | 'standard' | 'deep'; size?: 'small' | 'medium' | 'large';
      collection?: string;
    })
  | (StepBase & { type: 'workflow'; workflow: string; input?: unknown })
  | (StepBase & { type: 'wait'; ms: number })
  | (StepBase & { type: 'set'; values: Record<string, unknown> });

export interface WorkflowDefinition {
  /** Slug, unique. */
  id: string;
  name: string;
  description?: string;
  triggers?: WorkflowTrigger[];
  /** Schema of the run input (`inputs.*` in templates). */
  inputs?: JsonSchema;
  steps: WorkflowStep[];
  /** Template for the run output; default is the map of all step outputs. */
  output?: unknown;
}

export interface WorkflowRecord {
  id: string;
  name: string;
  definition: WorkflowDefinition;
  enabled: boolean;
  origin: { builtIn?: boolean; runId?: string; capability?: string };
  createdAt: number;
  updatedAt: number;
}

export interface WorkflowStore {
  /** Validates and inserts or replaces. @throws ValidationError */
  save(definition: WorkflowDefinition, options?: { origin?: WorkflowRecord['origin']; enabled?: boolean }): WorkflowRecord;
  get(id: string): WorkflowRecord | undefined;
  list(): WorkflowRecord[];
  setEnabled(id: string, enabled: boolean): void;
  remove(id: string): void;
  validate(definition: unknown): ValidationResult;
  /** Create a run of kind `workflow` for this workflow. @throws NotFoundError | ConflictError (disabled) | ValidationError (inputs) */
  start(id: string, input?: unknown, options?: { trigger?: RunTrigger; ignoreWindow?: boolean; priority?: number }): Run;
}

export interface TriggerManager {
  /** Fire due schedule triggers (creating runs) and refresh next fire times. Returns runs created. */
  tick(): Run[];
  /** Handle an inbound webhook. @throws NotFoundError | AuthError */
  handleWebhook(workflowId: string, path: string, request: { headers: Record<string, string | string[] | undefined>; body: unknown; rawBody: string }): Run;
  /** Subscribe to bus events for `event` triggers. Returns an unsubscribe function. */
  attach(): () => void;
  /** Upcoming schedule fires, soonest first. */
  upcoming(limit?: number): Array<{ workflowId: string; name: string; at: number; cron: string }>;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Scheduler (src/scheduler)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export interface ProductionWindow {
  /** 0 = Sunday … 6 = Saturday. */
  days: number[];
  /** Local time `HH:MM`. A window whose end is not after its start wraps past midnight. */
  start: string;
  end: string;
}

export interface ProductionSettings {
  /** false = no restriction, work whenever there is work. */
  enabled: boolean;
  windows: ProductionWindow[];
  /** Runs executed in parallel. Default 1 (kind to 16 GB machines and free rate limits). */
  concurrency: number;
}

export interface BacklogItem {
  id: string;
  title: string;
  kind: string;
  input: unknown;
  status: 'pending' | 'started' | 'done' | 'failed' | 'skipped';
  priority: number;
  runId: string | null;
  note: string;
  createdAt: number;
  updatedAt: number;
  /** Only on items of a roadmap. */
  roadmap?: {
    name: string; key: string; attempts: number; maxAttempts: number;
    /** Epoch ms before which no further attempt begins. */
    notBefore: number | null;
  };
}

/** `roadmaps/<name>/roadmap.json`: small programs that are built one after the other. */
export interface Roadmap {
  name: string;
  title: string;
  description?: string;
  maxAttempts: number;
  retryAfterHours: number;
  /** Folder names of the kits, in the order in which they are built. */
  items: string[];
}

export interface RoadmapStatus {
  name: string;
  title: string;
  installed: number;
  total: number;
  items: Array<{
    key: string;
    title: string;
    state: 'not started' | 'waiting' | 'building' | 'installed' | 'given up' | 'skipped';
    attempts: number;
    maxAttempts: number;
    notBefore: number | null;
    runId: string | null;
    projectId: string | null;
    /** Why it is not installed, in one sentence; '' when there is nothing to say. */
    why: string;
  }>;
}

export interface BacklogStore {
  add(item: {
    title: string; kind?: string; input: unknown; priority?: number;
    roadmap?: { name: string; key: string; maxAttempts: number };
  }): BacklogItem;
  list(filter?: { status?: BacklogItem['status'][] }): BacklogItem[];
  get(id: string): BacklogItem | undefined;
  /** `attempts` and `notBefore` belong to items of a roadmap. */
  update(
    id: string,
    patch: Partial<Pick<BacklogItem, 'title' | 'status' | 'priority' | 'note' | 'runId' | 'input'>>
      & { attempts?: number; notBefore?: number | null },
  ): BacklogItem;
  remove(id: string): void;
  /** Highest-priority, oldest pending item whose time has come. */
  next(): BacklogItem | undefined;
  /** Start a waiting item: `create` makes its run in the same transaction. undefined when it is not waiting any more. */
  begin(id: string, create: (item: BacklogItem) => Run): Run | undefined;
  /**
   * Whether a capability with this name is in use. `from`: one that was built from this kit also needs at least this
   * version; one that came from elsewhere does not.
   */
  isInstalled(capability: string, from?: { kit: string; version: string }): boolean;
}

export interface SchedulerStatus {
  running: boolean;
  withinWindow: boolean;
  /** Epoch ms of the next window start / current window end, null when production windows are disabled. */
  nextWindowStart: number | null;
  windowEndsAt: number | null;
  activeRuns: number;
  queuedRuns: number;
  waitingHuman: number;
  waitingQuota: number;
  pendingBacklog: number;
  lastTickAt: number | null;
}

export interface Scheduler {
  /** Begin the periodic loop (idempotent). */
  start(): void;
  /** Stop the loop and wait for the engine to go idle. */
  stop(): Promise<void>;
  /** One iteration: recover orphans, fire triggers, feed the backlog, start runs. Exposed for tests. */
  tickOnce(): Promise<void>;
  status(): SchedulerStatus;
}

/* ────────────────────────────────────────────────────────────────────────────────────────────
 * Service container (src/app.js)
 * ──────────────────────────────────────────────────────────────────────────────────────────── */

export interface Services {
  paths: Paths;
  clock: Clock;
  logger: Logger;
  db: Db;
  bus: EventBus;
  settings: SettingsStore;
  secrets: SecretStore;
  llm: LlmRouter;
  tools: ToolRegistry;
  engine: Engine;
  research: ResearchBase;
  web: WebClient;
  capabilities: CapabilityRegistry;
  blueprints: BlueprintLibrary;
  /** Lessons from earlier projects. May be absent in tests: treat that as "no lessons". */
  lessons?: import('./lessons/store.js').LessonStore;
  projects: ProjectStore;
  processes: ProcessManager;
  workflows: WorkflowStore;
  triggers: TriggerManager;
  backlog: BacklogStore;
  scheduler: Scheduler;
}
