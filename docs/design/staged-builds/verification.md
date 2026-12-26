# Staged builds, verification first

AutoForge writes larger software by growing it one feature at a time. This design fixes what "verified" means on the way.

## 0. The one invariant

**The project folder only ever holds a state that passed every check that could run.** A stage is built in a working copy. It is moved into the
project folder when it is green and thrown away otherwise. All other rules follow from this one:

- Undoing a stage means deleting a folder. Nothing has to be restored file by file, and git is not needed.
- The state before a stage was green, so whatever fails in the working copy was caused by what the stage wrote.
- A build that is paused, cancelled or crashes leaves the last good project, which can be started and used.

The considered direction (stages = features, small plan against a map, tests first, loop, checkpoint, "in part", `forge extend`) is adopted.
Four things are changed: working copy instead of undo; earlier tests are locked; tests may only go the way a user goes; a new measured check
`reach` says whether the pages really use what they were built for.

### What the evidence demands

| Seen | Consequence here |
|---|---|
| Sixth build: tests called functions, never a route | rule T1: acceptance tests can import only `src/app.js` and the test helpers |
| Sixth build: a verdict replaced the only route test by a function test | T1 is a gate, so no verdict can do that; T4 |
| Sixth build: page read `me.authenticated`, the server sends `signedIn` | real answer shapes in the map (3), checks `pages` and `reach` (5) |
| Baseline, running now: `chat.js` and `orders.js` both create `visitors`, with different columns; one calls `notify(who, text)`, the other `notify(text)` | the second feature is planned when the first exists, against its real tables and signatures |
| Baseline: the specification turned WhatsApp into a log file and put the real thing under "non-goals" | the request is compared with the specification (2); what is missing is part of the status |
| Baseline: acceptance "`shop.sqlite` is excluded from the archive" | statements must be observable from outside (2) |

## 1. Which path a build takes

**One rule: a stack whose `starter.json` says `"staged": true` is built in stages; every other build runs exactly as today.** Only
`node-web-service` gets the flag. Command-line tools, `node-web`, static sites, capabilities and blueprints do not change by a byte. A small
website on the web starter is a build with two or three stages: the same rule, no size threshold.

## 2. Specification

`SpecFeature` gets `needs: string[]` (ids of earlier features). The acceptance statements get ids from their position: `F2.1` is the first
statement of F2. Limits for staged stacks: 1 to 10 features, 1 to 4 statements each.

Additions to the prompt of `build.spec`, only for staged stacks:

- Features are in build order. Each is something a visitor or the owner can use from the page to the database. Never one feature for "the
  database", "the notifications" or "the design": a notification belongs to the feature that causes it.
- Each statement says who does what and what that person then sees, or what an outside service is sent. Nothing about files, tables or code.
- An outside service that the request names is built for real. Its keys come from `env`; without a key the feature says so on the owner's page.
  It is never replaced by a log file. (The sentence "never rely on accounts or API keys" is dropped for staged stacks.)

`validateSpec` (code, `stages.js`): ids are F1..Fn in order, `needs` names earlier ids only. An error is sent back, at most 3 attempts.

**Spec check** (`build.spec-check`, role `review`): shown the request and the features; returns

```js
SPEC_CHECK_SCHEMA = { type: 'object', required: ['missing', 'statements'], properties: {
  missing:    { type: 'array', maxItems: 8,  items: { required: ['quote', 'what'], properties: { quote: string, what: string } } },
  statements: { type: 'array', maxItems: 40, items: { required: ['id', 'why'], properties: { id: string, why: string } } } } }
// missing: something the request asks for and no feature delivers. statements: only those nobody can observe from outside.
```

Code drops a `missing` entry whose `quote` (3 words or more, white space normalised) is not in the request, and unknown ids. If something is
left, the specification is written once more with it as feedback and checked once more. What is still missing is stored as `unmet`. It
stops nothing; it is shown in the approval gate, and it keeps the status from being "verified" (8). Cost: 2 calls, at most 4.

## 3. The map

Made by code before each plan and after each stage. `test/foundation/describe.js` (new, protected) runs in a child process, starts the app
through `startTestService` and prints one JSON line:

