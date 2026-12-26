# Growing software in stages: the smallest change to this codebase

Read against the code of 2026-12-26. Paths are relative to `/home/user/autoforge`. "Today" = the code as it is.
Claims about code come from reading it, claims about models from the kept builds. Only steps inside steps (3.2) were tried out.

## 0. The design in one page

A project on a starter that can grow is built feature by feature. **A stage is today's build, applied to one feature**:
plan, tests first, files with gates, all checks of the whole project, repair rounds, review. The functions that do this
stay; they get (a) a run context whose step keys and cache salts have a prefix, and (b) a build environment that says
which files belong to this stage (`env.own`). The stage itself is one durable step that contains the steps of its
work, so a finished stage is one row to read on resume. A stage that is not green is undone and tried once more with a new
plan; then it is reported as missing. `forge extend` runs the same loop on an existing project.

Three facts from the code and the runs decide the shape:

1. **Shared files are where weak models fail.** In the baseline (`live/base-projects/candle-shop`) `src/chat.js` and
   `src/orders.js`, written minutes apart, both create a table `visitors` with different columns (`orders.js` with
   `IF NOT EXISTS`, so it silently loses); `chat.js` calls `notify('owner', text)`, `orders.js` calls `notify(text)`.
   `src/app.js` had to satisfy three test files at once and its first answer was cut off. With stages the second
   module is written with the real table in view, and `src/app.js` is no longer written by a model.
2. **Everything was green before a stage began, so whatever fails now was caused by the stage.** That is mechanically certain
   (P1) and gives the repair rule: a stage repairs only its own files. A working file of an earlier stage is never rewritten.
3. **Migrations are identified by their position and checksum** (`template/lib/migrations.js`, `countDone`). Feature
   modules therefore need a number that only grows, and the SQL of a finished feature must never change. Fact 2 gives this for free.

What I changed in the direction that was proposed: a failed stage is tried twice; the review happens in the stage and not at
the end; "verified in part" is a label on status `unverified`, not a new status; the test of a page is written after
its HTML; each acceptance statement must have a test that carries its number; pages are linked by the foundation.

## 1. The one rule that decides the path

`stack.grows === true` (manifest field `"grows": true`, only in `starters/node-web-service`) → stages, also for one feature.
Everything else (`node-web`, `node-cli`, `static-site`, `forge-capability`, other starters) → today's path, line for line.
No counting of features, no guess about size. Builds that end verified today use `node-web` and `node-cli` and do not change.
Small sign-up sites on the starter do change; five of six such builds ended unverified, so there is nothing to protect.

## 2. Data shapes

```ts
// types.d.ts
interface SpecFeature { …; needs?: string[] }        // ids of features whose code or data this one uses
interface BuildInput  { …; extend?: { project: string; missing?: boolean } }  // missing: only build what is missing
interface BuildOutput { …; partial?: { built: number; of: number } }
interface ProjectSummary { …; growth?: { built: number; of: number; missing: { id: string; title: string; why: string }[] } }

// stages.js: result of the step "s<number>.<attempt>:stage"
interface StageRecord {
  id: string; number: number; attempt: 1 | 2; ok: boolean; why: string;      // why: '' when ok
  files: PlanFile[];                                   // plan of the stage, with test files that cover.js added
  written: { path: string; ok: boolean; problems: string[] }[]; units: { path: string; ok: boolean; detail: string }[];
  verify: VerifyResult | null; repair: { rounds: number; reverted: number };
  review: Awaited<ReturnType<typeof reviewProject>> | null;
  incidents: Incident[]; notes: string[]; problems: string[];                // problems: changes that could not be undone
  cleared: Record<string, string>; unjudged: Record<string, string>;         // see BuildEnv
}

// forge.spec.json in the project: { spec, plan } stay as they are (plan.files = files of all built features), plus
interface GrowthFile {
  version: 1;
  foundation: Record<string, string>;                  // digestsOf(scaffolded files)
  features: Record<string, { state: 'built' | 'missing'; number: number | null; files: string[]; why: string;
                             open: string[] /* titles of serious findings nobody resolved */; notReviewed: string }>;
}

// BuildEnv (generate.js), all optional; absent on today's path
own?: Set<string>;      // files of this stage: the only ones written, repaired, measured and reviewed
map?: string;           // what exists in the project (section 5)
browser?: boolean;      // the builder itself found a browser on this computer

// starter.json: "grows": true, "specRules": string (max 1500 characters), "describe": ["lib/describe.js"]
// Stack: grows?: boolean, specRules?: string, describe?: string[]
```

