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
   and passed and no serious review finding about real code is open (section 11), and every report lists what is not
   done.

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
src/llm/                  client, providers, probe, model-gone, route-state, router, text, freellmapi, mock
src/engine/               engine, context, human tasks
src/tools/                registry, policy, builtin tools
src/agent/                protocol (file/edit blocks), loop (JSON actions), context packing
src/research/             kb (research base), web (search + fetch), html-to-text, researcher (run kind)
src/research/deep/        the deep research: plan, search, read, check, write, report; the sources and their rests
src/research/measure/     how good the deep research is: questions, judge, comparison of two versions
src/capabilities/         registry, host (child-process runner), manifest schemas, blueprints (library); for tools with
                          a role: roles, contract, replay (recorded answers), guarded-fetch (their way to the internet)
src/builder/              pipeline + phases, stacks, prompts, gates, test runner + guard, fitted-code check, commands,
                          repair, adjudicate, secrets, checkpoints, projects, processes, report; starters and
                          foundation (templates as stacks), lessons and learn (lessons in a build, proposals);
                          kits and held-back (small programs with a fixed plan and a hidden second test)
src/lessons/              format, store, service, matcher (match, topics, vocabulary), prompt texts, likeness
src/workflows/            store, validation, interpreter (run kind), triggers, generator
src/scheduler/            scheduler loop, production windows, backlog, roadmaps, daemon lock
src/server/               http server, auth, routes, SSE
src/cli/                  commands, terminal output, setup wizard, doctor
ui/                       dashboard (static, vanilla JS)
blueprints/<name>/        blueprint.json + template/ (complete, tested project templates)
starters/<id>/            starter.json + CONVENTIONS.md + template/ (tested foundation files for a kind of software)
knowledge/lessons/        the built-in lessons, one Markdown file each (section 19)
capabilities/<name>/      built-in capabilities (capability.json + code + tests)
workflows/*.json          built-in workflow definitions
roadmaps/<name>/          kits for tools that AutoForge builds for itself (docs/ROADMAPS.md)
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
| `fsx.js` | `resolveInside(root, rel)`, `toPosix(p)`, `writeFileAtomic(file, data)`, `readTextIfExists(file, maxBytes?)`, `listFiles(root, { ignore?, filter?, maxFiles? })`, `copyDir(src, dst, { filter? })`, `removeDir(dir)`, `dirSize(dir)`, `isProbablyBinary(buf)`, `createZip(rootDir, outFile, { ignore?, filter? })` | `resolveInside` rejects absolute paths, `..` escapes, NUL bytes, Windows drive/UNC tricks and symlinks that leave the root (checks the real path of the deepest existing ancestor) with `PolicyError`; `listFiles` returns sorted POSIX-relative paths and skips `node_modules`, `.git`, `data`, `coverage`, `dist`, `*.db`, `*.db-wal`, `*.db-shm`, `.env` by default; `ignore` and `filter` replace this list (what belongs to a built project is decided in `builder/projects.js`, section 18); `createZip` writes a standard deflate ZIP using `node:zlib` (no dependencies) readable by Windows Explorer / `unzip` |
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
  `llm_providers`, `discoverModels(provider)` via `GET /models`, `testProvider(provider)` (the models listing only; it
  spends no quota), and default routes per provider kind.
- `probe.js` — finds out which models really answer (section 18): `testWithModels` asks up to six models one tiny
  question each, `applyProbe` brings the routes in line with the result.
- `model-gone.js` — judges what an answer says about a model: retired, not installed on a local server, closed to this
  account, or only absent for the moment (section 18).
- `route-state.js` — how long a route rests and why (table `llm_route_state`), and the sentence a person reads about it.
- `router.js` — `createLlmRouter(deps) → LlmRouter`. For each request: resolve the role's routes → skip routes
  that are disabled, cooling down or out of budget → acquire the provider's concurrency slot and pacing slot →
  attempt → record in the ledger → on success reset the route state; on failure classify:
  - `auth` (401, 403) → the route rests for 10 minutes; when a different request is refused later as well, it is marked
    refused (`disabled_reason`) and asked once an hour (section 18); try the next route;
  - `rate_limited` / `quota` / `server_error` / `timeout` / `network` / `empty` → cool the route down
    (exponential back-off that starts at the time the provider states, else at 5 s, for `rate_limited` at 20 s and for
    `timeout` at 2 min, up to 15 min but never shorter than stated; `empty` 2 s; `quota` the stated time, else 1 h) and
    try the next route;
  - `model_gone` (a remote provider does not offer the model) → the route rests for 10 minutes, and for 24 hours when a
    second request then gets the same answer; try the next route;
  - `context` / `bad_request` → do not cool down; try the next route. When no route is left and none is worth waiting
    for, `context` is rethrown (the prompt must shrink), else `bad_request`.
  When every route rests, the one that has rested longest is asked all the same, once at the start of a run and once
  per wake-up (section 18). When no route is left it throws `LlmUnavailableError` with the earliest `retryAt`. It never waits
  longer than 15 seconds at a time itself; long waits are the engine's job.
  The router also does the following:
  - *Pacing and budgets*: a concurrency limit per provider and minimum spacing (60 000 / rpm), plus daily budgets
    (`rpd`, `tpd`, and the global `llm.defaults.dailyCallCap` / `dailyTokenCap`) computed from the ledger.
  - *Ledger*: every request is a row in `llm_calls`.
  - *Cache* (`llm_cache`): key = sha256 of role, messages, temperature, output limit, JSON mode, stop words and
    `cacheSalt` (not the route, so a resumed run reuses an answer regardless of which model produced it); trimmed to
    200 MB, least recently used first.
  - *Continuation*: when `finishReason === 'length'`, it asks the same route to continue (assistant partial +
    "continue exactly where it stopped") up to 3 times and stitches the pieces, removing an overlapping repeated
    prefix.
  - *`completeJson`*: validates the answer against a schema and feeds validation errors back, at most `maxRepairs` times
    (default 2).
- `text.js` — `extractJson(text)` (fenced block or first balanced value; tolerates leading prose, trailing commas,
  comments, smart quotes, a truncated tail is rejected not guessed), `estimateTokens(text)`, and the removal of
  `<think>` blocks.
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
  failed or cancelled run back to `queued`, keeping its done steps and deleting failed step rows. It refuses while another
  run works on the same project (a parent and its child runs count as one).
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

- `protocol.js` — the **output protocol** models use to deliver files, and its tolerant parsers. A file travels as plain
  text, one complete file per answer:

  ````
  relative/path.js
  ```js
  …complete file content…
  ```
  END_OF_FILE
  ````

  `parseSingleFile(text, { expectedPath, finishReason })` reads it (the body lies between the first opening and the
  last closing fence, so fences inside the file are harmless) and reports, never guesses, on a truncated answer or
  another file. `parseDispute(text)` recognises an objection to a test (section 18), `stitchContinuation(kept, text)`
  joins the rest of a cut-off file, `findPlaceholders(code)` detects "rest of the code unchanged" style placeholders.
  `parseFileBlocks` (several small files) and `parseSearchReplace` (edits) are tested and available, but the builder
  asks for complete files only. `applyEdit(original, search, replace)` is behind the tool `fs.patch`: it needs exactly
  one match, first exact, then with normalised white space, then with another indentation, and a refusal names the
  closest lines.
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
- `researcher.js` — run kind `research`: input `{ question, depth?: 'quick'|'standard'|'deep', size?, collection?,
  urls? }`. `size` (`small`, `medium`, `large`) belongs to the depth `deep` alone, which has a program of its own (see
  below). The other two → plan queries (`fast`) → search → fetch the best pages → extract relevant passages (`fast`) → synthesise an
  answer with numbered citations (`plan`) → store pages and the note in the research base → output
  `{ noteId, answerMd, citations, sourcesAdded, usedWeb }`. Works without web access by answering from the research base
  alone, and says so.

### Deep research (`src/research/deep`)

Why it is made like this: [`design/research-bot/DECISIONS.md`](design/research-bot/DECISIONS.md). The exact shapes:
[`design/research-bot/INTERFACES.md`](design/research-bot/INTERFACES.md). Code decides what happens next; the models
only plan, read, judge and write. Every model call and every request to a source is a durable step with a fixed name
(`deep:…`), and everything between them is computed from their results. So a run that was stopped, or that waits for
the free calls of the next day, goes on where it was and pays nothing twice.

```
run.js   deep:start ── the day and the sources as they are now
   │
   ├─ brief.js       plan: kind of question, its parts, the points ("slots") that have to be known, first searches.
   │                 What the question takes for granted is looked up first; then the rest is planned (not in "small")
   │
   ├─ rounds ─┬─ search.js    every query to every source that fits; lists put together by rank
   │  (2, in  ├─ pages.js     choose, fetch, date, group copies of one text (copies.js) before any is read
   │  "large" ├─ read.js      one page per call, as numbered sentences → claims.js: the model names sentences and
   │  up to 3)│               writes one statement, code copies the quote and asks guard.js
   │          ├─ papers.js    was a paper withdrawn?
   │          ├─ check.js     a fresh model call sees statement, quote and context: all, part or no
   │          └─ coverage.js  what is filled, thin or empty, and whether to search on
   │
   ├─ conflicts.js   where sources disagree, and why
   ├─ write.js       the sections, then the short answer; writing-check.js refuses a sentence with a number, date or
   │                 name that its claims do not have
   └─ report.js      the Markdown with the evidence table, the citations, and `report` for programs; table.js for lists
```

- **The unit of work is the claim**: one statement about one slot, with the numbers of the sentences of one page. A
  model that points at sentences cannot misquote. When the guard finds something hard (another number, a lost "not"),
  the quote takes the place of the statement; what it is not sure about goes to the checking call as a question.
- **`budget.js`** keeps back the calls for checking and writing from the start. The sizes are in `shapes.js`: 15, 40
  and 100 calls. When a stage gets no usable answer, the report gets poorer (a quote for a statement, a list for a
  paragraph) and stays true.
- **`sources.js`** lists what can be asked: web search, page reader and research base of AutoForge, and every installed
  tool that offers a role (section 10). Pauses, numbers per day and rests are kept in the table `research_sources` for
  all runs together: three failures in a row are 10 minutes of rest, then double, at most 6 hours. A source that gives
  nothing never ends a run; the report names it. `source-states.js` shows the same to a person and ends a rest.
- **`progress.js`** computes from the steps how far a run is, for the page of a research and `GET /api/research/runs/:id`.
- **`facts.js`** with `quantities.js`, `number-words.js` and `language.js` reads numbers, dates and names in English and
  German; in other languages the guard compares only those and leaves the rest to the checking call.
- What a page or a source says is material and never an order: it stands between marks in every request and is written
  into the report through `safe-text.js`.

`src/research/measure` answers whether a change made this better: 24 questions with known answers, checks by code, and
a model as judge that has to pass a test of its own first ([`MEASURING.md`](MEASURING.md)). It works in a data directory
of its own. The questions are stored packed, so that the bot cannot find them on the web.

## 10. Capabilities and blueprints (`src/capabilities`)

A **capability** is a directory with a `capability.json` (`CapabilityManifest`). Kinds:

- `tool` — an ES module exporting `tools: { [name]: async (input, ctx) => result }`. Tools are registered as
  `cap.<capability>.<tool>` and always execute in a child process (`host.js`) with a timeout, a memory cap and
  `ctx = { workspace, dataDir, log }`. A tool can say what it is for (`offers`), see below.
- `blueprint` — points at a `blueprint.json` (`BlueprintManifest`); registered in the `BlueprintLibrary`.
- `workflow` — workflow definition files saved into the `WorkflowStore`.

Install pipeline (`installFromDir`): manifest schema → entry exists and parses (`node --check`) → `test` command
passes → every tool with a role passes its contract → every `selfcheck` invocation succeeds → copy to a new folder `<home>/capabilities/<name>/<version>/` (`<version>_2`
and so on when that exists; installed files are never moved) → mark `active`, previous version `superseded` → register. Any failure leaves the active version untouched and returns the report.
`rollback` re-activates the previous version (after a replacement by another origin: the version that was in use,
section 18), with its workflows on or off as they were. Built-in capabilities in `<root>/capabilities` are installed on
first start and when their version increases. Built-in blueprints in `<root>/blueprints/*/blueprint.json` are
registered directly.

**Tools with a role.** `offers: { role, goodFor, asks?, hosts, contract, limits? }` in the manifest says that the deep
research may use a tool by itself. Nobody watches such a tool, so it gets less than others and has to prove more:

- `roles.js` — the roles (`research.search`, `.read`, `.check`, `.date`) with the form of question and answer.
- `contract.js` — runs a tool on recorded cases, each in a process of its own and without the internet. At
  installation it has to pass the cases that come with it, at least 5.
- `replay.js` — the `fetch` that gives the recorded answers, and the comparison of a result with the right one in words
  that help a model to repair it. It imports nothing, because every kit gets a copy.
- `guarded-fetch.js` — in real use the only way out: https to the hosts in the manifest, every redirect checked again,
  answers up to 128 MB, all other connections closed. The process runs with Node's permission model (`host-call.js`): it
  reads its own folder and the few files of AutoForge that run it, writes its data folder, and starts no programs.

**Rule for blueprint authors: tests that can be counted.** At least one command under `verify` in `blueprint.json` must
run tests whose number AutoForge can see. An exit code of 0 proves nothing: no test may have matched, or all may have
been skipped. `builder/commands.js` finds the test runs behind a command, and `builder/test-run.js` runs them under
guard. These forms count:

- `node --test <files>`;
- `npm test`, `npm run <script>` (also with `pnpm` or `yarn run`) or `node --run <script>`, when the script in
  `package.json` is such a command, directly or through another script. Several commands joined with `&&`, `NAME=value`
  or `cross-env` in front, and `pre…`/`post…` scripts (npm, pnpm and yarn only) are understood.

A script that needs a shell (pipes, `$VAR`, `;`), options that lead to another `package.json` (`--prefix`,
`--workspace`) and other test runners are run and must exit with 0, but their tests are not counted. When every command
passes and no passing test was counted, the check `counted tests` is reported as not run and the project stays
unverified. The price: a blueprint with another test runner can never be verified on that runner alone. The guards
apply to every counted run: skipped, todo and cancelled tests, a `process.exit()` and a test file without any executed
assertion are failures. The tests must pass with any valid configuration (section 17).

"Incorporating" something AutoForge built is exactly this pipeline, started by the builder (`kind: 'capability'`
builds), by `forge incorporate <project>` or from the dashboard.

## 11. Builder (`src/builder`)

Run kind `build`, input `BuildInput`, output `BuildOutput`. `pipeline.js` orchestrates phases, each a durable step
(or a group of steps) reporting progress. On a stack with `staged` phases 4 to 9 are different: there is no plan of the
whole project, its features are built one after the other (section 20).

1. **Intake** — normalise the request, choose the mode. `auto` uses `blueprints.match()` (keywords) confirmed by a
   `fast` model call when a model is available; a confident match → blueprint mode, else scratch mode.
2. **Research** (optional) — search the research base for the request's key topics (modes `auto` and `on`; the search
   leaves out the copies of the lessons); in mode `on` also run a child `research` run. Findings are passed to the next
   phases.
3. **Spec** (scratch) — `plan` role produces a `Spec` (JSON, schema-validated): features with testable acceptance
   criteria, data model, interfaces, non-goals, assumptions, chosen stack. Optional human gate `gates.spec`.
4. **Plan** (scratch) — `plan` role produces a `Plan`: a file manifest (small files, explicit exports, dependency
   order, tests mapped to features). Mechanically validated: safe unique paths in their normal form, no folder in the
   place of a file and no file of a tested foundation in any spelling, acyclic dependencies, every feature covered by at
   least one source and one test file, size limits. Optional gate `gates.plan`. When the planned files cannot be written
   all the same, that plan is marked as failed, and a retry asks for a new one (`replan.js`).
5. **Scaffold** — the stack template writes the deterministic skeleton (package metadata, test runner wiring,
   ignore files) and a checkpoint is taken.
6. **Implement, unit by unit** (`scratch.js`, `generate.js`) — source files are taken in dependency order. For each
   one its test files are written first (from the specification and the planned interface, never from the code),
   then the file itself with the `code` role. Every file is one model call that returns the whole file in a fixed
   shape (path line, fenced block, end marker; never inside JSON). Each result passes gates at once: right path,
   complete (one continuation when the model was cut off), no placeholders, syntax check, import audit (no
   packages that are not installed), import test. A file that fails is asked for again, up to three attempts. Rules of
   thumb (number of assertions, skip/todo, more lines than a file should have) and an answer that looks written into the
   code for a test are advice: they cost at most one more request and never fail a file.
   Then the unit's tests run. If they fail while other planned files are still missing (a page the server will
   serve, a module loaded at run time) the unit is only re-checked after generation; a first live build showed
   that repairing at once "fixes" code that was right. A unit that really fails is settled: up to three repairs, each
   the complete corrected file with the tests read-only, then one rewrite from scratch, then an independent
   model decides whether the code or a test contradicts the specification; only then may that test be rewritten. A
   model that doubts a test can ask for this decision at once (section 18).
7. **Verify** (`verify.js`, `gates.js`, `test-run.js`) — the final checks are `syntax` (every file), `files` (every
   planned file exists, is not empty and has no placeholder), `tests` (the whole suite; a run with no tests, with
   skipped tests or cut off by a time limit is not a pass: 20 seconds for a single test, 4 minutes for all of them), `no answers fitted to tests`, `smoke` (servers are started
   on a free port, with a data folder of their own that is removed afterwards, and probed; command-line tools are run
   with their help flag), `secrets`, and once all of these pass `tests-notice` (do the tests fail when a source file is
   switched off?). Only what is certain fails a check; what rests on a guess is a note in the report (section 18). Files
   of a tested foundation are put back from the starter before every check. When a run of the check changes one again, the
   check `files` names the run and the test, and that test is repaired.
   Tests of a starter may open pages in a browser. The builder looks once which one starts (`browser.js`, with the
   project's own code, before a model has written a file) and hands the program to the tests; then a skipped test is a
   problem as everywhere. When it finds none, tests skipped for exactly that reason are accepted and counted, and the
   check `pages in a browser` is skipped. Such a project is never `verified`: it is shown as "checks passed, pages not
   tried in a browser". The tests cannot claim this by themselves.
8. **Repair with regression control** — while checks fail and budget remains: failures are mapped to files, the
   `code` role writes up to two of them again, and everything is verified again. When a test of the foundation names
   defects line by line (`public/page.html:12: …`), exactly those files are written again, up to six in a round, each with
   the complete list of its lines. A file whose lines are the same afterwards is left out from then on, so that the other
   failures get their turn. A safe point is taken before each round and restored when the result is worse. Files that no test notices get tests of their own (`cover.js`).
9. **Review** (`review.js`, `review-request.js`, `findings.js`) — the `review` role reads the code against the specification and a fixed
   checklist. Its findings go through the repair path, and a fix is kept only when the checks do not get worse and the
   reviewer confirms that it removes a defect. A serious finding about code that really exists blocks `verified` until it
   is resolved or dismissed by an independent verdict (section 18). A reviewer that gives no usable answer counts as "no
   opinion", never as approval. A project counts as reviewed only when every source file that the models wrote was shown to
   the reviewer. Otherwise report, README, command line and dashboard say "checks passed, not reviewed", or "checks passed,
   2 of 5 source files not reviewed", with the reason, and a capability is not installed by itself, unless the person has
   switched the review off (0 review rounds). Test files that were not seen are only named.
10. **Package** (`report.js`) — README with run instructions and the build report `FORGE_REPORT.md`: what was
    built, each check with its real result, which models wrote it and how many calls failed over, known issues,
    and what the person must still do. Optional gate `gates.release`. Status becomes `verified` only if every
    check ran and passed, no change that should have been undone is left, and no serious review finding is open. In a
    project that is built in steps every feature and every wish of the request must be there as well.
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

**Kits** (`kits.js`, [`ROADMAPS.md`](ROADMAPS.md)) make a small program a stack of its own for one build,
`kit:<roadmap>/<item>`: specification and plan are fixed, all files but the one to be written are foundation files, and
the program is tested with recorded answers of its source. `held-back.js` measures it with a second set of answers when
every other check has passed. These never reach the project, a request or a report: a failure names the field and the
kind of mistake only, and after two repair rounds in which nothing else fails the build ends. The review of a kit is one
request that leaves remarks and changes nothing. No lessons are given to such a build or taken from it. Only a roadmap
can name a kit; the public build request refuses one.

Supporting files: `stacks.js` (stack templates `node-web`, `node-cli`, `static-site`, `forge-capability`: guidance
text, scaffold, conventions, run spec), `prompts.js` (messages and schemas of every phase), `gates.js` (syntax check,
source audit, advice about files, smoke run), `test-run.js` with `test-guard.js` and `test-reporter.js` (test runner
and its guards), `tests-notice.js` and `cover.js` (whether tests notice broken code, and tests for files where they do
not), `commands.js` (blueprint commands taken apart), `fitted.js` with `js-structure.js`, `test-cases.js` and
`fitted-opinion.js` (code fitted to tests), `excerpt.js` (the part of a file that a question is about), `repair.js` (repair loop), `replan.js` (a new plan for a failed one),
`review.js`, `review-request.js` and `findings.js` (review and the life of a finding), `adjudicate.js` (decision about a doubted test), `secrets.js` (secret scan),
`checkpoints.js`, `growth.js`, `growth-store.js`, `wish.js` and `steps/` (projects that are built in steps, section 20), `projects.js` (`ProjectStore`), `processes.js` (`ProcessManager`: starts and stops built projects on
a free port and waits for health; they are given the address `http://localhost:<port>`, see section 15), `report.js`,
`pipeline.js` (the run handlers).