```ts
interface ProjectMap {
  files:  { path: string; exports: string[] }[];             // exportSurface() of the builder, not from the child
  tables: { name: string; sql: string }[];                    // sqlite_schema of the started service, without lib_*
  routes: { method: string; pattern: string; admin: boolean; answer: string }[]; // answer: '{ id, code, status }', '[{ … }]' or ''
  pages:  { path: string; title: string; ids: string[]; fields: string[]; scripts: string[] }[];
  calls:  { where: string; method: string; path: string; route: string }[];       // static calls of page scripts, from page-rules.js
  outside: string[];                                          // origins asked in tests, see 9
}
```

`answer` is not guessed: the test helper notes the **names of the fields** (never values) of each real successful answer (5, record). The
foundation's routes are included, so a page script is told `GET /api/admin/me -> { signedIn, csrf, expiresAt, generated }`. As text the map is
limited to 6 000 characters. When it is longer, the `answer` and `ids` of features that the current one does not `need` are left out first.

**Kept names (gate).** A rewrite of an existing file is refused when it loses a name that the map had for it: an export, a table, a route, an
element id, a form field. The refusal lists the lost names and goes back to the model like every other gate (3 attempts).

## 4. One stage

Constants in `stages.js`: `MAX_NEW_FILES = 6`, `MAX_CHANGED_FILES = 3`, together at most `MAX_STAGE_FILES = 8`, `STAGE_ATTEMPTS = 2`,
`LOOSENED_TESTS = 1`. Repair and review rounds are the existing settings, counted for each stage attempt.

Files of a feature: `src/features/NN-<name>.js` (perhaps a second one), its page and script in `public/`, `test/NN-<name>.test.js`
(requests), `test/NN-<name>.page.test.js` (browser). `NN` is given by AutoForge: the highest existing number + 1, never reused. This matters:
the foundation numbers migrations by position, so a module that is added later in the middle would keep an existing database from opening.

Step keys have the prefix `F3.1:` (feature, attempt) through `withKeys` of `replan.js`.

1. **open** (code). Skip the feature when one that it `needs` is not built. Copy the project folder (`isProjectFile`) to
   `<data>/work/<runId>/<feature>.<attempt>/` and store the digests of the copied files. From the second stage on: run all tests of the copy
   once, with `TEST_KEEP_DIR`, so that the databases they made are kept for the check `old data`. If they fail twice in a row, no stage is
   to blame: no further stage is started, and the build ends "not verified" with that reason.
2. **plan** (`build.stage-plan`, role `plan`). Shown: this feature with its statements, titles of the others, conventions, map, and why the first
   attempt failed. Returns the stage plan (4.1). At most 3 tries, validated by code.
3. **request test** (`build.test`, role `code`). Shown: statements, conventions, the planned signatures, map. Gate T1, T2.
4. **module(s)** (`build.source`, role `code`), with that test in view. Then code runs the test; a failure is left to step 9, but the answers
   that came are in the map from here on.
5. **page** (`build.source`): the HTML only.
6. **page test** (`build.test`): shown the statements, the HTML and the map, not the script. The HTML is to the script what the signatures
   are to the module, so the test is still written before the code it judges. Gate T1, T2, T3.
7. **page script and changed files** (`build.source`, one call each), with the page test, the HTML and the answer shapes in view.
8. **checks** of the whole project (5), code.
9. **repair**, the existing `repairProject` in the working copy. Only files of this stage are targets. When a failure names only earlier files,
   the targets are the stage's changed files and its module: the state before was green.
10. **review**, the existing `reviewProject`, limited to the files that the stage wrote or changed, with the stage's statements (T5).
11. **accept** (code). Green means `isGreen(verify)`: every check passed, or was skipped for the reason `NO_BROWSER`; plus no blocking finding
    and no undo problem. The tests are then run a second time: a test that passes only sometimes would be blamed on a later stage.
12. **promote** (code, one step that can be repeated). The project folder must still have the digests of step 1; otherwise a person has changed it,
    and the build stops with that message and overwrites nothing. Copy new and changed files, delete those the stage removed, compare the digests of
    both folders, commit `F3 Order tracking`, lock the stage's tests, store the state (7).

Not green: delete the working copy, start attempt 2 with a new plan that is told the reason. After attempt 2 the feature is `failed`. If the
working copy of a resumed run is gone, that attempt counts as failed.

### 4.1 Stage plan

