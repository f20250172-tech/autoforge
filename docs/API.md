# Dashboard HTTP API

The local dashboard (`ui/`) and any script talk to the AutoForge daemon through this API. It is served by
`src/server` on `http://127.0.0.1:4317` by default (setting `server`).

## Conventions

- JSON in, JSON out (`Content-Type: application/json`). Bodies are limited to 1 MB (`413` beyond that). Properties
  a route does not know are refused with `400` and a message that names the allowed ones.
- Errors: HTTP status + `{ "error": { "code": "E_…", "message": "…", "details": { … } } }` (the shape of
  `ForgeError.toJSON()`): 400 validation, 401 not signed in, 403 forbidden origin/host, 404 not found (also a wrong
  method on a known path), 409 conflict, 413 body too large, 500 unexpected, 502 a web page or model answered with
  an error, 503 no model is available right now. Stack traces never leave the server.
- Shapes named in `CapitalCase` are the TypeScript types in `src/types.d.ts`.
- Timestamps are epoch milliseconds.

## Access control

The dashboard can start builds and run generated code, so every request is authenticated even on loopback.

- On start the server prints the sign-in link `http://127.0.0.1:4317/?token=<token>`. It can be used any number of
  times, so treat it like a password. The token is stored in `<home>/dashboard.token` (file mode 0600) and stays the
  same across restarts.
- Opening the link starts a session: the server creates a random session id, sends it as the cookie `forge_session`
  (HttpOnly, SameSite=Strict, Max-Age 30 days) and redirects to `/`. The cookie never contains the token. The database
  holds only a hash of the id. A session ends 30 days after its last use; the cookie is renewed while it is used.
- API requests need that cookie or `Authorization: Bearer <token>`; otherwise `401`. A session id is not accepted as
  a Bearer token, nor the token as a cookie.
- `POST /api/session/logout` → `{ ok: true }` ends the session of the request, including its open event streams in
  other tabs, and deletes the cookie. Other browsers stay signed in, and the sign-in link goes on working. With a Bearer
  token there is no session to end, and nothing happens. Without either, the answer is `401`.
- To end all sessions at once and make the old link useless, delete `<home>/dashboard.token` and restart AutoForge.
- The `Host` header must be `127.0.0.1`, `localhost` or `[::1]` (any port) unless the host is listed in the
  setting `server.allowedHosts`; otherwise `403`. This blocks DNS-rebinding.
- Requests that change state (anything but GET/HEAD) must not carry an `Origin` header from another origin; `403`
  otherwise. There are no CORS headers.
- `/hooks/*` is the only route without the session check (it has its own secret, see Workflows).
- The dashboard lives at `127.0.0.1` only: a page opened as `http://localhost:<port>/…` is redirected there. Built
  projects are started under `http://localhost:<port>` instead. Browsers share cookies between all ports of one
  host name, so the two names keep a built project from receiving the dashboard's session cookie in normal use.
- **What remains:** the separation by name is not a wall. A program on the same computer that the signed-in browser
  visits under `127.0.0.1` receives the session cookie, for example a built project that redirects the browser from
  `localhost` to `127.0.0.1`. It can then use the session, with full access to the dashboard, until the session expires
  or is ended. It does not learn the token. If you suspect this, sign out or delete the token file as described above.

## Endpoints

### Status

| Method + path | Response |
|---|---|
| `GET /api/status` | `{ version, node, home, scheduler: SchedulerStatus, llm: RouterStatus, counts: { runs: Record<RunStatus, number>, projects, humanPending, backlogPending } }` |
| `GET /api/stream` | Server-sent events: `run.status` `{ runId, status }`, `run.event` (a `RunEvent`), `run.progress` `{ runId, progress }`, `human.requested` `{ taskId, runId, title, kind }`, `human.answered` `{ taskId, runId }`; a comment line every 20 s as heartbeat |

### Providers and routes

| Method + path | Body → response |
|---|---|
| `GET /api/providers` | → `{ providers: Array<ProviderConfig & { hasKey: boolean, keyHint: string }>, presets: ProviderPreset[], routes: RoutesByRole }` (keys are never returned; the values of `options.headers` read `••••`) |
| `POST /api/providers` | `{ preset?, id?, label?, baseUrl?, apiKey?, options?, enabled? }` → `{ provider, test: ProviderTest }` — saves (insert or update; a header value of `••••` keeps the stored one), tests the connection and the models, stores discovered models, and adjusts the routes as described below |
| `POST /api/providers/:id/test` | → `ProviderTest`; stores discovered models and adjusts the routes as described below |
| `DELETE /api/providers/:id` | → `{ ok: true }` (also removes its routes) |
| `PUT /api/routes` | `{ routes: RoutesByRole }` → `{ routes }` (every route must name an existing provider) |