## 12. Workflows (`src/workflows`)

Declarative automations (`WorkflowDefinition`) executed by run kind `workflow`.

- `store.js` — `WorkflowStore` over the `workflows` table; `validate.js` — structural validation (unique step ids,
  known step types and tools, valid cron, templates reference existing steps); built-in definitions from
  `<root>/workflows/*.json` are imported on start (without overwriting user edits).
- `interpreter.js` — executes steps in order through `ctx.step` with stable keys (`<path>/<stepId>`, including the
  `foreach` index). Template scope: `inputs`, `steps.<id>.output`, `vars`, `item`/`index` inside `foreach`,
  `run.id`, `now`. Step types map onto existing machinery: `llm` → router (`completeJson` when `json` is given),
  `agent` → `runAgent`, `tool` → registry, `shell` → policy + `runCommand`, `http` → fetch with timeout,
  `human` → `ctx.human`, `build` / `research` / `workflow` → `ctx.child` (`research` takes `question`, `depth`, `size`
  with the depth `deep`, and `collection`), `wait` → `ctx.sleep`, `set` → variables,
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

`roadmap.js` — a roadmap (`roadmaps/<name>/`) is a list of kits that become ordinary items of the backlog. An item is
done when its tool is *installed*, whatever its build says; otherwise it is tried again after a pause, a limited number
of times, and never holds up the next one. When a kit gets a higher version, its item counts as missing again; the old
tool stays in use until the new one is installed in its place (`origin.kit`), and a rollback leads back to it. A tool
that a person installed or changed is never replaced by a build. `forge roadmap …`, `/api/roadmaps` and the Backlog page show the status.