```js
STAGE_PLAN_SCHEMA = { type: 'object', required: ['overview', 'files', 'changes'], properties: {
  overview: { type: 'string', minLength: 20 },
  files: { type: 'array', minItems: 1, maxItems: 8, items: { /* item of PLAN_SCHEMA without "covers", plus: */
    checks: { type: 'array', items: { type: 'string' } } } },   // statement ids, for test files only
  changes: { type: 'array', maxItems: 3, items: { type: 'object', required: ['path', 'what'],
    properties: { path: { type: 'string' }, what: { type: 'string', minLength: 10 } } } } } }
```

`validateStagePlan` = path and cycle rules of `validatePlan` plus:

- counts as above; a new path does not exist; a `changes` path exists, is a source file or asset, and is no foundation file and no test;
- required files of the starter that do not exist yet are in the plan (so the first stage that succeeds brings `index.html`, `main.js`, `style.css`);
- exactly one `test/NN-*.test.js`; a stage that adds or changes a page or page script also has one `test/NN-*.page.test.js`;
- every statement of the feature is in the `checks` of at least one of the two; no foreign ids;
- the feature module exports `migrations` and `addRoutes`.

`withStage(plan, stagePlan, featureId)` merges it into the project's plan (`covers: [featureId]`), so the existing functions keep working.

## 5. What is checked at the end of a stage

All existing checks on the whole project, in the working copy: `syntax`, `files`, `tests` (request tests of **every** feature and of the
foundation), `no answers fitted to tests`, `smoke`, `secrets`, `tests-notice` (in a stage only for the files it wrote or changed; at the end for
all). New ones, all without a model:

| Check | Passes when | Runs when |
|---|---|---|
| `pages` | all `*.page.test.js` pass in a browser, those of the foundation and of every feature | a browser is there; else skipped, `NO_BROWSER` |
| `acceptance` | each statement of each built feature has a top-level test whose name begins with its id, in a run that passed | `tests` passed |
| `reach` | rules R1 and R2 below | `tests` passed, and `pages` passed or was skipped |
| `old data` | the new version starts on every database that the tests of the version before have left (largest 5), and answers the probes | not in the first stage |

**Who decides that a browser is there.** AutoForge, not the project (P3). `findBrowser()` in the builder looks once per build and passes the path as
`TEST_BROWSER`. Without a browser `verifyProject` does not run `*.page.test.js` at all. So the rule "a skipped test is a failure" stays
without an exception, and a project cannot skip its page tests.

**The record.** With `TEST_RECORD` set (a file outside the project), the helper writes one line for each answer:

```ts
{ test: 'test/03-orders.page.test.js', from: 'test' | 'page', page: '/orders.html', method: 'GET', pattern: '/api/orders/:code', status: 200,
  fields: '{ code, status, note }' }      // from 'page': taken from the browser's network events, not from what a script says
{ test: '…', outside: 'https://graph.facebook.com' }
```

Only lines of the project's own tests count. The foundation's tests call every route with an empty body, which says nothing about success.

- **R1** Every route of the project was answered successfully (200 to 399) at least once.
- **R2** Every route that a page script calls was successfully asked **by a page** at least once. Calls whose address cannot be read from the
  code are left out, and so are sign-out, password change and `me` of the foundation. Not measured without a browser.

A failure of `reach` names the route, the script line and the test file, for example: `public/admin.js:84 calls GET /api/admin/signups, but in no
test did a page get an answer from it. Write the test so that it does what a person does to get there.` It has `files: [the page test]` and
`ownFault: true`, so the existing loop rewrites the test and keeps the tests in it. If the page is broken, the new test fails, and the next round
repairs the page. `isWorse` already treats this as "reveals a defect". Both sides (P2): a route that is reached never fails; one that is not
reached always does, however good the test reads.

**Foundation page test: signing in works** (new, `test/foundation/owner-pages.page.test.js`). For each page that calls an `/api/admin/` route: open
it as a stranger, take the form with exactly one visible password field, type the right password, submit. Within 5 seconds that field must be
invisible, and again after loading the page anew. No page error may occur. Message: `public/admin.html: after signing in with the right password
the sign-in form is still shown.` The page in the message makes it a repair target line by line.

## 6. Tests: how statements become checks, and who may change them

- **T1 The way of a user (gate).** A file `test/NN-*.test.js` or `*.page.test.js` may import only `node:test`, `node:assert/strict`, `node:crypto`,
  `../lib/testing.js`, `../lib/browser.js` and `../src/app.js`; no `import()`. Then a test can do nothing but send requests and use pages.
  Tests of single functions are still welcome, as `*.functions.test.js` (written by `cover.js`); they never count for `acceptance`.