`ProviderTest` is `{ ok, detail, models, latencyMs, probe }`. `ok` is about the connection and the key. `probe` is null
when the connection failed or the provider is switched off, otherwise `{ answered, summary, models: Array<{ model,
state, text }>, keyProblem }`: up to six models that would be used got one tiny request each, one after another and
with at most 20 seconds for each, so these two requests can take two minutes. `state` is `answers`, `gone`,
`missing` (not installed on a local server), `no_allowance`, `busy`, `slow` or `failed`; `text` is one line for a person. The requests count against the allowance
of the provider, and fewer are made when a daily limit leaves less. `keyProblem` is set when no model answered and the
key was refused with 401 for two models, or for the only one that could be judged; then `ok` is false. A 401 next to an
answer means that the key may not use that model (`no_allowance`). When no model answers for another reason, `ok` stays true, `answered` is
false and `summary` says so.

In a chain that was chosen automatically, models that answer are put first, and `gone` and `missing` ones are left out. A
chain chosen by a person keeps every model and its order. A model that answers does not rest any longer. Roles that have
no model yet get the provider's models.
FreeLLMAPI gets one request, for its model `auto`.

In `RouterStatus.routes`, a route that is not used at the moment has a `note`: `{ state, until, text }`. `state` is
`gone_once` (the provider said that it does not offer the model and is asked once more after 10 minutes), `gone` (it said
so again; the model rests for 24 hours), `missing` (not installed on a local server; asked again after a minute),
`resting` (any other pause; the text names a used-up daily allowance and the model that does the work meanwhile) or
`disabled` (two different requests were refused with 401 or 403; asked again about once an hour, and at once by a test
or a change); `until` is null for `disabled`, and `text` is a sentence for a person. `lastError` holds the provider's words. `modelGone: true` marks `gone`.
A test in which the model answers ends every rest.

### Settings

| Method + path | Body → response |
|---|---|
| `GET /api/settings` | → `{ settings: Record<key, value>, defaults: Record<key, value> }` for the keys `server`, `production`, `builder.defaults`, `safety`, `research`, `llm.defaults` |
| `PUT /api/settings/:key` | `{ value }` → `{ key, value }` (only the keys above; the value is validated and merged over the defaults) |

### Secrets

Secrets that workflows refer to by name, such as the `secretRef` of a webhook. Keys of model providers (`llm.…`) are not
part of this; they are changed together with the provider.

| Method + path | Body → response |
|---|---|
| `GET /api/secrets` | → `{ secrets: Array<{ name, hint, updatedAt }> }` (values are never returned) |
| `PUT /api/secrets/:name` | `{ value }` → `{ secrets }` |
| `DELETE /api/secrets/:name` | → `{ secrets }` |

### Runs

| Method + path | Body → response |
|---|---|
| `GET /api/runs?status=a,b&kind=&projectId=&limit=&offset=` | → `{ runs: Run[] }` newest first |
| `POST /api/runs` | `{ kind: "build" \| "research", title?, input, priority?, ignoreWindow? }` → `{ run }`. `build`: `input` is a `BuildInput`. `research`: `{ question, depth?, size?, collection?, urls? }`, see *Research base*. A missing title is derived from the input. |
| `GET /api/runs/:id` | → `{ run, steps: Array<{ key, status, attempt, startedAt, finishedAt }>, humanTasks: HumanTask[], children: Run[], project: Project \| null }` |
| `GET /api/runs/:id/events?after=<eventId>&limit=` | → `{ events: RunEvent[] }` oldest first (default limit 500) |
| `POST /api/runs/:id/cancel` \| `pause` \| `resume` \| `retry` | → `{ run }`. `409` when the state of the run does not allow it. `retry` also: `409` with `details.runId` while another run works on the same project |

### Human tasks (approvals, inputs, choices)