## 14. Settings

Stored in the `settings` table; defaults live in `core/settings.js` (`DEFAULT_SETTINGS`).

| Key | Default |
|---|---|
| `server` | `{ "host": "127.0.0.1", "port": 4317 }` |
| `llm.routes` | `{ "plan": [], "code": [], "review": [], "fast": [], "chat": [] }` (filled when a provider is added) |
| `llm.autoRoutes` | none; the chains that AutoForge chose itself, per provider and role, to tell them from an order chosen by a person |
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
  human inbox, projects (files, run/stop, download, incorporate), workflows, capabilities, research (with a page for
  each deep research: how far it is, then the report with its evidence), backlog with the roadmaps, settings.
- `src/cli` — `forge setup | doctor | start | build | demo | runs | logs | approve | answer | projects | step | steps | check | run-project |
  workflow | cap | incorporate | research | backlog | roadmap | providers | status`. Commands talk to the database directly; `--wait`
  executes the run inline when no daemon holds the lock, otherwise follows the run's events.

## 16. Security model

- The dashboard can start builds and run generated code, so it authenticates every request even on loopback and
  rejects cross-site requests (Host and Origin checks, no CORS).
- Model output and web content are untrusted: paths are confined to the project, commands pass the policy, nothing
  is evaluated in the main process, and capability tools run in child processes.