- **T2 One statement, one test (gate).** Each id in the file's `checks` begins the name of exactly one top-level test: `test('F2.1 a visitor …')`.
- **T3 Pages (gate).** A page test calls `site.open(` at least once.
- **T4 Earlier tests are locked.** At promotion the digests of the stage's tests are stored. In later stages `generateFile` refuses these paths,
  `restoreFoundation` puts them back before each check, and `files` fails when one differs: the mechanism of the foundation, with a second list
  `env.locked`. A person may edit them; `forge check` and `forge extend` take a changed test as the new one and note that.
  A locked test changes in two cases only:
  1. **Its statement changed, because the person asked for it** (`forge extend`, 7).
  2. **It demands more than its statement**, for example `deepEqual` on a whole answer that now has one more field. All must hold: it fails in this
     stage; the repairing model objects; the verdict, shown the statement, says "test"; the new version keeps every test name and passes **with
     the code of the version before** as well as with the new code. The third point is a judgement, the fourth is measured: a test bent to a
     regression fails on the old code or lets nothing through that the old code did not do. At most 1 file in a stage; it is in the report.
- Tests of the running stage follow the existing rules (`adjudicate.js`), now with T1 to T3 as gates on every new version.
- **T5 Does the test check its statement?** Names prove nothing about content. The stage review gets one more task: for each statement, does its
  test fail when the statement is not true? A "no" is an ordinary finding of severity high about the test file that quotes the line with the test's
  name. Objection, verdict, fix and "is it resolved?" are the existing ones. No second machinery.

## 7. State, unfinished stages, `forge extend`, `forge check`

```ts
// types.d.ts
SpecFeature:      needs?: string[]
BuildInput:       extend?: { projectId: string; missing?: boolean }
Project.status:   … | 'partial'
ProjectSummary:   build?: BuildState; progress?: { built: number; asked: number; unmet: number }; noBrowser?: boolean
interface BuildState {
  version: 1; spec: Spec; plan: Plan;                    // plan: merged, only files that are there
  stages: StageRecord[];
  unmet: { quote: string; what: string }[];
  foundation: Record<string, string>;                    // digests, as in foundation.js
  tests: Record<string, string>;                         // digests of the locked tests
}
interface StageRecord {
  number: number; feature: string; kind: 'new' | 'change'; state: 'built' | 'failed' | 'skipped'; attempts: number;
  files: string[]; changed: string[]; tests: string[];
  reason: string;                                        // '' when built; otherwise the first two failures, or 'it needs F2'
  notReviewed: string; loosened: string[];               // tests changed under T4.2
}
```

The state lives in the database (`projects.summary`), because code of the project can write into its own folder (P3). A readable copy is
`forge.spec.json` as `{ version: 2, spec, plan, stages }`. `status` is a text column without a constraint, so no migration is needed.

**Unfinished stage.** Pause, quota, restart: the run goes on in its working copy. Cancelled or failed run: the project folder holds the last promoted
state. `buildStages` writes status, state and report after every promotion, so they are true even if the run never ends. Working copies of
runs that are finished are deleted when a run ends and when AutoForge starts.

**`forge extend <project> "request"`** (kind `build`, `input.extend`):

1. Refused when another run works on the project, or when the project has no `BuildState` ("built before AutoForge could extend projects; build it again").
2. All checks on the project as it is, no model. Red: stop with the failures and change nothing.
3. `build.extend-spec` (role `plan`), shown the statements with ids, the map and the request, returns `{ features: SpecFeature[] (0 to 5, new ids),
   changed: { id: 'F2.1', statement: string, quote: string }[] (0 to 4) }`. Code refuses a change whose `quote` is not in the new request. The spec
   check (2) runs for the new request.
4. Changed statements first: one stage of kind `change` for each feature concerned. It has the same steps, but the tests with the changed ids are
   unlocked and rewritten first; the text of every other test in that file must stay the same. Then the new features, as in 4.
5. Same end as a build. `forge extend <project> --missing` skips 3 and tries the failed and skipped features again; this is how free allowance adds up
   day by day. A project that is running gets the open point "restart it to use the new version".