| Method + path | Body → response |
|---|---|
| `GET /api/human-tasks?status=pending` | → `{ tasks: Array<HumanTask & { runTitle: string }> }` |
| `POST /api/human-tasks/:id/answer` | `{ answer }` → `{ task }` — `approval`: `{ approved: boolean, comment? }`; `choice`: `{ value, comment? }`; `input`: an object matching the task's schema. Passwords and keys in the comment on a question of a step are stored masked |

### Projects

| Method + path | Body → response |
|---|---|
| `GET /api/projects` | → `{ projects: Array<Project & { running: { port, url } \| null }> }` (archived projects are left out; they can still be read by id) |
| `GET /api/projects/:id` | → `{ project, files: string[], process: { running, port?, url?, startedAt?, recentOutput? }, runs: Run[], questions: Array<{ id, title, status }> }` (`questions`: everything that the run which works on the project now has asked, answered or not; empty when none does; `files`: project-relative paths, at most 2 000; the same files are left out as in the download) |
| `GET /api/projects/:id/file?path=` | → `{ path, content, truncated }` (text files, at most 400 kB; `400` for binary files and paths outside the project) |
| `POST /api/projects/:id/start` | → `{ port, url, pid }` (`409` with the project's own message when it cannot start) |
| `POST /api/projects/:id/stop` | → `{ ok: true }` |
| `GET /api/projects/:id/download` | → `application/zip` attachment of the project directory without `node_modules`, `.git`, the top-level `data` folder, databases (`*.db`, `*.db3`, `*.sqlite`, `*.sqlite3` with their `-wal`, `-shm` and `-journal` files, and every file with the SQLite header) and settings files (every name that begins with `.env`, except templates such as `.env.example`, `.env.sample` and `.env.template`; `.npmrc`). The answer does not say what was left out; `404` when the files are gone |
| `POST /api/projects/:id/incorporate` | `{ replace? }` → `{ capability: CapabilityRecord }` — installs a project that has a `capability.json` through the validation pipeline. `409` when a capability of that name came from another project, from a folder or with AutoForge; the message names both and says how to replace it; with `replace: true` it is replaced. Workflows of the capability that start by themselves are saved switched off (listed in `validation.checks`, name `automatic workflows`) |
| `POST /api/projects/:id/steps` | `{ wish?: string, missing?: boolean, unmet?: number, quote?: string }` → `{ run }` — adds to a project that was built in steps (`summary.growth` exists): exactly one of `wish` (what should be added, 1 to 2 000 characters after trimming), `missing: true` (build the features that are missing or were skipped) and `unmet` (build a wish of the request that is in no feature: its place in `growth.unmet`, from 0). `quote` may stand next to `unmet`: the words that the person saw at that place; `409` when others are there now, or none. The run has the kind `build` and the input `{ step: { project, wish?, missing?, unmet? } }` (next to `unmet`, `wish` holds the words of that wish; passwords and keys are masked); it asks its questions as human tasks. `400` names the field, `404` when the project or its files are gone, `409` when a run on the project is not finished (`details.runId`), when it was built in one piece, when nothing is missing, or when it was deleted |
| `POST /api/projects/:id/steps/strike` | `{ unmet: number, quote?: string }` → `{ run }` — takes a wish of the request off `growth.unmet`, because the person does not need it; `unmet` and `quote` as above. The run has the kind `build` and the input `{ strike: { project, unmet, quote } }`. It calls no model, runs all checks like `check` below, stores status, `summary` and known issues anew, and its output has `struck: { quote }`. `400`, `404` and `409` as above |
| `POST /api/projects/:id/check` | no body → `{ run }` — runs all checks again on a project that was built in steps, and stores the result. The run has the kind `build` and the input `{ check: { project } }`. `404` and `409` as above |
| `DELETE /api/projects/:id?files=1` | → `{ ok: true, filesDeleted, dir, message }` — stops the project and archives it. With `files=1` it also deletes the directory, unless that lies outside AutoForge's project folders. `filesDeleted` is true only when deletion was asked for and the directory is gone, `dir` is its path, and `message` says in a sentence what happened to the files. What the steps kept about the project and its runs goes with its files |

`project.summary.growth` exists for projects that were built in steps: `features` (all that were asked for, in order, with
`state` `kept`, `missing` or `skipped`, `why`, and `statements` with the `test` that stands for each), `tried` (steps that
were not kept, newest last), `suggestions` (what a wish that was too large was cut into), `unmet` (wishes of the request that were not built, with their
`quote` and `why`) and `uncompared` (what the reviewing model named as missing in words that are not in the request; it counts for nothing).
A kept feature names the `run` that moved it in, also when that run was cancelled or failed afterwards. An entry of `unmet` stays after its step
was kept when the wish was cut or corrected; its `why` then names the kept feature. `project.summary.partial` is set when
every check passed and only features or wishes are missing; it says which, and the dashboard shows "Verified in part".
`project.summary.releaseRefused` (`{ at, comment }`) is set while a person's no to the release stands; the project is then
`unverified`, whatever the checks say. `project.summary.releaseOpen` (`{ run }`) is set while nobody has answered that question; the project is
`unverified`, and the dashboard shows "Checks passed, release not decided" when nothing else is wrong.

The output of a run on such a project has `status`, `verify` and, for steps, `steps`: `{ id?, title, state: "kept" | "not kept", statements, why?,
declined?, lastFailedDir?, notes?, wishStays? }`. `notes` says what the tests of the foundation could not try, `wishStays` (`{ quote, why }`) that the
wish it was started for is still in `unmet`. `outdated: true` means that another run has stored the state of the project since: this one changed
nothing, `status` is what is stored, and `verify` is null.

### Workflows

| Method + path | Body → response |
|---|---|
| `GET /api/workflows` | → `{ workflows: WorkflowRecord[], upcoming: Array<{ workflowId, name, at, cron }> }` |
| `POST /api/workflows` | `{ definition: WorkflowDefinition, enabled? }` → `{ workflow }` (validation errors → `400` with `details.errors`; an id that exists → `409`, use `PUT`; without `enabled`, a workflow with a schedule, webhook or event trigger is saved switched off) |
| `POST /api/workflows/generate` | `{ description }` → `{ definition, notes }` (written by a model, validated, **not saved**) |
| `PUT /api/workflows/:id` | `{ definition?, enabled? }` → `{ workflow }` |
| `DELETE /api/workflows/:id` | → `{ ok: true }` |
| `POST /api/workflows/:id/run` | `{ input? }` → `{ run }` |
| `POST /hooks/:workflowId/<path>` | any JSON → `202 { runId }` — webhook trigger; when the trigger has a `secretRef`, the header `X-Forge-Secret` must match, otherwise `401` |

A workflow whose webhook has no `secretRef` cannot be switched on when it contains a `shell`, `tool`, `agent`, `build` or
`workflow` step (`400`; it can be saved switched off). Store the secret first, see Secrets.

### Capabilities and blueprints

| Method + path | Response |
|---|---|
| `GET /api/capabilities` | `{ capabilities: Array<CapabilityRecord & { rollbackTo: string \| null }>, tools: Array<{ name, description, risk, source }>, blueprints: Array<{ name, version, title, description, source }> }` |
| `POST /api/capabilities/:name/enable` \| `disable` \| `rollback` | `{ capability }` |
| `DELETE /api/capabilities/:name` | `{ ok: true }` |

Files that a new build of the same version replaced are kept as version `x.y.z+n` (the last three), so `rollback` can
bring them back. The first `rollback` after a capability was replaced by one of another origin returns to the version that
was in use then (`origin.replacedVersion`); otherwise `rollback` goes to the next lower version. `rollbackTo` of the
version in use says which one it will be (null: there is none; it is null for all other versions). The answer of
`rollback` holds the version that is in use now, with its workflows on or off as they were. What stays off, and changes to
workflows that are not kept, are named in `validation.checks`, name `automatic workflows`.

### Research base

| Method + path | Body → response |
|---|---|
| `GET /api/research/search?q=&collection=&limit=` | → `{ hits: KbHit[] }` |
| `GET /api/research/sources?limit=&offset=` | → `{ sources: KbSource[], stats }` |
| `POST /api/research/sources` | `{ url }` or `{ title, text, collection? }` → `{ source }` |
| `DELETE /api/research/sources/:id` | → `{ ok: true }` |
| `GET /api/research/notes` | → `{ notes: KbNote[] }` |
| `POST /api/research/ask` | `{ question, depth?, size?, collection?, urls? }` → `{ run }` (a research run; its output has `answerMd` and `citations`) |
| `GET /api/research/runs/:id` | → `{ run, progress: Progress \| null }`. `404` when it is no research run |
| `GET /api/research/tools` | → `{ webEnabled, sources: SourceState[] }`: where a deep research searches |
| `POST /api/research/tools/:id/wake` | → `{ source: SourceState }`: ends the rest of a source. `409` when its requests of the day are used up |

`depth` is `quick`, `standard` or `deep`. Only a deep research has a `size`: `small`, `medium` (when it is left out) or
`large`, with at most 15, 40 or 100 questions to the language model. `size` with another depth is refused with `400`.

The output of a deep research also has `size` and `report`: `points` (what had to be found; `state` is `filled`, `thin`
for not certain, or `empty`), `open` (the points that were not found), `claims`, `sources`, `modelCalls` and `models`.
Its `citations` also hold `quote`, `date`, `kind` and `tool`. `pages` are all pages whose text the run had in its hands,
also those that the report does not use: `url`, `sourceId` (the text in the research base), `tool` and `readAt`.

`Progress` is `{ pagesRead, points: { asked, found } | null, calls: { used, most } }`; it is null for the other depths, and
`points` is null until the plan stands. A point counts as found when a page says something about it. The check
that follows can still refuse that, so the number in the report can be smaller.

`SourceState` (`src/research/deep/source-states.js`) is one source: `id`, `title`, `role`, `does`, `hosts`, `from`
(`built` by AutoForge, `added` by a person, `own` part of AutoForge), `state` (`ready` or `resting`), `restUntil`, `why`,
`canWake`, `callsToday`, `perDay`, `calls`, `results`, `claims`, `lastOkAt` and `lastError`. A source rests after three
failures in a row, after "too many requests", and when it has used up its requests of the day. Only the last of these
cannot be ended by `wake`. `/api/research/sources` is something else: the texts of the research base.

### Backlog (continuous production)

| Method + path | Body → response |
|---|---|
| `GET /api/backlog` | → `{ items: BacklogItem[] }` |
| `POST /api/backlog` | `{ title?, request, mode?, priority? }` → `{ item }` (a build request that the scheduler starts when it is idle inside a production window) |
| `PATCH /api/backlog/:id` | `{ title?, priority?, status?: "pending" \| "skipped" }` → `{ item }` (`409` for a new `status` while its run is going) |
| `DELETE /api/backlog/:id` | → `{ ok: true }` |

An item of a roadmap also has `roadmap: { name, key, attempts, maxAttempts, notBefore }`.

### Roadmaps (tools that AutoForge builds for itself)

A roadmap is a folder `roadmaps/<name>/` of the installation. Its items are built through the backlog, one after the
other. An item is done when its tool is installed and in use, whatever its run says; until then it is tried again after
a pause, up to `maxAttempts` times.

| Method + path | Body → response |
|---|---|
| `GET /api/roadmaps` | → `{ roadmaps: RoadmapStatus[] }` (empty when the installation has none) |
| `GET /api/roadmaps/:name` | → `{ roadmap: RoadmapStatus }` |
| `POST /api/roadmaps/:name/start` | → `{ roadmap }` — puts what is missing into the backlog, and back what was stopped or skipped. May be repeated: what waits, is being built or was given up stays as it is |
| `POST /api/roadmaps/:name/stop` | → `{ roadmap }` — takes the waiting items out; a build that is going goes on |
| `POST /api/roadmaps/:name/items/:key/retry` | → `{ roadmap }` — the attempts of one item start anew and it waits no longer (`409` while it is being built or when it is installed) |

`state` of an item is `not started`, `waiting` (from `notBefore` on, when that is set), `building`, `installed`,
`given up` or `skipped`; `why` says in one sentence why it is not installed. There is no route that names a kit: an
ordinary build request with `kit` is refused with `400`, and one item is built at once only with
`forge roadmap build`.

### Usage

| Method + path | Response |
|---|---|
| `GET /api/usage?days=7` (1 to 366) | `{ today: { calls, okCalls, promptTokens, completionTokens }, byDay: Array<{ day: "YYYY-MM-DD", calls, okCalls, tokens }>, byModel: Array<{ model, calls, tokens }>, freellmapi: { month, requests, tokens, resetsAt } \| null }` |

### Static files

`GET /` serves `ui/index.html`; `GET /ui/<file>` serves the dashboard assets. Unknown non-API paths return the
dashboard so that links can be bookmarked.