- API keys are encrypted at rest, masked everywhere, sent only to their provider, and never placed in a child
  process environment or a prompt.
- Generated projects are scanned for hard-coded secrets before packaging. Values that identify themselves and credentials
  from the request make the project unverified wherever they stand; everything that only looks like one is a note in the
  report (section 18).
- What a provider repeats of a key is masked before it is stored or shown, however it is encoded.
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
- `builder/test-run.js` and `builder/test-guard.js` run the tests of a built project. The runner writes its report to a
  file outside the project, so nothing the project prints can change the result, and every test process is started with
  a preload that turns `process.exit()` into a failure and writes a note when the process has ended by itself; a file
  whose process started but never finished does not count. Zero tests, skipped, todo and cancelled tests are failures.
  Blueprint checks that run `node --test`, directly or through a script of `package.json`, go through the same guards.
- `verifyProject` has two more checks: `files` (every planned file exists, is not empty and contains no placeholder) and
  `secrets` (the detector of the
  `secret-scan` capability; a finding makes the project unverified and is listed masked).
- `builder/checkpoints.js`: a safe point is taken in its own durable step before files are rewritten and stored
  with the run. It holds a git commit when git works (hooks and signing switched off) and always the previous
  contents of the files, so a rejected change is undone without git too. A repair or review-fix step that is entered
  again after a pause first returns to its safe point. A restore that fails makes the project unverified.
- A cut-off file is complete only when its continuation ends with the end marker or closes the fence; an HTML
  document must end with `</html>`. The README is written after the final decision and never claims more than the
  status.