**`forge check <project>`** (run kind `check`): all checks, no model call, updates status and report. Its main use: a browser was installed later.
Works for every project with a `BuildState`.

## 8. Status, report, dashboard

Decided by code in `stageStatus()`, first match wins. `final` is `verifyProject` in the project folder after the last stage.

| Condition | Status | Label |
|---|---|---|
| no feature built | `unverified` | Not verified: no feature could be built |
| a check of `final` failed, or was skipped for another reason than `NO_BROWSER` | `unverified` | Not verified |
| `pages` skipped for `NO_BROWSER` | `unverified`, `noBrowser` | Checks passed, pages not tried in a browser |
| built < asked, or `unmet` is not empty | `partial` | Verified in part (6 of 8 features) |
| otherwise | `verified` | Verified |

"In part" is a status of its own and not a remark next to `verified`: code that does not know it treats the project as not verified. The remark "not
reviewed" stays as it is and can stand next to `verified` and `partial`; it lists the stages without a review.

**Report.** After the verdict:

```
**Verified in part (6 of 8 features)** — everything that is in this project passed every check. 2 features are not in it.

| Feature | State | Its statements | Tried in a browser |
| F1 Products and orders | built | 4 of 4 checked | yes |
| F6 Replies by WhatsApp | NOT BUILT: F6.2 … (2 attempts) | - | - |
| F7 Reply history | NOT BUILT: it needs F6 | - | - |

Asked for, but not in the specification: "…quote…"
Only tried against a stand-in, never against the real service: graph.facebook.com
To go on: forge extend candle-shop --missing
```

Then, for each built feature, every statement with the name of its test. "Tests that were changed" also lists loosened ones and those with a changed
statement. The README describes only built features and has a list "Not built". A stand-in puts "try it once with your own keys" on the to-do list.

**Truth about judges.** The report of the sixth build says "decided by an independent model", but one model did everything. `Verdict` and review results
carry the model's name; if it is the one that wrote the file, the report says "decided in a separate request to the same model".

**Dashboard.** The badge uses the label, tone `warn` for `partial` and `noBrowser`. The project page shows the feature table and two buttons, "Try the
missing features again" and "Check again". Progress: `F3 of 8: Order tracking, repair 2`.

**No browser.** Said at minute 0 and not after days: the log and the first progress message say "No Chrome, Edge or Chromium was found. The project will be
built, but it cannot be called verified until its pages were tried. Install one, then: forge check <project>". `forge doctor` shows it. The build
continues, page tests are written and gated, and `pages` stays skipped. A browser that appears during the build is used from the next stage on.

## 9. The starter

The feature module is the only shape a model must learn:

```js
// src/features/02-orders.js
import { field, readFields, reply } from '../../lib/service.js';
export const migrations = [`CREATE TABLE orders (…) STRICT;`];
export function addRoutes({ router, db, limiter, now, env, log, outside }) { router.post('/api/orders', …); }
```

`src/app.js` becomes a protected file of the template: `createApp` reads `src/features/*.js` in order of name, joins their `migrations`, calls
`createService({ admin: true, … })` and each `addRoutes`. A module without the two exports is an error that names the file. Modules may import each other.

Needed from the parallel work on the browser driver:

