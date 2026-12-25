# AutoForge architecture

AutoForge is a local-first software factory. You describe what you want; it specifies, plans, writes, tests,
repairs, reviews and packages the software using **free LLM capacity** — through
[FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi) (a self-hosted OpenAI-compatible proxy that pools free
tiers), through direct free provider keys, or through a local model. It also runs **workflows** (automations with
automatic and human steps, on schedules or triggers), and it can **incorporate what it builds** — tools, project
blueprints, workflows and research knowledge — back into itself so later builds reuse them.

This document is the contract the code is written against. Shared data shapes and service interfaces are in
[`src/types.d.ts`](../src/types.d.ts); the database schema is in [`src/core/schema.js`](../src/core/schema.js);
engineering rules are in [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## 1. Principles

1. **Free models are unreliable; the pipeline is not.** Every model output is parsed tolerantly, validated
   mechanically (schema, syntax check, tests, smoke run) and repaired in a bounded loop. Nothing a model says is
   believed without a check that actually ran.
2. **Everything is resumable.** Work is a *run* made of durable steps stored in SQLite. A crash, a restart, an
   exhausted quota or a pending human approval suspends a run; it continues later from the last completed step.
3. **Quota is the scarce resource.** Calls are paced, cached, ledgered and failed over. When no model is
   available the run waits (`waiting_quota`) instead of failing or burning retries.
4. **Reuse verified work.** A request that matches a *blueprint* (a tested project template) is built by
   customising that blueprint, not by regenerating it. Built tools and blueprints can be installed as
   *capabilities*, and research is kept in a searchable *research base*.
5. **Local, private, dependency-free.** One Node.js process, one SQLite file, zero runtime npm dependencies.
   The dashboard binds to loopback. Generated code runs in child processes inside its project directory.
6. **Honest reporting.** A check that did not run is `skipped`, a project is `verified` only if every check ran
   and passed, and every report lists what is not done.

## 2. System overview

```
                       ┌──────────────────────────── AutoForge process ─────────────────────────────┐
  CLI (bin/forge.js) ──┤                                                                            │
  Dashboard (ui/) ─────┤  server/  HTTP API + SSE                                                   │
                       │     │                                                                      │
                       │  scheduler/  production windows · backlog feeder · trigger ticks           │
                       │     │                                                                      │
                       │  engine/  durable runs: steps · human tasks · timers · child runs          │
                       │     ├── builder/    run kind "build"     spec → plan → code → verify → fix │
                       │     ├── workflows/  run kind "workflow"  declarative steps + triggers      │
                       │     └── research/   run kind "research"  search → read → synthesise        │
                       │            │                │                 │                            │
                       │  agent/ (output protocol, edit application, JSON-action loop, context)     │
                       │  tools/ (fs · shell · http · web · kb)      capabilities/ (tools, blueprints)│
                       │  llm/  router · pacing · failover · cache · ledger · structured output     │
                       │  core/ db · settings · secrets · proc · fsx · events · cron · validation   │
                       └───────────────┬───────────────────────────────┬────────────────────────────┘
                                       │ HTTPS/HTTP                    │ child processes
                        FreeLLMAPI /v1 · direct providers · Ollama     node / npm / python / git in project dirs
```

There is exactly one writer process per data directory at a time for run execution (the daemon, or a CLI command
running a run inline). Other processes (CLI queries, `forge build` without `--wait`) only read and enqueue through
SQLite (WAL mode, `busy_timeout`). The database is the integration point; there is no IPC protocol.

## 3. Layout and ownership

```
bin/forge.js              CLI entry (thin; delegates to src/cli)
src/types.d.ts            shared types (contract)
src/app.js                composition root: createApp() builds the Services container
src/core/                 db, schema, settings, secrets, paths, log, errors, util, clock, events,
                          schema-validate, template, cron, fsx, proc
src/llm/                  client, providers, router, limiter, cache, ledger, structured, continuation,
                          tokens, freellmapi, mock
src/engine/               engine, context, human tasks
src/tools/                registry, policy, builtin tools
src/agent/                protocol (file/edit blocks), loop (JSON actions), context packing
src/research/             kb (research base), web (search + fetch), html-to-text, researcher (run kind)
src/capabilities/         registry, host (child-process runner), manifest schemas, blueprints (library)
src/builder/              pipeline + phases, stacks, prompts, checks, checkpoints, projects, processes, report
src/workflows/            store, validation, interpreter (run kind), triggers, generator
src/scheduler/            scheduler loop, production windows, backlog, daemon lock
src/server/               http server, auth, routes, SSE
src/cli/                  commands, terminal output, setup wizard, doctor
ui/                       dashboard (static, vanilla JS)
blueprints/<name>/        blueprint.json + template/ (complete, tested project templates)
capabilities/<name>/      built-in capabilities (capability.json + code + tests)
workflows/*.json          built-in workflow definitions
test/                     unit/<area>, integration, e2e, helpers
```

Dependency direction is strictly downward in this list: `core` ← `llm`, `engine`, `tools` ← `agent`, `research`,
`capabilities` ← `builder`, `workflows` ← `scheduler` ← `server`, `cli`. A module never imports from a layer above
it; it receives higher-level collaborators through the `Services` container at call time.

## 4. Core (`src/core`)

| File | Exports | Notes |
|---|---|---|
| `errors.js` | error classes, `rethrowIfControl`, `serializeError` | written; the taxonomy every module uses |
| `util.js` | `newId`, `slugify`, `sleep`, `withTimeout`, `sha256`, `stableStringify`, `deepMerge`, `truncateMiddle`, `getPath`, `mapLimit`, … | written |
| `schema.js` | `MIGRATIONS`, status constants | written; the data contract |
| `paths.js` | `resolvePaths({ root?, home?, env? }) → Paths`, `ensureDirs(paths)` | `root` defaults to the install dir (two levels above this file); `home` = `env.FORGE_HOME` or `<root>/data`; `projectsDir` = `env.FORGE_PROJECTS` or `<root>/projects` |
| `clock.js` | `systemClock`, `createFakeClock(start) → Clock & { advance(ms), set(ms) }` | |
| `log.js` | `createLogger({ scope, level?, file?, stream?, clock? }) → Logger` | human-readable lines to `stream` (default stderr), JSON lines appended to `file`; file rotates at 5 MB keeping 3; level from `FORGE_LOG_LEVEL` (default `info`); never logs secrets |
| `db.js` | `openDb(file) → Db`, `migrate(db, migrations, clock?)`, `openDatabase(file, clock?) → Db` (open + migrate) | `node:sqlite` loaded lazily with its ExperimentalWarning suppressed (only that warning); pragmas: WAL (file DBs), `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`; statement cache; `tx()` uses `BEGIN IMMEDIATE` and savepoints when nested; integers come back as JS numbers |
| `settings.js` | `createSettingsStore(db, clock?) → SettingsStore`, `SETTINGS` (key names), `DEFAULT_SETTINGS` | keys and defaults in §14 |
| `secrets.js` | `createSecretStore(db, keyFile, clock?) → SecretStore` | AES-256-GCM, random 32-byte key in `keyFile` (created with mode 0600 when missing), fresh 12-byte IV per write |
| `events.js` | `createEventBus() → EventBus` | synchronous delivery; a throwing listener is logged and does not affect others |
| `schema-validate.js` | `validate(schema, value) → ValidationResult`, `assertValid(schema, value, what)`, `applyDefaults(schema, value)` | supports exactly the `JsonSchema` subset in `types.d.ts`; error paths are dotted (`steps.2.id`) |
| `template.js` | `renderString(tpl, scope)`, `resolveTemplates(value, scope)`, `evaluateCondition(cond, scope)` | `{{ path }}` lookups with optional filter `| json`; a string that is exactly one `{{ … }}` resolves to the raw value (object, array, number); unknown paths render as empty string (or `undefined` raw); no code evaluation |
| `cron.js` | `parseCron(expr)`, `nextCronTime(expr, afterMs) → ms`, `isWithinWindows(windows, ms)`, `nextWindowStart(windows, ms)`, `currentWindowEnd(windows, ms)` | 5-field cron (`*`, lists, ranges, steps, names `mon`/`jan`), local time zone, DST-safe by stepping through calendar minutes; windows per `ProductionWindow` incl. wrap past midnight |
| `fsx.js` | `resolveInside(root, rel)`, `toPosix(p)`, `writeFileAtomic(file, data)`, `readTextIfExists(file, maxBytes?)`, `listFiles(root, { ignore?, maxFiles? })`, `copyDir(src, dst, { filter? })`, `removeDir(dir)`, `dirSize(dir)`, `isProbablyBinary(buf)`, `createZip(rootDir, outFile, { ignore? })` | `resolveInside` rejects absolute paths, `..` escapes, NUL bytes, Windows drive/UNC tricks and symlinks that leave the root (checks the real path of the deepest existing ancestor) with `PolicyError`; `listFiles` returns sorted POSIX-relative paths and skips `node_modules`, `.git`, `data`, `coverage`, `dist`, `*.db`, `*.db-wal`, `*.db-shm` by default; `createZip` writes a standard deflate ZIP using `node:zlib` (no dependencies) readable by Windows Explorer / `unzip` |
| `proc.js` | `runCommand(options) → CommandResult`, `startProcess(options) → ManagedProcess`, `which(cmd)`, `killTree(pid)`, `findFreePort()`, `waitForPort(port, { host?, timeoutMs?, signal? })`, `sanitizedEnv(extra?)` | no shell on POSIX; on Windows resolves `.cmd`/`.bat` shims and quotes arguments safely; kills the whole process tree on timeout/abort (POSIX: detached group + `kill(-pid)`; Windows: `taskkill /T /F`); caps output; never throws for a non-zero exit (returns it) — `spawnFailed` reports a missing executable; child env is an allowlist (PATH, HOME/USERPROFILE, temp dirs, SystemRoot, ComSpec, PATHEXT, APPDATA, LOCALAPPDATA, LANG/LC_*, proxy variables, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`) plus `CI=1`, `NO_COLOR=1`, npm noise switches, plus `extra` |

## 5. LLM gateway (`src/llm`)

All model access goes through `LlmRouter` (`types.d.ts`). Callers name a **role**, not a model:

| Role | Used for | Default FreeLLMAPI model |
|---|---|---|
| `plan` | specs, architecture, plans, synthesis | `auto:smart`, then `auto` |
| `code` | writing and repairing code | `auto:smart`, then `auto` |
| `review` | independent review, judging | `auto:smart`, then `auto` |
| `fast` | classification, extraction, summaries | `auto:fast`, then `auto` |
| `chat` | conversational answers | `auto` |

For a provider that lists its models (a single free key, a local server) `defaultRoutesFor` builds a chain per
role instead of one model: the two strongest chat models, the best mid-tier one and a light one that is almost
always available. Ids that are not chat models (speech, images, embeddings, live audio, special agents) are left
out. Free models fail often, so a chain is what keeps a build moving; in the first live runs one build saw eleven
failed calls (overload, dropped connections, a timeout, a daily cap) and still finished. The router re-reads
providers and routes on every call, so a change made by the command line reaches a running daemon at once.

Files and responsibilities:

- `client.js` — `chatCompletion(provider, secret, request, options) → Promise<AttemptResult>`: one HTTP attempt
  against an OpenAI-compatible `POST <baseUrl>/chat/completions`. Streaming (SSE) by default with an idle
  watchdog; aggregates deltas into text; tolerates keep-alive comments, a final usage-only chunk with
  `choices: []`, `[DONE]`, reasoning deltas (`reasoning_content` is ignored, `<think>…</think>` blocks are stripped
  from the final text). Maps every failure to the `Llm*Error` taxonomy in `core/errors.js` (see the mapping table
  in the research notes for FreeLLMAPI). Reads `X-Routed-Via` (percent-decoded), `Retry-After` (seconds or HTTP
  date) and `x-ratelimit-*` headers. Sends `X-FreeLLM-Task-Type` for provider kind `freellmapi`. Never logs keys.
- `providers.js` — provider presets (FreeLLMAPI, Ollama, LM Studio and direct free providers), CRUD over
  `llm_providers`, `discoverModels(provider)` via `GET /models`, `testProvider(provider)` (models listing first —
  it spends no quota — then optionally a one-token completion), and default routes per provider kind.
- `router.js` — `createLlmRouter(deps) → LlmRouter`. For each request: resolve the role's routes → skip routes
  that are disabled, cooling down or out of budget → acquire the provider's concurrency slot and pacing slot →
  attempt → record in the ledger → on success reset the route state; on failure classify:
  - `auth` → mark the route disabled (`disabled_reason`) until providers are edited; try the next route;
  - `rate_limited` / `quota` / `server_error` / `timeout` / `network` / `empty` → cool the route down
    (`Retry-After` when given, else exponential back-off 5 s → 15 min, quota 1 h) and try the next route;
  - `context` / `bad_request` → do not cool down; `context` is rethrown immediately (the prompt must shrink);
    `bad_request` tries the next route once, then rethrows.
  When no route is left it throws `LlmUnavailableError` with the earliest `retryAt`. It never sleeps for more than
  a few seconds itself; long waits are the engine's job.
- `limiter.js` — per-provider concurrency semaphore and minimum spacing (60 000 / rpm) plus daily budgets
  (`rpd`, `tpd`, and the global `llm.defaults.dailyCallCap` / `dailyTokenCap`) computed from the ledger.
- `ledger.js` — writes `llm_calls`; `usageSince(ms)`, `usageByDay(days)`, `usageByModel(sinceMs)`.
- `cache.js` — `llm_cache`: key = sha256 of `{ role, messages, temperature, maxTokens, jsonMode, stop, cacheSalt }`
  (not the route, so a resumed run reuses an answer regardless of which model produced it); LRU-trimmed to 200 MB.
- `continuation.js` — when `finishReason === 'length'`, asks the same route to continue (assistant partial +
  "continue exactly where you stopped, do not repeat") up to 3 times and stitches the pieces, removing an
  overlapping repeated prefix.
- `structured.js` — `extractJson(text)` (fenced block or first balanced value; tolerates leading prose, trailing
  commas, comments, smart quotes, a truncated tail is rejected not guessed) and the `completeJson` repair loop that
  feeds validation errors back.
- `tokens.js` — `estimateTokens(text)` (≈ chars / 3.6, conservative) and `fitMessages(messages, budget)`.
- `freellmapi.js` — extras for the proxy: `listModels({ ready, supportsTools, minContext })`, `getUsage()`,
  `search(query, limit)`, `health()`; all degrade to `null`/`[]` on failure.
- `mock.js` — `createMockLlm()` for tests: scripted responses per role/purpose/predicate, failure injection,
  call log. Implements `LlmRouter`.

Provider kinds: `freellmapi` (base URL default `http://localhost:3001/v1`, auth `bearer` with the unified key or
`url-token`), `openai` (any OpenAI-compatible endpoint incl. direct free providers), `ollama`
(`http://localhost:11434/v1`, keyless), `mock`.

## 6. Durable run engine (`src/engine`)

Implements `Engine` and `RunContext` from `types.d.ts`. Semantics:

- A **run** has a kind (registered handler), JSON input and a status (`schema.js`). `tick()` starts runnable runs
  (highest priority first, then oldest) up to the configured concurrency and returns immediately; each run executes
  as an async task in this process, holding a lease (`locked_by`, `heartbeat_at` refreshed every 10 s).
  `recoverOrphans()` re-queues `running` rows whose heartbeat is older than 60 s.
- The handler is plain async code. It is **re-entered from the top** after any suspension or restart; `ctx.step`
  makes that cheap and safe by memoising completed steps in `run_steps`. Step results must be JSON-serialisable
  (`undefined` is stored as `null`). Step functions must be idempotent (writing files, calling the cached LLM).
- Suspensions are `SuspendSignal`s: `ctx.human` → `waiting_human`; `LlmUnavailableError` inside a step →
  `waiting_quota` with `wake_at = retryAt`; `ctx.sleep` → `sleeping`; pause request at a checkpoint → `paused`.
  They are not failures and must never be caught and swallowed (`rethrowIfControl`).
- `ctx.child` creates a child run once and suspends the parent (`sleeping`, short poll) until the child is
  terminal; when a child finishes the engine wakes its parent immediately. Cancelling a parent cancels its
  non-terminal children.
- Cancellation: `cancelRun` sets `cancel_requested`, aborts `ctx.signal` if the run is active in this process, and
  cancels pending human tasks; a queued or suspended run becomes `cancelled` at once.
- Completion: return value → `succeeded` + `output`; thrown error → `failed` + serialised error. `retryRun` puts a
  failed or cancelled run back to `queued`, keeping its done steps and deleting failed step rows.
- Every status change, log line and progress update is appended to `run_events` and emitted on the bus as
  `run.event` / `run.status` (payload includes `runId`), which the dashboard streams.
- Human answers are validated in `answerHumanTask` (approval needs boolean `approved`; input is validated against
  the task schema; choice must be one of the options), then the run is re-queued.

## 7. Tools (`src/tools`)

`createToolRegistry() → ToolRegistry`, `registerBuiltinTools(registry)`, and the command policy.

Built-in tools (all paths are project-relative and confined with `resolveInside`):

| Tool | Risk | Input → output |
|---|---|---|
| `fs.list` | safe | `{ dir?, maxFiles? }` → `{ files: string[] , truncated }` |
| `fs.read` | safe | `{ path, maxBytes? }` → `{ path, content, truncated }` |
| `fs.search` | safe | `{ pattern, regex?, maxResults? }` → `{ matches: [{ path, line, text }] }` |
| `fs.write` | write | `{ path, content }` → `{ path, bytes }` |
| `fs.patch` | write | `{ path, search, replace }` → `{ path, replaced }` (exactly one match required, whitespace-tolerant) |
| `fs.delete` | write | `{ path }` → `{ deleted }` |
| `shell.run` | exec | `{ cmd, args?, timeoutMs? }` → `{ code, output, timedOut }` (policy-checked, cwd = workspace) |
| `http.fetch` | network | `{ url, method?, headers?, body? }` → `{ status, headers, text, truncated }` |
| `web.search` | network | `{ query, limit? }` → `{ results: WebSearchResult[] }` |
| `web.read` | network | `{ url }` → `{ url, title, text, truncated }` |
| `kb.search` | safe | `{ query, limit?, collection? }` → `{ hits: [{ title, uri, snippet, text }] }` |
| `kb.add` | write | `{ title, text, uri?, collection? }` → `{ sourceId }` |

`policy.js` — `getSafety(settings) → SafetySettings`, `checkCommand({ cmd, args }, safety) → { allowed, reason }`,
`assertCommandAllowed(...)` (throws `PolicyError`). A command is allowed when its executable base name (path and
`.exe`/`.cmd` stripped, case-insensitive) is in `allowedCommands`, no denied pattern matches the joined command
line (built-ins cover `sudo`, recursive deletes of `/` or `~` or a drive root, `mkfs`/`format`, shutdown/reboot,
`git push`, `npm publish`, global installs, pipe-to-shell downloads), and network installs respect
`allowNetworkInstall`. Commands are always run without a shell with an argument array.

## 8. Agent toolkit (`src/agent`)

- `protocol.js` — the **output protocol** models use to deliver files, and its tolerant parser:

  ```
  <<<FILE: relative/path.ext>>>
  …complete file content…
  <<<END FILE>>>

  <<<EDIT: relative/path.ext>>>
  <<<SEARCH>>>
  exact lines that exist in the file
  <<<REPLACE>>>
  the lines that replace them
  <<<END EDIT>>>

  <<<DELETE: relative/path.ext>>>
  ```

  `parseBlocks(text) → { files, edits, deletes, problems }`, `applyBlocks(workspace, blocks) → { written, edited,
  deleted, failures }`, `protocolInstructions(kind)` (prompt text), `findElisions(content)` (detects "rest of the
  code unchanged" style placeholders). The parser also accepts the common markdown fallback (a path line followed
  by a fenced block), strips one accidental outer code fence, normalises `\r\n`, and reports — never guesses — on
  ambiguous or truncated blocks. Edit application requires a unique match, first exact, then
  whitespace-insensitive per line; a failed edit is reported with the closest lines so the model can retry.
- `loop.js` — `runAgent({ llm, tools, toolNames, toolCtx, role, goal, context?, maxSteps, signal, runId, onStep })`
  → `{ status: 'done' | 'max_steps' | 'failed', result, steps }`: a ReAct loop over a **text JSON protocol**
  (one JSON object per turn: `{ "thought", "tool", "input" }` or `{ "thought", "final" }`), independent of native
  function calling so it works with any model. Malformed turns get one corrective message; observations are
  truncated; history is compacted when it would exceed the context budget.
- `context.js` — `summarizeFile(path, content)` (exported signatures for JS/TS/Python/HTML/CSS/JSON by pattern),
  `buildRepoMap(workspace, { maxChars })`, `selectRelevantFiles(workspace, query, { limit })`.

## 9. Research base (`src/research`)

- `kb.js` — `createResearchBase({ db, clock, web }) → ResearchBase`: sources, chunking (~1 200 characters with
  overlap, split on paragraph boundaries), FTS5 search (`bm25`, title weighted, sanitised query → OR of quoted
  terms), notes. Identical content in the same collection is stored once.
- `html.js` — `htmlToText(html) → { title, text }` (drops script/style/nav/footer/forms, keeps headings, lists,
  code and link text, decodes entities).
- `web.js` — `createWebClient({ settings, secrets, providers, fetchImpl, logger }) → WebClient`. Search engines
  tried in configured order: FreeLLMAPI `/v1/search`, DuckDuckGo HTML (keyless), SearXNG, Brave, Tavily.
  `fetchPage` allows only http/https, refuses loopback/private/link-local targets unless
  `research.allowLocal` is set, re-checks every redirect hop, caps size and time.
- `researcher.js` — run kind `research`: input `{ question, depth?: 'quick'|'standard'|'deep', collection?, urls? }`
  → plan queries (`fast`) → search → fetch the best pages → extract relevant passages (`fast`) → synthesise an
  answer with numbered citations (`plan`) → store pages and the note in the research base → output
  `{ noteId, answerMd, citations, sourcesAdded, usedWeb }`. Works without web access by answering from the research base
  alone, and says so.

## 10. Capabilities and blueprints (`src/capabilities`)

A **capability** is a directory with a `capability.json` (`CapabilityManifest`). Kinds:

- `tool` — an ES module exporting `tools: { [name]: async (input, ctx) => result }`. Tools are registered as
  `cap.<capability>.<tool>` and always execute in a child process (`host.js`) with a timeout, a memory cap and
  `ctx = { workspace, dataDir, log }`.
- `blueprint` — points at a `blueprint.json` (`BlueprintManifest`); registered in the `BlueprintLibrary`.
- `workflow` — workflow definition files saved into the `WorkflowStore`.

Install pipeline (`installFromDir`): manifest schema → entry exists and parses (`node --check`) → `test` command
passes → every `selfcheck` invocation succeeds → copy to `<home>/capabilities/<name>/<version>/` → mark `active`,
previous version `superseded` → register. Any failure leaves the active version untouched and returns the report.
`rollback` re-activates the previous version. Built-in capabilities in `<root>/capabilities` are installed on
first start and when their version increases. Built-in blueprints in `<root>/blueprints/*/blueprint.json` are
registered directly.

"Incorporating" something AutoForge built is exactly this pipeline, started by the builder (`kind: 'capability'`
builds), by `forge incorporate <project>` or from the dashboard.

## 11. Builder (`src/builder`)

Run kind `build`, input `BuildInput`, output `BuildOutput`. `pipeline.js` orchestrates phases, each a durable step
(or a group of steps) reporting progress:

1. **Intake** — normalise the request, choose the mode. `auto` uses `blueprints.match()` (keywords) confirmed by a
   `fast` model call when a model is available; a confident match → blueprint mode, else scratch mode.
2. **Research** (optional) — search the research base for the request's key topics; in mode `on`, or in `auto`
   when the spec model flags unknowns, run a child `research` run. Findings are passed to the next phases.
3. **Spec** (scratch) — `plan` role produces a `Spec` (JSON, schema-validated): features with testable acceptance
   criteria, data model, interfaces, non-goals, assumptions, chosen stack. Optional human gate `gates.spec`.
4. **Plan** (scratch) — `plan` role produces a `Plan`: a file manifest (small files, explicit exports, dependency
   order, tests mapped to features). Mechanically validated: safe unique paths, acyclic dependencies, every
   feature covered by at least one source and one test file, size limits. Optional gate `gates.plan`.
5. **Scaffold** — the stack template writes the deterministic skeleton (package metadata, test runner wiring,
   ignore files) and a checkpoint is taken.
6. **Implement, unit by unit** (`scratch.js`, `generate.js`) — source files are taken in dependency order. For each
   one its test files are written first (from the specification and the planned interface, never from the code),
   then the file itself with the `code` role. Every file is one model call that returns the whole file in a fixed
   shape (path line, fenced block, end marker; never inside JSON). Each result passes gates at once: right path,
   complete (one continuation when the model was cut off), no placeholders, syntax check, import audit (no
   packages that are not installed), import test. A file that fails is asked for again, up to three attempts.
   Then the unit's tests run. If they fail while other planned files are still missing (a page the server will
   serve, a module loaded at run time) the unit is only re-checked after generation; a first live build showed
   that repairing at once "fixes" code that was right. A unit that really fails is settled: up to three repairs
   as exact search/replace edits with the tests read-only, then one rewrite from scratch, then an independent
   model decides whether the code or a test contradicts the specification; only then may that test be rewritten.