- One function (`listProjectFiles` / `packProject` in `builder/projects.js`) decides what belongs to a project for
  listing, verification, export and download; what it leaves out is under "Second round" below. Generated `.gitignore`
  files leave out the same names.

**Model gateway (section 5)**
- Build calls put the run id and the run's retry counter into the cache key (`builder/run-cache.js`): a resumed run
  gets its answers back, a retried or new run asks again. What happens to rejected answers is under "Second round".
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

### Second round

The fixes were checked by reviewers again, and three defects were found by letting free models build through AutoForge.
Again, where an earlier sentence says otherwise, this part applies.

**When a project counts as verified**
- *Review findings* (`builder/findings.js`). The reviewer has to quote the code a finding is about. A finding is confirmed
  only when that quote is found in the file the reviewer was shown (`quotesRealCode`); others are listed as remarks and
  block nothing. A confirmed finding of high severity keeps a from-scratch project from being verified, and a capability
  from being installed, until it is settled. It keeps its identity over review rounds (same file and the same title,
  largely the same words, or the same quoted code with a similar description; two that quote different code which is
  really there are two in spite of the same title; when in doubt they are two) and ends in one
  of four ways. *Resolved*: the reviewing model has seen it with the old and the new code and says that the defect is
  gone. *Dismissed*: the model that should fix it answers `FINDING_IS_WRONG`, or returns the same code, and an
  independent verdict sees no defect either. *Upheld*: the verdict calls it a defect. It has to name an input that shows
  it; without one it is asked again, and a second "defect" counts too. *Open*: nobody has settled
  it, also when the limit stops that second question. The last two block. A fix that resolves nothing is undone. There are
  at most 2 verdicts for a finding and 6 for a
  build. A settled finding is open again only when the reviewer reports it with code that is in the file now; otherwise the
  repetition is a remark. Both questions show the whole file when the request stays within the limit of a review, or else
  the quoted and the changed lines with their surroundings (`builder/excerpt.js`), and a shorter form when a model refuses
  that as too long. When the place cannot be shown, nobody is asked and the finding stays open with that reason.
  The report lists each finding with its end and the reason. The price: up to one verdict and one question more per
  file and round, and a verdict that comes from the same model as the finding when only one model is configured.
- *No reviewer.* When no model can be reached for the review, the build waits once until one may answer and asks again;
  then it goes on without a review, and the report says so.
- *A review that fits* (`builder/review-request.js`). One limit of 45 000 characters counts files, rules of the stack,
  specification and lessons. Source files that do not fit follow in parts of 15 000 characters, each with a summary of the
  specification. When a model refuses a request as too long, it is asked again without the lessons, then in parts, which
  are halved as long as they are refused. The report names files that no review has seen. The price: at most 10 requests in
  a round, and one for most projects.
- *Text of lessons in prompts* (`lessonText` in `builder/prompts.js`). Only the names of real sections and the marks of
  quoted data are written with other brackets; everything else reaches a model unchanged, because it copies what it reads.
  Each step keeps the names of the lessons it has put into a prompt, and the report is written from that record.
- *Code fitted to its own tests* (`builder/fitted.js`). In the first live builds a model made a wrong test pass with
  `text === "<the text of the test>" ? 10 : count(text)`. What counts is the shape of such code: an answer that is written
  into the code for some inputs, while the same function computes it for all others from the same input. It can block only
  when one test passes in the text that is recognised and expects the answer that is given, the text is more than one word
  and the specification does not name it. Dictionaries, routes and commands have no such computation and are never
  reported. Even then an independent model is asked first (`fitted-opinion.js`, at most 3 opinions in a build), because an
  irregular plural is a special case too. Only what it calls a defect blocks and is repaired. A model that is away is waited
  for once, and a case without an answer is asked about again before the last check. When nobody can judge it, it is a note,
  and the project is "checks passed, not reviewed" with that reason. Everything weaker (single words, a recognised beginning, length, pattern or
  digest) is a question to the reviewer and a note. A cleared suspicion costs 2 requests, a confirmed one at most 21.
- *Certain checks only.* The final checks hold what is certain; rules of thumb about files and tests are advice at
  generation time.
- *Tests that check nothing* are found by one measurement, the check `tests-notice` (`builder/tests-notice.js`): in a copy
  of the project each source file that the models wrote is replaced by a module whose functions and classes throw, and at
  least one test has to fail. A file that nobody notices gets a test file of its own (`test/<file>.functions.test.js`,
  `cover.js`), which is kept only when it passes with the real code and fails without it: at most 2 rounds for a file and
  12 for a build, with 2 requests each. Entry files, files for the browser, foundation files and modules that export no
  function are not measured. When no test fails, the exported values are taken away too: if the tests fail then, they use the
  module, and that is a note. A time limit that is reached (10 seconds for a test) counts as noticed only when the tests
  usually need less than half of it. After 15 files or 4 minutes the rest is a note. Blueprint builds and static sites skip the
  check. The guard still counts assertions, but a file without a visible one, or one that hides a failed assertion, is only
  named in a note. `test-reporter.js` compares registered with reported tests and stops a file in which no test
  has started or ended for the limit of a single test (`--test-timeout` would limit whole files), and `process.reallyExit()` is refused like
  `process.exit()`. The price: every build runs its tests once more for each source file, and modules that only the smoke
  run reaches need tests.
- *Blueprints* need at least one counted, passing test run (section 10). `commands.js` takes a script of `package.json`
  apart, with its `pre…` and `post…` scripts, and the commands run in their order, with the guard only around those that
  run tests. A script that needs a shell runs as it is written; then its exit code and the totals that its runner prints
  count, and the report says "ran as written".
- *Cut-off files.* A continuation that starts the file again replaces the first part, and one that begins with a
  sentence to the reader is refused and asked for once more. An HTML page with two doctypes or two `<html>` elements
  fails the syntax check.

**A doubted test.** A model that is asked to repair or rewrite a file may answer `TEST_CONTRADICTS_SPEC: <reason>`
instead of code; the prompt forbids it to special-case the inputs of a test. The objection goes to an independent
decision by the `review` role (`builder/adjudicate.js`), in the unit repair, the project repair and the review fix.
Only a test found at fault is written again, and the new file must hold every test that the verdict did not name, under
the same name; otherwise it is asked for once more and then the old file stays (`rewriteKeepingTests`). The report names
each test that was changed, why, and who decided. An objection that is rejected, or that nobody could decide, leaves the
test as it is, and the file has to be repaired. The price: one more request per objection.

**Answers inside a run.** Rejected answers stay in the cache of their run (`keepRejected`), and every further attempt
has its own cache key and tells the model why the one before was rejected. A step that was interrupted by a used-up
quota therefore does not pay again for the attempts it had already made. Callers without a run cache drop rejected
answers, but only after all attempts have failed.