1. `site.open(path, { asOwner? })` with `fill`, `click`, `text`, `isVisible`, `waitFor`; `waitFor` ends after 5 seconds with what is visible instead.
2. The executable is `TEST_BROWSER` when set, and then nothing is skipped; without it the driver looks itself and skips with the fixed reason (for `npm test`
   on a person's computer).
3. Every network answer of a page goes to the record with the page's address, also downloads and navigations.
4. A page error, a script blocked by the security policy or an answer 500 fails the test, unless it was started with `quiet`.
5. Its own tests that need a browser are named `*.page.test.js`.

Signing in is repeated on each owner's page and went wrong in the sixth build, so the foundation does it: `await ownerSignIn()` in `public/lib/api.js` shows
the form, signs in, removes the form and returns. The page test of section 5 stays, for pages that do it themselves.

**Outside services.** `outside(url, { method, headers, body })` sends a request (https only, 10 seconds, no redirects) and returns `{ status, json, text }`. In
tests nothing leaves the computer: `site.outside.answer('https://graph.facebook.com', ({ method, path, body }) => ({ status: 200, json: {} }))` sets a
stand-in, `site.outside.calls` lists what was sent, and a host without a stand-in is an error that says so.

## 10. The sixth real build under this design

I put its `src/`, pages and test on the current starter in a scratch copy and used the owner's page in a browser. Measured: after signing in with the right
password the field is still visible, also after loading again; the page asked only `me` and `login`; `/api/admin/me` has `signedIn, csrf, expiresAt,
generated`; the export answers 500; `node --test` of the route test fails.

| Check | Result for that project |
|---|---|
| `tests` | FAILS (exists today): `GET /api/admin/export … rows.map is not a function` |
| `pages` | FAILS: `public/admin.html: after signing in … the sign-in form is still shown` |
| gate T1 | REFUSES `test/workshops.test.js`: it imports `../src/workshops.js` and `../lib/database.js` |
| `acceptance` | FAILS: no test has the name of a statement |
| `reach` R1 | FAILS for all 5 routes: its only test sends no request |
| `reach` R2 | FAILS for `GET /api/admin/signups` (`admin.js:84`), `POST /api/admin/remove` (`:60`), and both calls of `main.js` |

The two defects are found by checks that do not depend on each other or on a model: the export by the route test, by R1 and by any test of its statement; the
sign-in by the foundation's page test, by R2 and by any page test. Without a browser the sign-in defect stays unseen, and the status then says so.

## 11. File by file

| File | Change |
|---|---|
| `src/builder/stages.js` (new) | `buildStages(ctx, input, spec, options)`: loop of section 4, `validateSpec`, `stageStatus`, constants |
| `src/builder/stage-plan.js` (new) | `STAGE_PLAN_SCHEMA`, `validateStagePlan`, `writeStagePlan`, `withStage` |
| `src/builder/stage-files.js` (new) | steps 3 to 7: order of the files, `lostNames(before, after)`, gates T1 to T3 |
| `src/builder/workcopy.js` (new) | `openCopy`, `promote`, `discard`, `treeDigest`, removal of old copies |
| `src/builder/map.js` (new) | `readMap(env)`, `mapText(map, feature)` |
| `src/builder/reach.js` (new) | `readRecord`, checks `reach` and `acceptance` |
| `src/builder/old-data.js` (new) | check `old data` |
| `src/builder/browser.js` (new) | `findBrowser()`, `NO_BROWSER` |
| `src/builder/extend.js` (new) | `extendProject`, `checkProject` (run kind `check`), `EXTEND_SPEC_SCHEMA` |
| `src/builder/spec-check.js` (new) | `SPEC_CHECK_SCHEMA`, `checkSpec` |
| `src/builder/pipeline.js` | after the specification: `if (stack.staged) return buildStages(…)`; share the ending; route `input.extend` |
| `src/builder/verify.js` | split request and page tests; call the new checks only for staged projects; `isGreen` |
| `src/builder/test-run.js` | pass `TEST_BROWSER`, `TEST_RECORD`, `TEST_KEEP_DIR`; time limit 480 s for a staged project |
| `src/builder/foundation.js` | `locked` next to `foundation` in refuse, restore and compare; it is not "foundation" for the other rules |
| `src/builder/repair.js` | `env.writable` limits targets; the fallback of step 9 |
| `src/builder/review.js`, `review-request.js` | only `env.writable` files; task T5; name of the model |
| `src/builder/adjudicate.js` | T4.2 `loosenTest`; name of the model |
| `src/builder/tests-notice.js` | option `only`; page tests run last |
| `src/builder/replan.js` | export `withKeys` |
| `src/builder/prompts.js` | messages for stage plan, spec check, extend; sections `project_map`, `feature`, `other_features` in `SECTION_NAMES` |
| `src/builder/report.js`, `starters.js`, `stacks.js`, `src/types.d.ts` | sections 7 and 8; `staged` in the starter schema |
| `src/cli/commands-build.js`, `commands-projects.js`, `outcome.js`, `doctor.js` | `extend`, `check`, labels, browser line |
| `src/server/routes-projects.js`, `ui/status.js`, `ui/views/project.js` | `POST /api/projects/:id/extend`, `POST /api/projects/:id/check`, badge, table, buttons |

## 12. Model calls, business website with 8 features

| Step | Calls |
|---|---|
| specification, spec check, perhaps both again | 2 to 4 |
| stage plan | 8 x 1.2 = 10 |
| request test, module(s), page, page test, script, changed files | 8 x 8 = 64 |
| repair (3 rounds of 1.6 calls) and verdicts | 8 x 5.3 = 42 |
| review and its fixes | 8 x 2.5 = 20 |
| second attempt for 2 of 8 stages | 2 x 17 = 34 |
| **together** | **about 175; I expect 130 to 260** |

These are estimates: the sixth build took 27 calls for one small feature set with 5 repair rounds. Roles `plan` and `review` need about 35 to 40, so the better
models (20 a day) can do that part in two days; the rest is work for the model that is always there. A sign-up website with 3 stages takes about 55 calls
instead of 27. The new checks cost no call, but roughly half a minute to a minute for each check run once there are 8 page tests.

## 13. Tests that prove it

Integration, scripted model, fixture starter `tiny-staged`, no network. A fake "browser" is not used: page parts run where one is installed.

1. Three features, all good: `verified`, three commits, numbers 01 to 03. Other side: the second never gets green: its files, tables and routes are nowhere in
   the folder (digest equal to that after stage 1), the third (no `needs`) is built, status `partial`, 2 of 3.
2. `needs`: a feature that needs the failed one is `skipped` without a single model call. Other side: with the needed one built, it is built.
3. Stage 2 breaks a test of stage 1: not promoted. Other side: stage 2 changes the same file without breaking it: promoted.
4. A model answers with a new version of a locked test: refused, file unchanged. A project test that overwrites it on disk: put back, `files` fails.
5. Loosening: `deepEqual` on a whole answer, new field: accepted, in the report. Other side: the new version fails on the old code: refused.
6. T1: a test that imports a feature module is asked for again; `*.functions.test.js` with the same import is accepted.
7. R1: a route that only ever answered 400 fails `reach`; one answer 201 passes. R2: a page that calls a route on a button nobody clicks fails; clicked, passes.
8. The sixth build as a fixture: `tests`, `pages`, `acceptance` and `reach` fail with the messages of section 10. Other side: export and sign-in
   corrected, with tests that go the user's way: all pass.
9. No browser (`findBrowser` returns null): `unverified` with `noBrowser`, page tests did not run; then `forge check` with a browser: `verified`, no model
   call. Other side: with a browser, a page test that skips itself fails.
10. Old data: a stage that edits an earlier migration, and one that adds a NOT NULL column without a default to a table with rows, fail; a new migration passes.
11. Kill the process in steps 4, 9 and 12 and resume: same result, no call paid twice, no half-promoted folder. Cancel in step 9: the folder is the last
    good state and starts.
12. The person edits a file during a stage: nothing is overwritten, the message names the file. Without an edit it is promoted.
13. Spec check: a wish that is missing twice gives `partial` with its quote. A quote that is not in the request is dropped, status `verified`.
14. Extend: a new feature on a verified project; a changed statement rewrites only its test; a change without a quote from the request is refused; a red project
    is not touched.
15. A capability, a CLI and a `node-web` build send exactly the same prompts as before (recorded).

## 14. Risks

- **The model's tests are the measure of the model's code.** T1, R1, R2, `tests-notice` and T5 make empty tests hard. A test that goes the whole way and
  asserts the wrong thing can still pass. "Verified" means "each statement has a test that passed", and the report lists them so that a person can read them.
- **Page tests may be the hardest file for a weak model.** Then many stages end as `failed`. This must be measured on the first real build.
- **`reach` may ask for tests of rare paths**, for example a button that only shows after an error. It costs rounds, never honesty.
- **Undoing a whole feature is strict.** A finding that is wrongly upheld costs a working feature. The report says which; `--missing` tries again.
- **`old data`** covers what the earlier tests stored, not what real customers will have typed.
- **The working copy** does not protect a computer from the code: tests of generated code run with the person's rights, as today.

## 15. Not decided

1. Stages for command-line tools and plain `node-web`. They have no routes and pages, so `reach` would need another meaning.
2. Whether a review by the model that wrote the code should count as a review for the status. Here it is only said in the report.
3. Whether a failed extension should leave a previously verified project "in part", or offer to drop the wish. Here: in part.
4. How WhatsApp's own rules (signature of the webhook, 24-hour window) reach the model: lesson, research, or a small tested module in the foundation.
5. Tests that depend on today's date. The second run at acceptance finds unstable tests, not those that fail next month.