Feature schema in `specSchema`: add `needs: { type: 'array', items: { type: 'string' } }`, not required.
`forge.spec.json` is read back only by `extend`; it is validated with `schema-validate.js` first.

## 3. The flow

### 3.1 New file `src/builder/stages.js` (about 260 lines)

```js
export const MAX_ATTEMPTS = 2;      // of a stage
export const MAX_STAGE_FILES = 8;   // planned files, tests included

/** Stable order: a feature after those it needs. Needs that are unknown or form a circle are dropped with a log line. */
export function buildOrder(features) {}

/** @returns {Promise<StageRecord[]>} the last attempt of every feature, in build order */
export async function growProject(ctx, base, todo, done, options) {
  for (const feature of buildOrder(todo)) {
    const lacking = (feature.needs ?? []).filter((id) => !isBuilt(id));
    if (lacking.length > 0) { records.push(skipped(feature, `it needs ${lacking.join(', ')}, which is missing`)); continue; }
    let failed;                                                          // why attempt 1 was undone
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const key = `s${number}.${attempt}:`;
      const own = withSalt(withKeys(ctx, key), key);
      const record = await ctx.step(`${key}stage`, () => runStage(own, base, feature, { number, attempt, failed }));
      const problem = await ctx.step(`${key}close`, () => closeStage(base, record));
      …; if (record.ok || problem) break; failed = record.why;
    }
  }
}
```

`number` = highest number among built features + 1. A number that an undone stage used is free again (its SQL never left
the build); a number of a delivered feature is never reused.

`runStage(ctx, base, feature, …)`, every line an inner step with the prefixed context:

| step key (after the prefix) | what | reused |
|---|---|---|
| `map` | run `lib/describe.js`, make the text of section 5 | new, code only |
| `start` | `takeSafePoint(dir, [], …)` → commit of the green state | `checkpoints.js` as is |
| `plan` | `writePlan(ctx, stageSpec, stack, { maxFiles: 8, failed, stage })` | extended |
| `gate:plan` | only with `gates.plan`: approval of this stage's plan | `approvalGate` |
| `gen:*`, `unit-check:*`, `unit:*` | `buildUnits(ctx, env)` | one filter |
| `verify:initial` | `verifyProject(env)`: the whole project, all tests | extended |
| `repair:*`, `cover:*`, `fitted:*` | `repairProject(ctx, env, first, { maxRounds: options.maxRepairRounds })` | target rule |
| `review:*` | only when green: `reviewProject(...)` with the setting `maxReviewRounds` | file filter |
| `verify:end` | only when the review kept a change | as is |

`stageSpec = { ...spec, features: [feature] }`: the model, the judge and the reviewer see one feature, so nobody reports the
later ones as missing. `env = { ...base, spec: stageSpec, plan: { ...plan, files: [...doneFiles, ...plan.files] }, own, map,
notice: newNoticeMemory(), opinions: undefined, known: scaffolded + done + planned }`.