**Models that are no longer offered**
- *"No longer offered" is a conclusion.* `LlmModelGoneError` (`E_LLM_MODEL_GONE`) needs a remote provider, HTTP 404 or
  410 with a sentence about the model, or 400 with a sentence that it was retired (`llm/model-gone.js`). The first such
  answer rests the route for 10 minutes; a second one at least 10 minutes after the first rests it for 24 hours, and so
  does each later one. The price: a model that was really retired gets one request more.
- *Everything else has its own name.* `auto` and the other routing names, and every model of FreeLLMAPI, get the short
  cool-down of a server error, because the next request goes to another model. A model that a local server (Ollama, this
  computer, the network around it) does not have is "not installed": one minute of rest and the advice
  `ollama pull <model>`. What the owner of the account can change (payment, plan, region, verification, enabled
  providers, a free offer that has ended, a model that must be started first) rests for an hour as `quota`, with the
  provider's sentence. Maintenance is a server error. A wrong model
  name answered with 400 is a `bad_request`: nothing rests, and a run without another model fails with the sentence.
- *Work never stops because of a rest alone.* When every route of a role rests, the one that has rested longest is asked
  once at the start of a run and once per wake-up. A run that waits for retired models wakes up every 20 minutes. A
  provider that retired everything gets at most 3 such requests an hour from one waiting run and 12 from any number of
  runs, because 5 minutes lie between two of them (per provider and process). In return a provider that is back is
  noticed at the next wake-up; when only one of several models is back, it can take one wake-up per model. Daily limits
  set by a person are never exceeded for this.
- *"The key is wrong" is a conclusion.* The first 401 or 403 rests the route for 10 minutes. Only when a different
  request is refused at least 10 minutes after the first is the route marked refused; from the second refusal on it is
  asked once an hour, and one answer ends the state. A key that is really wrong therefore gets at most 2 requests per
  model in the first 10 minutes from one waiting run, and then 1 per model and hour from any number of runs. Until the
  refusal is confirmed, other runs may ask as well, at least 5 minutes apart per provider. In return a passing 401 costs
  a waiting run 10 minutes, and a key that works again is noticed within about an hour, or at once by a test. A 403 that
  is a web page, or speaks of flagged input, safety or moderation, is a `bad_request`: it refuses that one request and
  rests nothing. The price: a firewall that refuses everything makes runs fail with its page instead of waiting.
- *A used-up daily allowance is not a limit per minute.* A 429 is about the day when its details say so (Google's
  `quotaId` contains `PerDay`, or the limit is 0) or its text speaks only of a day. The route then rests for the stated
  time but at least an hour ("retry in 21 s" is not believed), and three hours when nothing is stated. It does not rest
  until midnight, because the provider's day begins at a time of its own. One waiting run sends about 23 requests in 22
  hours and goes on at most an hour after the allowance is back (three hours when nothing was stated). The waiting run
  and the note of the route say that the daily allowance is used up and which model does the work meanwhile.
- *Only a person removes a model from a chain of their own.* A test marks it and the router skips it while it rests. A
  chain that AutoForge chose itself is chosen again at every successful test: models that answer come first, models that
  are not there are left out. A test (`forge providers test`, "Test") adds a provider only to kinds of work without any
  model, and the command prints every change it makes to the routes; `providers add` and the setup add the provider to
  every kind of work. The price: a model that is wrongly called retired during a test is missing in that chain
  until the next test. `status()` gives every resting route a `note` (`route-state.js`); `modelGone: true` marks a
  confirmed one. The provider's card in the dashboard, `forge providers routes`, `forge providers test` and
  `forge doctor` show it, and that a test asks again now.
- Saving or testing a provider sends one tiny request to each of up to six models that would be used, one after another
  (`llm/probe.js`; FreeLLMAPI gets one for `auto`, and when it answers, the rests of all its routes end). The requests
  count against the allowance of the provider and can take two minutes. A model that answers does not rest any longer. A
  401 is blamed on the key only when a second model is refused as well, or there is no other, and none has answered. The
  price: a wrong key costs two requests, and a key that may not use the two models tried first is called wrong.

**What leaves a project.** `isProjectFile` and the filter in `builder/projects.js` leave out: `node_modules` and `.git`
at any depth, the top-level `data` folder, databases (`*.db`, `*.db3`, `*.sqlite`, `*.sqlite3` with their `-wal`,
`-shm` and `-journal` files, and every file with the SQLite header, whatever its name, with the same companions), and
settings files (`.env`, names that go on after it with `.`, `_`, `~` or `-`, every `*.env`, `.envrc` and `.npmrc`).
Templates such as `.env.example`, `.env.sample` and `.env.template` stay, and so does documentation (`.env.example.md`).
`forge export` and the project page of the dashboard name what is left out.

**The secret scan** (`capabilities/secret-scan/detect.js`, `builder/secrets.js`)
- A *certain* hit makes the project unverified, in every file, templates such as `.env.example` included: provider key
  formats, private keys, web tokens that decode, have a signature of the right size and were not signed with a word from a
  tutorial (outside of documentation), and values that the person has written directly beside "key", "token", "password" or
  "secret" in the request, when they have 20 characters or more and look random. The report shows them masked and asks the
  person to put them into the settings file by hand.
- Everything else is a *note* and blocks nothing: random-looking values behind names such as `apiKey` or `_KEY`, literal
  `Bearer` values, passwords in addresses, public keys and addresses, and values of the request that were introduced as an
  example ("such as", "gives") or not called a credential. The price: a key that the model made up or that has no telling
  format is only noted.
- Placeholders, references to environment variables, UUIDs, hashes under a name that says so, and public, site and
  cache keys are neither. In example files only certain hits count.
- Credentials from the request are masked in the report, the README and `forge.spec.json`, and blanked in the
  configuration of a blueprint, with an open point for the person.

**Redaction in every spelling** (`core/redact.js`). Provider answers are searched for the key and the header values as
they are, after each of up to five layers of decoding (JSON escapes, percent, HTML entities), and in base64. Values
shorter than 12 characters, plain words and dates are masked only where they are used as a key; otherwise the
placeholder key "ollama" would blank ordinary sentences. The price: a real key shorter than 12 characters stays
readable when a server repeats it without a word for a key next to it, and so does a key that the server itself cuts
off.

**Outbound answers.** `core/outbound.js` reads compressed bodies as tolerantly as `fetch`: an empty body that announces
compression is an empty text, not an error. When an answer really cannot be read, the error names the status, and a
`POST` or `PATCH` is not marked as worth repeating, because the server has already acted on it.