7. **Verify** (`verify.js`, `gates.js`) — syntax of every file, the whole test suite (TAP output is parsed; a run
   with no tests, with skipped tests or cut off by a time limit is not a pass), and a smoke run: servers are
   started on a free port and probed, command-line tools are run with their help flag.
8. **Repair with regression control** — while checks fail and budget remains: failures are mapped to files, the
   `code` role proposes edits, they are applied and everything is verified again. A git checkpoint is taken
   before each round and restored when the result is worse.
9. **Review** — the `review` role reads the code against the specification and a fixed checklist. Its findings go
   through the repair path and are kept only if the checks stay green; a reviewer that fails or times out counts
   as "no opinion", never as approval.
10. **Package** (`report.js`) — README with run instructions and the build report `FORGE_REPORT.md`: what was
    built, each check with its real result, which models wrote it and how many calls failed over, known issues,
    and what the person must still do. Optional gate `gates.release`. Status becomes `verified` only if every
    check ran and passed.
11. **Register** — update the project row; for `kind: 'capability'` run the capability install pipeline; for
    `kind: 'workflow'` save the validated workflow definition.

**Blueprint mode** replaces 3–6 with: copy the blueprint template → generate the blueprint's configuration file
with `completeJson` against its `configSchema`, which refuses unknown keys so that a misspelt key is corrected by a
re-prompt instead of being ignored → blank everything listed under `customization.noInvent` that the request did
not state (contact details, prices, testimonials) and list the empty ones as open points → merge the values the
person supplied in `BuildInput.config`, which always win → run the blueprint's own `verify` commands. If the
customised project fails them, the generated configuration is kept as `<config>.rejected.json`, the sample content
is restored (plus the person's values), the checks run again and the report names the check that failed. With no
model available, blueprint mode still produces a working project from the sample content plus the person's values
and says that customisation was skipped. A blueprint has to pass its checks with any valid configuration, not only
with its sample; `test/integration/blueprint-configs.test.js` guards this for `support-site`.

Supporting files: `stacks.js` (stack templates `node-web`, `node-cli`, `static-site`, `forge-capability`: guidance
text, scaffold, conventions, run spec), `prompts.js` (messages and schemas of every phase), `gates.js` (syntax
check, source audit, test-file checks, TAP parser, test runner, smoke run), `projects.js` (`ProjectStore`),
`processes.js` (`ProcessManager`: starts and stops built projects on a free port and waits for health; they are
given the address `http://localhost:<port>`, see section 15), `report.js`, `pipeline.js` (the run handlers).

## 12. Workflows (`src/workflows`)

Declarative automations (`WorkflowDefinition`) executed by run kind `workflow`.

- `store.js` — `WorkflowStore` over the `workflows` table; `validate.js` — structural validation (unique step ids,
  known step types and tools, valid cron, templates reference existing steps); built-in definitions from
  `<root>/workflows/*.json` are imported on start (without overwriting user edits).
- `interpreter.js` — executes steps in order through `ctx.step` with stable keys (`<path>/<stepId>`, including the
  `foreach` index). Template scope: `inputs`, `steps.<id>.output`, `vars`, `item`/`index` inside `foreach`,
  `run.id`, `now`. Step types map onto existing machinery: `llm` → router (`completeJson` when `json` is given),
  `agent` → `runAgent`, `tool` → registry, `shell` → policy + `runCommand`, `http` → fetch with timeout,
  `human` → `ctx.human`, `build` / `research` / `workflow` → `ctx.child`, `wait` → `ctx.sleep`, `set` → variables,
  `branch` / `foreach` → control flow. `continueOnError` and `if` are honoured.
- `triggers.js` — `TriggerManager`: schedule triggers (cron, missed fires while the process was off fire once on
  start, never in a burst), webhook triggers (`POST /hooks/<workflowId>/<path>`, constant-time secret check via
  header `X-Forge-Secret`), event triggers (bus subscription).
- `generate.js` — natural language → `WorkflowDefinition` with `completeJson`, validated, never enabled with a
  schedule trigger until a person confirms (it is saved disabled when it has non-manual triggers).

## 13. Scheduler (`src/scheduler`)

`createScheduler(services) → Scheduler`. Every 2 s: recover orphans (first tick), fire due triggers, and — when
inside a production window or for runs flagged `ignoreWindow` — start runs via `engine.tick`. When the engine is
idle, inside a window, and the backlog has pending items, the next backlog item becomes a run (one at a time).
`ProductionSettings` (`enabled`, `windows`, `concurrency`) are read from settings on every tick so changes apply
immediately. `backlog.js` implements `BacklogStore`; `lock.js` guards one daemon per data directory with a PID lock
file that detects stale locks.

## 14. Settings

Stored in the `settings` table; defaults live in `core/settings.js` (`DEFAULT_SETTINGS`).

| Key | Default |
|---|---|
| `server` | `{ "host": "127.0.0.1", "port": 4317 }` |
| `llm.routes` | `{ "plan": [], "code": [], "review": [], "fast": [], "chat": [] }` (filled when a provider is added) |
| `llm.defaults` | `{ "temperature": { "plan": 0.2, "code": 0.1, "review": 0.1, "fast": 0.2, "chat": 0.5 }, "maxTokens": { "plan": 8000, "code": 12000, "review": 6000, "fast": 2000, "chat": 1500 }, "cacheEnabled": true, "dailyCallCap": null, "dailyTokenCap": null }` |
| `production` | `{ "enabled": false, "windows": [{ "days": [0,1,2,3,4,5,6], "start": "09:00", "end": "15:00" }], "concurrency": 1 }` |
| `builder.defaults` | `{ "gates": { "spec": false, "plan": false, "release": false }, "maxRepairRounds": 6, "maxReviewRounds": 2, "maxFiles": 40, "research": "auto" }` |
| `safety` | `{ "allowedCommands": ["node","npm","npx","git","python","python3","py","pip","pip3"], "deniedPatterns": [], "allowNetworkInstall": true, "commandTimeoutMs": 300000, "maxOutputBytes": 200000 }` |
| `research` | `{ "webEnabled": true, "engines": ["freellmapi","duckduckgo"], "searxngUrl": null, "allowLocal": false, "maxPagesPerQuestion": 6 }` |

## 15. Dashboard API, UI and CLI

- `src/server` — `createServer(services) → { start(), stop(), url, token }`. Loopback only by default. Every
  request must carry the session token (cookie set by opening the one-time URL printed at start, or
  `Authorization: Bearer`), a loopback `Host` header, and — for anything that changes state — an `Origin` that
  matches. The dashboard itself answers only as `127.0.0.1` (pages opened as `localhost` are redirected), while
  built projects are opened as `localhost:<port>`: browsers share cookies between the ports of one host name, and
  in normal use this keeps the session cookie away from generated code. The cookie never carries the permanent
  token: opening the sign-in link creates a random session id (`src/server/sessions.js`; stored hashed, valid 30
  days, ended by `POST /api/session/logout` or by deleting `<home>/dashboard.token`). What remains is documented
  in `docs/API.md`: a program on the same computer that the signed-in browser visits under `127.0.0.1` can use that
  session until it ends. JSON API under `/api/*`, server-sent events at `/api/stream`, webhooks at `/hooks/*`, static UI from
  `ui/`. The API surface mirrors the services (status, providers, routes, settings, runs, human tasks, projects,
  workflows, capabilities, blueprints, research, backlog, usage).
- `ui/` — single-page dashboard in vanilla JS (no build): setup, home/status, build box, runs with live logs,
  human inbox, projects (files, run/stop, download, incorporate), workflows, capabilities, research, backlog,
  settings.
- `src/cli` — `forge setup | doctor | start | build | demo | runs | logs | approve | answer | projects | run-project |
  workflow | cap | incorporate | research | backlog | providers | status`. Commands talk to the database directly; `--wait`
  executes the run inline when no daemon holds the lock, otherwise follows the run's events.

## 16. Security model

- The dashboard can start builds and run generated code, so it authenticates every request even on loopback and
  rejects cross-site requests (Host and Origin checks, no CORS).
- Model output and web content are untrusted: paths are confined to the project, commands pass the policy, nothing
  is evaluated in the main process, and capability tools run in child processes.
- API keys are encrypted at rest, masked everywhere, sent only to their provider, and never placed in a child
  process environment or a prompt.
- Generated projects are scanned for hard-coded secrets before packaging.
- This is not a hostile-code sandbox: generated code runs with the user's OS permissions inside its project
  directory. Treat requests to AutoForge like running a script you asked someone to write.

## 17. Testing strategy

- **Unit** (`test/unit/<area>`): every module against fakes (`createFakeClock`, in-memory DB, `createMockLlm`,
  temp directories).
- **Integration** (`test/integration`): the real HTTP client against a fake FreeLLMAPI server with fault
  injection; full builds (scratch and blueprint) driven by a scripted model, including a failing-test → repair
  round, quota exhaustion → resume, crash → resume, human gates; capability install and rollback; workflow runs
  with schedules and human steps.
- **End to end** (`test/e2e`): the daemon and dashboard in a browser (Playwright when available), and the CLI as a
  child process.
- **Blueprint tests** live inside each blueprint template and run as part of every build from it. They must not
  depend on the sample content: `test/integration/blueprint-configs.test.js` runs the blueprint's verify commands
  with several very different configurations and checks that tests really ran (an exit code of 0 alone proves
  nothing: a test runner started from inside another test run skips every file unless its environment is clean,
  which is one more reason why child processes get an allow-listed environment).
- **Live runs**: `examples/built-by-autoforge/` keeps unedited projects that free models built through AutoForge,
  with their reports. Three defects were found this way and not by the scripted tests: unit checks that depended
  on files not generated yet, provider error formats (Google's array-wrapped errors and "retry in 1h38m" prose),
  and blueprint tests that assumed the sample business.

## 18. What the independent review changed

After the product was complete, reviewers who had not written it attacked it and had to reproduce every finding
(`docs/reviews/`). The fixes changed the design in these places; where an earlier section says otherwise, this one
applies.

**Honest verification (section 11)**
- `builder/test-run.js` and `builder/test-guard.js` run the tests of a built project. The runner writes its report
  to a file outside the project, so nothing the project prints can change the result, and every test process is
  started with a preload that turns `process.exit()` into a failure and writes a note when the process has ended by
  itself; a file whose process started but never finished does not count. Zero tests, skipped, todo and cancelled
  tests are failures. Blueprint checks that run `node --test` go through the same guards.
- `verifyProject` has two more checks: `files` (every planned file exists and passes its static gates again; a file
  that failed its gates three times can never end in a verified project) and `secrets` (the detector of the
  `secret-scan` capability; a finding makes the project unverified and is listed masked).
- `builder/checkpoints.js`: a safe point is taken in its own durable step before files are rewritten and stored
  with the run. It holds a git commit when git works (hooks and signing switched off) and always the previous
  contents of the files, so a rejected change is undone without git too. A repair or review-fix step that is entered
  again after a pause first returns to its safe point. A restore that fails makes the project unverified.
- A cut-off file is complete only when its continuation ends with the end marker or closes the fence; an HTML
  document must end with `</html>`. The README is written after the final decision and never claims more than the
  status.
- One function (`listProjectFiles` / `packProject` in `builder/projects.js`) decides what belongs to a project for
  listing, verification, export and download: without `node_modules`, `.git`, the top-level `data` folder,
  databases, and `.env` files at any depth (`.env.example` stays). Generated `.gitignore` files use `/data/`.

**Model gateway (section 5)**
- Build calls put the run id and the run's retry counter into the cache key (`builder/run-cache.js`): a resumed run
  gets its answers back, a retried or new run asks again. An answer that structured-output validation or a file
  gate rejects is removed from the cache (`LlmRouter.forget`).
- A "request too large" error moves on to the next route without a cool-down and is raised only when every usable
  route refused the prompt. Continuation requests are recorded and counted in the daily budget one by one, and the
  client reports the blank lines it strips (`leading`), so the seam of a continued answer keeps its line breaks.
- Text from a provider is cleaned where it comes in (`core/redact.js`): the key, its URL-encoded form and the
  values of custom headers are masked before an error, a log line, a ledger row or an event is built. Custom header
  values live in the secret store; the provider row keeps their names.

**Engine and scheduler (sections 6 and 13)**
- When the production window closes, runs that were started by the scheduler and do not ignore the window sleep at
  their next checkpoint until the next window opens. `retryRun` counts retries in `progress.retries`, and a failed
  or cancelled child run is started again when its parent is retried.
- A backlog run that waits for a person or is paused no longer blocks the next backlog item.

**Outbound requests (sections 7, 9 and 12)**
- `core/outbound.js` is the one way to fetch an address that a model, a web page or a workflow supplied. The
  address is checked at the moment the socket connects, on every redirect hop, so what is connected to is what was
  checked (DNS rebinding). `http.fetch`, `web.read`, the researcher and the workflow `http` step all use it.
- `research/html.js` drops hidden elements before page text reaches a model; research notes enter build prompts
  wrapped as untrusted data that cannot close its own wrapper, and the prompt says that notes may inform facts but
  never add requirements, files or commands.

**Capabilities (section 10)**
- A capability with the name of an installed one from another origin (another project, or built in) is refused
  with a conflict unless the person asks for the replacement (`forge cap install --replace`,
  `forge incorporate --replace`, a second confirmation in the dashboard). A build never replaces. Replaced files of
  the same version are kept as `x.y.z+n`, so rollback works.
- Workflows that come with a capability and have a schedule, webhook or event trigger are installed switched off
  (`capabilities/workflows.js`). A webhook trigger without a secret cannot be enabled when the workflow contains
  shell, tool, agent or build steps.
- Patterns in manifests are examined without running them (`core/safe-pattern.js`): shapes that can take minutes
  are refused, patterns are capped in length, and none is run against more than 10,000 characters.

**Files and folders (section 4)**
- When a data directory is chosen (`--home`, `FORGE_HOME`), built projects go to `<home>/projects` unless
  `FORGE_PROJECTS` says otherwise; the default installation keeps `projects/` next to AutoForge.
- The data folder is created with mode 0700 and the database, its side files, the log, the key file and the token
  file with 0600 where the platform has modes; existing ones are tightened at start.