`runStage` catches exactly two errors and turns them into a record with `ok: false`: a path that cannot be written
(`isPathError`, today's `PATH_ERRORS`) and `LlmInvalidOutputError` (no valid plan after three attempts). It calls `rethrowIfControl` first.
All other errors fail the run as today.

**Green** (`isGreen(verify)`, in `verify.js`): no failure, and every check passed, except that the check `pages in a browser` may be
skipped (section 7). Findings of the review do not undo a stage: they are a model's opinion, not a measurement. They keep the
project from "verified" exactly as today.

`closeStage`: ok → write `forge.spec.json`, `checkpoint(dir, 'F3 Orders')`. Not ok → `returnToSafePoint` with the start commit and
`files: { every file of record.files: null }`, so undoing also works without git; then write `forge.spec.json` with `missing` and `why`.
The record is stored before the undo, and the undo can be repeated, so an interruption between the two is harmless.

`why` of a failed stage = titles of the first 5 failures, max 1500 characters. It goes into attempt 2 through the parameter
`limits.failed`, which `writePlan` already has.

### 3.2 Steps inside a step

`engine.step` holds no transaction while `fn` runs, stores the result only at the end, and rethrows suspend and cancel signals without
marking the step failed. So an outer step may contain inner ones: when the quota ends in `s3.1:repair:2:rewrite`, the run suspends,
`s3.1:stage` stays `running`, and on resume it is entered again and reads its finished inner steps. When `s3.1:stage` is `done`
its inner steps are never looked at again. Tried with a small script against the real engine (`nested-step.mjs` beside this file): suspended in the second inner step, resumed, the first inner step ran once. It is the first nested use, so it gets an engine test (T1). `retryRun` deletes only steps
that are not done, which is right for both levels.

**Rule for budgets: no loop may read a counter from outside the steps** (the ledger `llm_calls`, the clock). On resume the loop is
replayed; a counter that has grown since would end it earlier than the first time, and the code on disk would no longer match
the replay. That is why there is no "at most N model calls per stage": the bound follows from the counts below.

### 3.3 Unique keys and unique answers

- `withKeys` (`replan.js`, exists, private) → export. A file written in both attempts of stage 3 has the keys
  `s3.1:gen:src/x.js` and `s3.2:gen:src/x.js`; each repair round and review step gets the same prefix.
- The answer cache would give attempt 2 the answers of attempt 1, because its key is prompt + salt. Split `withRunCache` into
  `withSalt(ctx, scope)` and a caller with today's scope; `withSalt` composes, so the stage adds its prefix.
- `writePlan`, `reviewProject` etc. take `ctx.services.llm`; `env.llm` must be set from the stage's context: `llm: ctx.services.llm`.
- `currentPlan`/`guard` stay on today's path only. Stages have attempts instead.
- `lessonsGiven` reads all steps of a run and looks at `result.given`; prefixed keys do not matter to it.

### 3.4 `pipeline.js`

`buildFromScratch` is cut into three functions; the text of the middle one moves without a change:

1. `prepare` = today up to `ctx.setProject` (request, research, lessons, spec, gate, stack, project).
2. `buildAtOnce` (today: plan … review) or `buildInStages`. Both return
   `{ env, files, units, verify, repair, review, incidents, notes, problems, records? }`.
   `buildInStages`: step `scaffold` (as today, `plan.files = []`), step `browser`, `growProject`, then an `env` for the end with the full
   spec limited to built features, all built files, `own: undefined`, the merged `cleared`/`unjudged`, a new notice memory.
3. `finish` = today from `askAboutSpecialCases` / `verify:final` to `package`.

`mergeReviews(records)`: issues and `fixed` joined, `verdicts` added, `unseen` = union plus all sources of a stage whose review abstained,
`abstained` only when all did. The existing code for `notReviewed` and `openFindings` then works unchanged.

Status in `finish`, one more condition: `missing.length === 0`. Status stays `verified | unverified`.

## 4. Changes to existing functions

| function | change |
|---|---|
| `scratch.validatePlan(plan, spec, stack, limits)` | `limits.stage = { existing: string[], number: string }`. `provided` = scaffolded + existing ("already exists"); `dependsOn` may name existing files; required files only those that do not exist yet; plus the growth rules below. Without `stage`: as today. `spec` is `stageSpec`, so the coverage rules need no change |
| `scratch.writePlan` | passes `limits.stage`; uses `stagePlanMessages` when set; sets `covers = [feature.id]` itself |
| `scratch.buildUnits` | `order = orderFiles(env.plan).filter((f) => !env.own \|\| env.own.has(f.path))`; `byPath` stays the whole plan. The two filters `kind === 'source'` become `isSubject(f)` = source, or `public/**/*.js` |
| `scratch.settleUnit`, `checkUnit` | none |
| `generate.js` | `isSubject`; `gateFile`: a test file in a growing stack must contain `startTestService(` (a problem: three attempts, then it stays); `findSuspicions` with `own` looks for special cases only in own sources |
| `repair.pickRepairTargets` | files outside `env.own` are never targets. No target left but failures exist → the stage's sources that are not under `public/`, else its page scripts, at most `max` |
| `repair.isWorse` | `lasting` also holds the check `acceptance` |
| `repair.rewriteFile`, `adjudicate.rewriteTest` | `subjects` filter: `isSubject` |
| `verify.verifyProject` | checks `acceptance` and `pages in a browser` (sections 6, 7); smoke failures name the own server sources when `own` is set (today: required `.js` files, which would now be `public/main.js`); `implicated` = deps that are `isSubject` or `.html`, pages before modules; `tests-notice` runs when `isGreen` |
| `tests-notice.measuredFiles` | only `own`, when set. The end check measures all (at most 15 files, 4 minutes, as today) |
| `cover.coverUntestedFiles` | also `env.own?.add(test.path)` |
| `review.reviewProject`, `review-request.askReviewer` | with `own`: files and fix targets are the own ones; the others are only named |
| `prompts.js` | `stagePlanMessages`; `c.map` replaces the file list in `<project_files>`; numbered criteria for test files; new sections in `SECTION_NAMES` |
| `replan.js`, `run-cache.js` | exports `withKeys`, `isPathError`; `withSalt` |
| `report.js` | section "Features", label, README (section 8) |

Unchanged: the engine, `generateFile`, `rewriteFile`'s logic, `findings.js`, `fitted*.js`, `foundation.js`, `checkpoints.js`,
`learn.js` (called once at the end with the incidents of all records), all blueprint code.

### 4.1 Growth rules of a plan (all mechanical)

`NN` = number with two digits.
1. Exactly one new file matches `src/features/NN-[a-z0-9-]+.js`, and no other new file is in `src/features/`. More modules may be in `src/`.
2. The feature module has the export `feature`.
3. At least one test depends on the feature module.
4. Every planned `public/**/*.html` has a test that depends on it and on a planned `public/**/*.js`.
5. At most 8 files; no file above 180 planned lines (today's message, other number).

### 4.2 Why the page test comes right without a new mechanism

`buildUnits` writes a test directly before the last of its subjects. A page test that depends on
`src/features/03-orders.js`, `public/orders.html`, `public/orders.js` belongs to `public/orders.js` once page scripts are subjects. So the order is: route
test → module → **HTML → page test (sees the real HTML and module through `dependencyContext`) → script (sees the page test)**.
The ids agree because the test copies them from a file that exists; the test is still written before the behaviour it tests. The unit check
then runs the page test, and `settleUnit` repairs the script, which is the file most likely at fault. For this the page test must depend on the script,
and the script on the HTML and the module; `stagePlanMessages` shows exactly this in its example.

### 4.3 `stagePlanMessages`

System text as today. User text: the feature with numbered criteria, summary of the product, `<stack_rules>`, `<what_exists>` (the map), required files
that are missing, problems of the last plan, then the format as today, the five rules above, and this example (names only):

```
src/features/03-orders.js   source  exports ["feature", "orderByCode(db, code) → order or undefined"]  dependsOn ["src/features/01-customers.js"]
test/03-orders.test.js      test    dependsOn ["src/features/03-orders.js"]
public/orders.html          asset   dependsOn ["src/features/03-orders.js"]
public/orders.js            asset   dependsOn ["public/orders.html", "src/features/03-orders.js"]
test/03-orders.page.test.js test    dependsOn ["src/features/03-orders.js", "public/orders.html", "public/orders.js"]
```
"Everything in <what_exists> is finished. Never plan these files. Use their tables, routes and exports under exactly these names. Where the
specification names something differently, what exists counts."

## 5. The map of what exists

`lib/describe.js` of the starter (about 60 lines, protected) starts the service on an empty temporary folder with the test hooks and prints JSON:
`{ routes: [{method, pattern, admin}], tables: [{name, columns}], pages: [{address, title, ids}] }`. Routes come from `router.list()`,
tables from `sqlite_schema` + `pragma_table_info` without `lib_*`, ids from `readTags`. It is measured on a running service, not read with patterns.
`src/builder/map.js` (about 80 lines) runs it with `runCommand` (20 s) and adds `exportSurface` of each own file:

```
MODULES
src/features/01-customers.js: Customers. exports: feature ; export function findOrAddCustomer(db, { name, phone }, now)
TABLES (SQLite; exactly these columns)
customers(id, name, phone, created_at)
ROUTES
POST /api/orders   GET /api/orders/:code   owner: GET /api/admin/orders
PAGES
/orders.html "Order" ids: form, message
```
`MAP_CHARS = 6000`. When it is longer, ids of pages go first, then purposes; tables, routes and exports are never cut. If `describe` fails the
map has only modules, with a warning in the log. The map is given to the planner and to every file and test request of the stage.

## 6. New check `acceptance`

`src/builder/acceptance.js` (about 40 lines). Criteria are numbered by position: `F3.1`, `F3.2`. For every feature in `env.spec.features` of a growing
stack each number must begin the name of a test in `test/*.test.js` (`testNames` of `adjudicate.js`, exists). Missing → one failure with `ownFault: true` on the
first own test file, listing the criteria. The repair loop then has that test file extended (`rewriteKeepingTests` keeps the others).

It measures only that a test claims the criterion, not that the test is good. It closes the hole of the sixth pottery build: its
only test was rewritten to call functions, and nothing noticed that no route and no page was tested. It is certain (P1), one
rule (P4), and the report can show for each criterion the test that stands for it.

## 7. Browser

What I need from the engineer's helper in `lib/`: `findBrowser()` returning a path or null; `openPage(t, site, address, { owner })` with
`fill(name, text)`, `click(text)`, `text(selector)`, `isVisible(selector)`, `waitForText(text)`; messages of page errors in the form
`public/orders.js:12: …`, because `verify.linesByFile` turns exactly this into repair targets; and one fixed skip reason.

A model could write that skip reason into its own test. So the test does not decide (P3): step `browser` runs `findBrowser()` of the
delivered starter, before any model wrote anything, and stores `env.browser`. `runNodeTests(dir, files, { browser })` accepts skips with that reason only when `browser` is
false; otherwise a skip is a failure as today. Without a browser `verifyProject` adds the check `pages in a browser` as
skipped. A skipped check is no pass, so such a project ends "not verified: its pages were not opened, because no browser is
installed", stages still go on, and `forge doctor` names the missing browser.

## 8. Changes to the starter

1. **`template/src/app.js` is delivered** (protected, about 60 lines), removed from `requiredFiles`. It imports `src/features/*.js` sorted by name,
   checks the shape of `feature` with messages that say what to write, joins the migrations in that order, calls
   `createService({ …, admin: true })`, then `feature.routes(service, env)` for each, and adds `GET /api/site`. With no features it starts.
   `createApp` becomes async; `server.js` and `startTestService` already await it.
2. **The contract of a feature:**
   ```js
   export const feature = {
     migrations: [ORDERS_SQL],                                     // only new SQL; to change an older table: ALTER TABLE here
     routes({ router, db, limiter, now }, env) { … },
     pages: [{ address: '/orders.html', title: 'Order' }, { address: '/admin-orders.html', title: 'Orders', owner: true }],
     widgets: ['/chat-widget.js'],                                 // scripts that run on every page
   };
   ```
3. **`template/public/lib/site.js`** (about 70 lines): every page loads it. It fills `<nav id="site-nav">` from `/api/site` (owner's pages only for the signed-in owner), loads
   the widgets, and exports `ownerReady()`, which shows the sign-in form until the owner is signed in and then removes it. So a later feature
   gets its link, and a chat its place on every page, without anybody rewriting `index.html`; and the sign-in form that stayed visible in the sixth build is
   written once, by us.
   Trap: `site.js` loads scripts whose names are known only at run time. `readIds` in `page-scripts.js` treats that as "ids are open" and would stop checking the ids
   of **every** page. `FOUNDATION_SCRIPT` must become a list with `lib/api.js` and `lib/site.js`.
4. `project-pages.test.js`: every page loads `/lib/site.js` and has `#site-nav`; every address in `pages` and `widgets` exists.
5. `lib/describe.js`; `starter.json`: `grows`, `describe`, `specRules`.
6. `CONVENTIONS.md`: the paragraph YOU WRITE and the example use `src/features/01-entries.js`; names of tests begin with the number of the criterion. It has 8480 of
   10 710 allowed characters and 106 of 106 lines, so the example's `app.js` part makes room.
7. `example/`: `src/appointments.js` + `src/app.js` → `src/features/01-appointments.js`.

`specRules` (shown with the stack in `describeStacks`, so also before the choice):
"The software grows feature by feature in the order you list. F1 holds the main page. A feature that others use comes before them: customers
before orders, sending of messages before everything that sends one. Each feature adds at most two pages and has 2 to 5 criteria. `needs` lists the features it uses.
Sign-in, limits, CSRF and security headers exist: no feature and no criterion about them. Owner's pages show a form when nobody is signed in;
nothing redirects. A criterion says what a person does on a page or sends to an address, and what they see."
The baseline's specification asks for a redirect to a login page and for a check of its own export archive; both are impossible on this foundation.

## 9. When a stage fails; status and report

- Attempt 1 not green → undone, attempt 2 with a new plan and the reasons. Attempt 2 not green → undone, `missing`, next feature.
- A feature whose `needs` are missing is not tried. `needs` is a model's guess, but it only postpones work, is reported, and
  `forge extend <project> --missing` builds it later.
- If the first feature is missing, the next stage must plan the main page, because required files are asked for until they exist.
- An undo that fails stops all further stages; the project is unverified with the reason, as today.
- Nothing built → status `unverified`, reason "no feature could be built".

Label (one function `partialLabel`, next to `notReviewedLabel`): **"Verified in part: 6 of 8 features"**, only when the end check is ok, no serious finding is open, nothing is
left undone, and at least one feature is built. The stored status is `unverified`: everything that acts on "verified" (installing, workflows) stays on the
safe side without being changed, and no table changes. README, report, `outcome.js` and `ui/views/project.js` show the label from `summary.growth`.

Report, new section after "Checks":
```
## Features
| Feature | State | Attempts | Criteria and their tests |
| F3 Orders | built | 2 | F3.1 a visitor orders … ; F3.2 a wrong code … |
| F7 WhatsApp replies | missing: not tried, it needs F6 | – | – |
```
and "Add what is missing with: forge extend candle-shop --missing".

## 10. Adding to an existing project

`forge extend <project> "what to add"` · `forge extend <project> --missing` · `POST /api/runs { kind: 'build', input: { request, extend: { project } } }` ·
a button "Add something" on the project page. One run at a time per project: a live run → `ConflictError` (as in DELETE).

`extendProject(ctx, input, options)` in `pipeline.js`:
1. `extend:start`: read and validate `forge.spec.json`. No `growth` → "This project was built in one piece and cannot be extended." Compare the foundation on disk
   with `growth.foundation`; a difference → refuse and name the files. `originals` = the installed starter's files (`restoreFoundation` already uses only those whose digest fits).
2. `extend:before`: commit, then `verifyProject`; not green → refuse with the failures. The repair rule rests on "green before".
3. `extend:spec`: one call, role `plan`, shown the product's summary, the features that exist, the map, `specRules` and the wish; returns 1 to 4 features
   `{ title, description, acceptance, needs }`. The program gives the ids. With `--missing` there is no call.
4. `growProject` with the missing features and then the new ones, and `finish` with the existing project row.

Open findings of older features are kept in `growth.features[id].open` and still block "verified". The project is worked on in its own folder; `data/` is
ignored by git and by every step. `POST /api/projects/:id/start` and `forge run-project` refuse while a run on the project is live.

Free allowance over days needs nothing new: the run sleeps in the middle of a stage and goes on; finished features stay finished.

## 11. Limits and tests

| Limit | Number | Where counted |
|---|---|---|
| attempts of a stage | 2 | loop in `growProject` |
| files of a stage | 8 | `validatePlan` |
| repair rounds | setting `maxRepairRounds` (6) per attempt | `repairProject`, unchanged |
| review rounds, verdicts, opinions | 2, 6, 3 per attempt (today: per build) | unchanged code, new memory |
| tests-notice | 15 files, 4 min per attempt and again at the end | unchanged |
| map | 6000 characters | `map.js` |
| new features of one `extend` | 4 | schema |

New fixture `test/fixtures/starters/tiny-grow` (a small `src/app.js` that loads features, `describe.js`, one foundation test); scripted model as in `build-fixtures.js`.
New files `test/integration/build-stages.test.js`, `build-extend.test.js`, unit tests for `buildOrder`, `validatePlan` with a stage, `acceptance`, `map`.

- T1 engine: a step with inner steps suspends in the second inner one; resumed, the first ran once and the outer result is right. Other side: an inner error fails both.
- T2 two features → verified, two commits, module 02 was requested with the real columns of table 1 in the prompt. Other side: a stack without `grows` sends the same requests as before.
- T3 stage 2 breaks a test of stage 1: only files of stage 2 are requested again. Other side: a failure of its own page repairs that page.
- T4 stage 2 fails twice: its files are gone, stage 1 is byte for byte as before, stage 3 without `needs` is built, one that needs it is not asked for; label "2 of 4". Other side: attempt 2 succeeds → verified, and its requests differ from those of attempt 1 (salt).
- T5 quota ends inside repair round 1 of stage 2: resumed, no request is sent twice. Extend the window test of `build-honest-projects.test.js`.
- T6 the same undo with git absent. Other side: with git.
- T7 a criterion without a test → the test file is extended, → verified. Other side: all numbered → no extra request.
- T8 a test with the fixed skip reason while a browser exists fails. Other side: without a browser the stage is kept and the project is not verified.
- T9 extend adds F3 as `03-`, a database made by the old version still opens. Other side: a changed foundation file, a red project and a live run are refused.
- T10 a plan with a file that exists, a second feature module, or a page without a test is refused with the reason. Other side: the example plan passes.
- T11 starter: a widget appears on every page, ids are still checked with `site.js` loaded, `ownerReady()` hides the form after signing in. Other side: a wrong id is still reported.

Existing tests that must change: `starter-web-service.test.js` (conventions example is written as `FILE src/app.js`, example folder, `requiredFiles`, list of what exists),
`build-starters.test.js` last test (real starter: plan per stage, feature module, numbered tests), `build-honest-verification.test.js` and `tests-notice.test.js` (they copy the example and name
`src/app.js`), `starters.test.js` (new manifest fields). All builds on `node-web` and `tiny-web` must pass **unchanged**; that is the proof for section 1.

## 12. Model calls for the business website, 8 features

Measured: the pottery builds needed 27 to 38 calls for 7 to 12 files (five kept reports), repairs included.

| Step | good stage | usual | 
|---|---|---|
| plan | 1 | 1.5 |
| files (6: module, route test, HTML, script, page test, sometimes style or owner's page) | 6 | 8 |
| settling units | 0 | 4 |
| repair rounds | 0 | 4 |
| review, fixes, confirmation | 1 | 3 |
| **one attempt** | **8** | **about 20** |

8 stages: at best 8 × 8 + 2 = 66; usual 8 × 20 = 160, and with a second attempt for 3 of 8 about **220**. If every stage uses both attempts, about 320. These are
estimates; the share of stages that need a second attempt is a guess until the first real build. The plan and review roles take about 1 to 3 calls each per stage, so a good model with 20 requests
a day covers roughly one build in one to two days, while the always available model writes the code.
Order of work in calls: a stage is lost with at most one stage's calls, today with the whole build.

## 13. Order of implementation

1. Engine test T1; `withKeys`, `withSalt`, `isPathError`, `isGreen` (no behaviour change).
2. Cut `buildFromScratch` into three; all existing tests green.
3. Starter: `app.js`, `site.js`, `describe.js`, conventions, example, its tests.
4. `stages.js`, `map.js`, `acceptance.js`, `own` in the table of section 4; fixture and T2–T8, T10.
5. Report, label, CLI output, dashboard. 6. `extend` with T9. 7. A real build with the weakest model, used in a browser.

After step 4 a real build of the pottery site is the first honest measurement: it must be better than one in six.

## 14. Risks

1. **A stage passes and is still wrong.** Tests come from the same weak model. Numbered criteria, page tests in a browser and the review reduce this; they do not end it.
2. **Weak specification.** Everything follows from it; the baseline's had impossible criteria. `specRules` is text, and text is not a guarantee. `--gate spec` lets the person read it.
3. **Never rewriting older files** means a page cannot be enriched later (an "order" button inside the catalogue). Links and widgets cover the demonstration, not every wish.
4. **A latent defect in a finished feature** that only a later one shows cannot be repaired by the later stage. It fails twice and is reported with the reason.
5. A criterion that cannot be tested costs a feature or gets an empty test. The review sees the test.
6. Time: each round runs all tests (about 7 s for the foundation today, plus page tests). `tests` has a limit of 240 s for all of them; with 8 features this must be measured.
7. Steps inside steps are new for this engine; T1 comes first for that reason.
8. The answers of a stage record are larger than today's step results (verify output, findings); expected below 100 kB each, not measured.

## 15. Not decided

- Whether `forge demo` builds from scratch by default. Recommendation: add `forge demo --written` now and make it the default when a real build has ended verified; until then say plainly that the default is a template. The same holds for `auto`, which still prefers the blueprint when it matches.
- Whether WhatsApp transport belongs into the foundation. The router already gives handlers `rawBody` for the signature of a webhook. Recommendation: let the model write it as a feature first, tested against a local server whose address comes from `env`; add it to the foundation only if real builds fail there, and then say so in the report.
- Whether other stacks should grow. The mechanism is not web-specific, but each needs a loader for its features and a `describe`.
- Whether to keep the code of an undone stage for the person to read. Today's design deletes it and keeps the reason.