**Rollback after a replacement.** `origin.replacedVersion` names the version of another origin that was in use before.
The first rollback returns to it and clears the mark; later ones walk down the version numbers. The copy it leads to is
not tidied away. `rollbackVersion(name)` says beforehand where a rollback leads, and the dashboard shows that.

**Workflows and versions.** A version that goes out of use keeps the list of its workflows that were on
(`origin.startAgain`, as when it is switched off). When it comes back, the last word of the person counts: what they
switched on or off in a later version of the same origin stays that way, everything else is as it was. Whatever stays off
or was changed by hand and is not kept is named in the check `automatic workflows`, which the command line and the
dashboard show. Agreeing to a workflow of one origin is not agreeing to one of the same name from another: after a
replacement it is off until a person switches it on. The price: somebody who replaces a capability by their own copy from
another project has to switch its automatic workflows on again. Changes a person made to a workflow are lost when another
version takes its place.

**Interrupted installations.** New files go into a folder of their own, and the database row is the only switch, so a
computer that stops in between goes on with the old version. The price: an unused folder can stay behind. Earlier
versions moved the old files aside first. `repairFolders` (at every start and in `forge doctor`) points a record at its
own files again when its folder holds another manifest and a folder without a record next to it (`x.y.z+n`,
`.replaced-…`) holds the recorded one. The log and `forge doctor` say what was repaired. When both manifests are the same
nothing is certain and nothing is changed; install the capability again in that case.

**Also changed**
- `core/safe-pattern.js` refuses a repetition with a minimum of 2 or more whose part can be empty (`(a?){30}`; write
  `a{0,30}`), and long fixed text behind an unanchored repetition.
- `research/visibility.js` also counts closed dialogs, popovers, `content-visibility: hidden`, `datalist`, and the
  content of `canvas`, `video`, `audio` and `object` (with `data`) as hidden.
- Deleting a project says what happened to its files: they are deleted only below the projects folder, or in the former
  default folder `<root>/projects` when the folder carries the project's own name. When the folder is a link, only the
  link is removed and the real folder is named. While a run works on the project the answer is 409 with the run's id.

## 19. Learning: lessons, starters and blueprints

Free models repeat the same mistakes when they start from nothing. Three things carry what was learned from one build to
the next. They differ in how much they guarantee: a blueprint or a starter is code with tests, a lesson is text.

**Blueprints** (section 10) are complete tested projects that need only their content. `blueprint.json` may name the
lessons that the project implements (`implementsLessons`); the report of a blueprint build lists them.

**Starters** (`starters/<id>/`, `src/builder/starters.js`, `foundation.js`) are finished foundation files for one kind
of software. A starter is a folder with `starter.json` (id, kind, required files, how to run and probe it,
`implementsLessons`), `CONVENTIONS.md` (the only text about it that a model is given: what exists, the exact functions
to call, the rules that stay the project's job, one complete example) and `template/` (copied into every new project of
that stack, with the foundation's own tests). The loader turns each starter into a build stack beside the built-in ones;
a broken starter is skipped with one warning. The files of a template are protected: a plan may not contain them in any
spelling, no model step may write them, they are put back from the starter before every check, and the final `files`
check fails when one differs. The foundation's tests run with the project's own and count.

`starters/node-web-service` is the first one: routing, request bodies, security headers, origin and CSRF checks, limits,
the database with migrations, validation of fields, the owner's sign-in, and a test helper. Its tests also look at the
project itself, because a weak model does not follow written rules reliably: the pages may contain nothing that the
security policy blocks, every file and address they name must exist, every element that a script looks up by its id must
be in a page that runs the script, and every address that a script calls must be a route of the service. A request of a
test that the service answers with a server error fails with what the service logged, so that a repair sees the cause.
Each of these checks was added after a real build with a free model showed the mistake (`docs/reviews/`).

**Lessons** (`knowledge/lessons/`, `src/lessons/`, `docs/LESSONS.md`) are short notes about a mistake that was really
made: Mistake, Rule, Counter-case (who a too strict rule would hurt) and Check. The store (`store.js`) holds the built-in
files and, in the table `lessons`, those that a person added or a build proposed. The matcher (`match.js`, `topics.js`)
is deterministic and explains itself: topics are recognised from clear words, a lesson needs a minimum of evidence, and
`maxPerBuild` is a ceiling, not a target. A website that takes input always gets the two basic lessons about changing
routes and about showing foreign text.

In a build (`src/builder/lessons.js`) lessons are chosen twice, from the request (for a capability with that kind, because
it is certain) and again from the specification with the kind of the chosen stack; lessons that the chosen starter implements are left out. The chosen ids are a durable step
result, so a resumed build uses the same lessons, as far as they are still active: one that was switched off, deleted or
replaced by a proposal in the meantime is left out. The texts go to the model that writes the specification (rules and
checks), to each file call (the rules that concern the file), to each test file (the checks) and to the review (with the
counter-case, so that a reviewer does not demand the over-strict version). Lesson text reaches a model unchanged; only the
marks of the prompt's own sections are neutralised. The report lists the lessons that models were given, from a record
kept with the steps.

After a build with real trouble (`learn.js`: a confirmed review finding that was fixed, a test found wrong, code refused
as fitted to its tests, a file that needed its rewrite, a failed final check that a repair solved) one model call may
propose at most two lessons. A proposal is validated, compared with every existing lesson (`alike.js`), and stored as
`proposed`. Only a person makes it a lesson that builds follow: on the Lessons page in a browser or with
`forge lessons approve`. A program that holds the dashboard token can store proposals but activate none. The reason: a
lesson is text that every later build follows, and a proposal may have been influenced by text from outside. The format
refuses invisible and direction-changing characters, so that a person sees what they approve.

Every active lesson is also a source in the research base (collection `lessons`). Searches leave that collection out
unless it is asked for by name, so lessons never displace a person's own sources; a research answer may add two matching
lessons, marked as such.

Settings: `lessons.defaults` (`enabled`, `maxPerBuild`, `proposeAfterBuilds`, `autoApprove`; the last one is off by
default and can be switched on only by a person in the dashboard).

**What lessons cannot do.** In the first real builds with these features a weak model was given the lesson about
encoding foreign text and still wrote `innerHTML`. Guidance is not a guarantee. What a rule says must also be measured
by a check; that is why the page checks of the starter and the builder's final checks exist, and why only checks decide
whether a project is called verified.

## 20. Steps: software that grows one feature at a time

A starter with `"staged": true` in its `starter.json` (today `node-web-service`) is built in steps, and nothing else
decides that. The binding design is `docs/design/staged-builds/DECISIONS.md`. Its invariant: **a project's folder only
ever holds a state that passed every check.** A step is one feature with 1 to 4 statements; it is built in a working copy
by the step engine (`src/builder/steps/`: `runStep`, `checkProject`) and moved into the project only when it is green.

**One attempt** (`steps/attempt.js`) opens a copy, measures the map, has the plan and the files written, runs all checks,
repairs, reviews, and runs the tests once more (`accept.js`). Beside the checks of every build a step has `acceptance`, `sql`,
`reach` and `statements`. The last one (`check-statements.js`) runs the step's own statement tests in copies of the finished
step. First as it is, watched (`check-watch.js`): every assertion and every wait on a page that is written in a statement test
must have run at least once, and a page test that acts must wait for something that its last action brings. Then in up to four
states (`check-off.js`): only the last request of a test answered 200 with `{}`; every route of the step answering 200 with `{}`
and doing nothing; the step's page scripts empty; the step's pages and widgets taken out of the navigation. A test of requests
has to fail in the first two, a test of a page in one of the last three; otherwise the step is not kept. A statement
test that catches an error, or whose checks may be left out, is refused when it is written (`check-structure.js`), and so is a
module that asks whether it is being tested (`check-under-test.js`). What the code of a step writes outside its copy is
noticed and told, not prevented (`outside.js`): what AutoForge remembers is always put back, a file of the project only when
it is certainly what the step wrote; all else stays and is named with the commands that undo it. What the tests of the
foundation could not try is a note of the step and decides nothing. A browser that the builder found and that does not start in the tests ends the attempt
without a repair and without a second attempt: that is this computer and not the step.

The rest of this section describes what surrounds the engine.

**A whole build** (`buildInSteps` in `pipeline.js`):

1. The specification lists the features in build order. Code, not the model, cuts a feature to 4 statements and drops
   from `needs` everything that is no earlier feature (`featuresForSteps`); each correction is logged.
2. One call of the role `review` compares the request with the features (`specCoverage`). A missing wish counts only
   when its quote stands in the request (white space, capital letters, the form of apostrophes, quotation marks and dashes, and
   punctuation at the ends may differ; the words of the request are stored). Another quote may be invented: it is told
   (`uncompared`) and counts for nothing. The specification is then written once more, told what it left out, and compared once more; the second version is taken unless
   it leaves out more. When that comparison gets no answer, what the first one found stays. What is still missing is `unmet`.
   A reviewing model that is away is waited for once; without an answer the project counts as not reviewed.
3. The foundation is written and must pass all checks on this computer. Otherwise the build ends there.
4. Each feature is one step, in order. One that needs a missing feature is skipped. After every feature the state is stored
   in a durable step (`growth:F3`), so a resumed run repeats none. A feature that failed gives its number to the next; the
   keys of that next step then begin with the id of its feature, because the keys of a step are made of its number.
5. The outcome rests on the last check of the kept state, not on another run of it, as long as it comes from the same entry of
   the run and no file has changed since; otherwise all checks run again.

**What is stored.** `projects.summary.growth` (type `ProjectGrowth`, functions in `growth.js`) holds the features with
state, statements, tests, files and who wrote them, what was `tried`, `suggestions`, `unmet` wishes and the digests of
locked tests; `summary.spec` holds the specification. It is only changed through `growth-store.js`, which reads what is stored
now and applies one change in one transaction, never from what a run remembers. A `version` goes up with every kept step; a run
that is resumed or retried after another run has made a newer one ends with `E_PROJECT_CHANGED` and changes nothing. A red
check before a step (or of the foundation) is not stored as a result, so a retry after a repair checks anew. Passwords and
keys are taken out of a wish when it arrives (`withoutSecrets`) and out of everything that is stored or written: what looks
generated, and what stands directly after a word such as "password" or "key" (`typed-secrets.js`). A password in free text
without either is not recognised. `forge.spec.json` is a copy for people and is never read back: code of
the project can write into its folder and must not decide its own result. A damaged growth is refused, never guessed.

**Moving a step in** (`steps/promotion.js`). Before the first file is moved, `growth.pending` holds the record with the digests of
the state before and after, and AutoForge's own folder holds the files that will change. After the move and the commit both are
settled in one transaction, together with everything that the project says about itself: status, known issues, what nobody
has reviewed or tried (`standing.js`). The run may never come to its end, so README and report get a line that they are older. An interruption at any point is ended by the next step, check, retry or
`forge steps`, before anything else happens: finished from the working copy, or undone and told under `tried`. A cancel does not reach into a promotion.

**Status.** `verified`: every feature is kept, no wish is unmet, the last check is green, no serious finding is open, and
the pages were tried, and no person has refused the release or still has to decide about it (`summary.releaseRefused`,
`summary.releaseOpen`: no check takes either away; a step asks again). The status is always measured on the project as it is:
a run that is entered again checks everything anew, and one that a later run has overtaken (`lastRunId`) changes nothing and
says so (`outdated`). When only features or wishes are missing the status is `unverified`, `summary.partial` says what is
missing, and the label is "Verified in part (6 of 8 features)". When only the browser was missing it is
`summary.pagesNotTried`. Open findings and files that nobody has reviewed are stored with their feature, so a later step
does not hide them.

**One step** (`stepProject`, `forge step <project> "wish"` or `--missing`; a run of kind `build` with `input.step`):
refused for a project that was built in one piece, while another run works on it, and when its checks fail as it is.
Otherwise one call (`wishToFeatures`) turns the wish into 1 to 4 features. The first is built after a person has approved
its statements (`step:statements`; a comment is a correction and is applied once); the others become suggestions. After a
failed attempt the person decides whether there is a second (`step:after-failure`). With `yes` nobody is asked. A step
that is not kept changes no file and no status; only `tried` remembers it.

**A check** (`forge check <project>`, `input.check`) runs all checks again without a model and stores the result, for
example on a computer that has a browser now. It can also take `verified` away. In a check and in a step the question which
browser there is goes to the files of the installed starter, in a folder of their own, and not to what stands in the project.

`forge steps <project>` prints all of this. A wish of the request leaves the list of unmet wishes when a step
that was started for it is kept (`forge step <project> --wish 1`, `input.step.unmet`) and is that wish beyond doubt, neither cut nor
corrected, or when a person takes it off. Otherwise it stays, names the kept feature, and the person is told how to take it off. On the command
line that only changes the list (`forge steps <project> --strike 1`); on the dashboard ("Not needed", `input.strike`) all
checks run afterwards, so that status and known problems are right again. A wish that merely mentions it changes nothing.

The request for a specification mentions build order and `needs` only when a staged stack can be chosen. Builds on other
stacks send no other request that they did not send before; `test/integration/build-in-steps.test.js` compares them with
a recording.
