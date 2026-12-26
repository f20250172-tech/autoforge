# Steps: the interfaces between the parts

Three engineers build the second wave in parallel. These shapes are fixed, so that each can work against them.
`DECISIONS.md` says what must hold; this page says who provides what.

## Part A: the step engine, `src/builder/steps/`

```js
// src/builder/steps/index.js
export const LIMITS = Object.freeze({
  statements: 4, files: 8, newFiles: 7, changedFiles: 3, lines: 180, attempts: 2, planTries: 3, mapChars: 6000,
});

/**
 * @typedef {{ id: string, title: string, description: string, statements: string[], needs?: string[] }} StepFeature
 *   id such as "F3"; statements in order, their ids are "F3.1", "F3.2", …
 *
 * @typedef {{ id: string, text: string, test: string | null, alreadyTrue?: boolean }} StatementResult
 *   test: "test/03-orders.test.js" or null when no test stands for it
 *
 * @typedef {object} KeptFeature          what is stored about a feature that is in the project
 * @property {string} id
 * @property {number} number             3 → files named 03-…
 * @property {string} title
 * @property {string} description
 * @property {StatementResult[]} statements
 * @property {{ added: string[], changed: string[] }} files
 * @property {string[]} [open]           blocking findings that a person accepted
 *
 * @typedef {object} StepBase            what every step of one project shares
 * @property {{ id: string, dir: string, name: string, slug: string }} project
 * @property {import('../../types.js').Spec} spec     the whole specification (title, summary, stack …)
 * @property {import('../stacks.js').Stack} stack
 * @property {KeptFeature[]} kept        features in the project now, in order of number
 * @property {Record<string, string>} locks   path → digest of every locked test
 * @property {string | null | undefined} browser   as `findProjectBrowser` returned it
 * @property {unknown} lessons           as `prepare` of pipeline.js made them
 * @property {string[]} credentials
 * @property {string[]} doubtful
 *
 * @typedef {object} StepRecord
 * @property {string} id
 * @property {number} number
 * @property {string} title
 * @property {string} description
 * @property {StatementResult[]} statements
 * @property {'kept' | 'not kept'} state
 * @property {number} attempts           1 or 2
 * @property {string} [why]              for "not kept": plain words, at most 1500 characters
 * @property {Array<{ statement?: string, title: string, detail: string }>} [failures]  first 5 of the last attempt
 * @property {{ added: string[], changed: string[] }} files
 * @property {Record<string, string>} [locks]   for "kept": digests of this step's tests, to be merged into base.locks
 * @property {string} [commit]
 * @property {string} [lastFailedDir]    where the attempt that failed can be read
 * @property {import('../../types.js').VerifyResult} [verify]   of the kept state, the whole project
 * @property {unknown} [review]          as reviewProject returns it
 * @property {unknown[]} incidents
 * @property {string[]} notes           also what tests of the foundation could not try (`VerifyResult.told`)
 * @property {string[]} problems
 * @property {boolean} [pagesNotTried]
 * @property {Array<{ path: string, lines: number, model: string }>} wrote   every file a model wrote in the kept state
 */

/**
 * Builds one step in working copies and moves it into the project when it is green. Never throws because a step
 * failed: it returns the record. It throws what fails a run today (control signals, a broken installation).
 * @param {RunContext} ctx
 * @param {StepBase} base
 * @param {StepFeature} feature
 * @param {{ number: number, maxRepairRounds: number, maxReviewRounds: number, planGate?: boolean,
 *   promotion?: PromotionStore,
 *   afterFailedAttempt?: (failed: StepRecord) => Promise<'again' | 'stop'> }} options
 * @returns {Promise<StepRecord>}
 */
export async function runStep(ctx, base, feature, options) {}

/**
 * All checks on the project as it is, without changing it (run in a temporary copy, locked tests restored there).
 * @param {RunContext} ctx @param {StepBase} base @returns {Promise<import('../../types.js').VerifyResult>}
 */
export async function checkProject(ctx, base) {}

/** @param {KeptFeature[]} kept @returns {number} the highest number + 1 */
export function nextNumber(kept) {}
```

Durable step keys of one step: `s<number>.<attempt>:stage` (outer, contains the inner ones; its first, `open`, clears
working copies that are older than 7 days), `s<number>.<attempt>:promote` and `s<number>.<attempt>:close`. `checkProject` uses the key `check:<n>` given by its
caller's context.

`describeProject(ctx, base)` returns what the project has as the text a model is shown (at most
`LIMITS.mapChars`); Part B gives it to the call that turns a wish into a feature.

What the engine remembers about a project between steps is in `<data>/work/kept/<slug>/`: the texts of the locked
tests (`tests/`, also given to the checks as `env.step.lockStore`), the record of what every route answered at the
last green check (`record/`), and special cases that were judged (`judged.json`). The last attempt that failed is
in `<data>/work/last-failed/<slug>/`. Beside a working copy `<run>/s<n>.<a>/` lie `….record`, `….tmp` (the temporary folder of
everything that runs in the attempt) and `….outside.json` (what was written outside the copy, `steps/outside.js`). A file of
the project is put back only when what stands there is certainly the step's own doing; it is kept as it was found in
`<data>/work/put-back/<run>.s<n>.<a>/`, without a time limit, until the person deletes it. All of this goes when the project's
files are deleted.

`WRITTEN_BY_FORGE` and `isWrittenByForge(path)` in `src/builder/projects.js` are the one list of the files that AutoForge writes into
a project: `README.md`, `FORGE_REPORT.md` and `forge.spec.json` in its root.

**The record and the map.** With `TEST_RECORD=<folder>` the starter's `lib/testing.js` writes one line for each answer of a route:
`{ method, pattern, status, fields, takes?, page? }`. The folder is made for each run of the tests, under a random name in the
builder's temporary folder, and read and deleted right after it (`openRecord` in `check-reach.js`); `….record` is written from it at
the end of all checks (`storeRecord`). `fields` and `takes` are texts of names, such as `{ dates: [{ dateLabel }] }`;
`takes` is there only for a request that was answered with 200 to 399 and brought fields, in its body or its address.
`lib/describe.js <folder>` prints for each route `{ method, pattern, admin, takes, answer }`, the fullest of each, and `map.js`
shows `owner: PUT /api/admin/dates takes { dates: [{ dateLabel, capacity }] } → { saved }`. A project whose foundation is older has
no `takes`; its routes are shown without. When the map is too long, ids, titles and the list of tests go, never this.

**Promotion** (`steps/promotion.js`). `options.promotion` is how the caller remembers it; each call is one transaction:

```js
{
  isDone(record) {},     // this run has stored the step as kept already: nothing is moved again
  announce({ name, record, opened, accepted, judged, checked? }) {},   // `checked`: what the checks said, in short; before the first file is moved → growth.pending; may refuse by throwing
  withdraw() {},         // a file could not be written or the promotion was refused, and everything was put back
  settle(record) {},     // moved and committed → the feature is kept with its locks, growth.pending is gone, and status, known
                         // issues and the like are those of the project with it (`standing.js`), in the same transaction
}
```

Until it is settled, the previous content of every file that changes is in `<data>/work/kept/<slug>/before/`. A promotion
that was interrupted is ended by `finishPromotion(paths, project, pending)`: completed when the files are in place or the
working copy is still what was accepted, otherwise undone. A file that a person has changed since is never touched. The
signal of a cancel is not passed into a promotion. Without `options.promotion` (tests) it works as before, without a record.

Part A does not touch `pipeline.js`, `report.js`, `projects.js`, the command line, the API or the dashboard.

Part A is built by two engineers.

**A1, the attempt** (`steps/index.js`, `workcopy.js`, `map.js`, `plan.js`, `prompts.js`, `attempt.js`, `locks.js`;
in `scratch.js` everything but `writeSpec`; `generate.js`): working copy, map, plan, writing the files in order,
the attempt as a durable step, promotion, locks, the record. It sets `env.step` for everything that runs in an
attempt:

```js
/**
 * @typedef {object} StepContext           env.step
 * @property {StepFeature} feature
 * @property {number} number
 * @property {string} projectDir          the real project (the state before the step); env.projectDir is the copy
 * @property {KeptFeature[]} kept
 * @property {Record<string, string>} locks
 * @property {string | null} recordDir    folder for the test record (TEST_RECORD) of the last check, or null
 */
// src/builder/steps/locks.js
export function restoreLocks(env) {}       // puts every locked test in env.projectDir back to its locked content
export function digestOf(text) {}          // the digest used for locks, the same as for foundation files
```

**A2, the checks** (`steps/checks.js`; `verify.js`, `repair.js`, `review.js`, `review-request.js`,
`tests-notice.js`, `cover.js`, `test-run.js`, `gates.js`, `adjudicate.js`): what is measured in an attempt.
`verifyProject` calls `restoreLocks(env)` and `stepChecks(env)` when `env.step` is set.

```js
// src/builder/steps/checks.js
export const STATEMENT_IMPORTS = ['node:test', 'node:assert/strict', 'node:crypto', '../lib/testing.js',
  '../lib/browser-testing.js', '../src/app.js'];
export function statementIds(feature) {}                       // ['F3.1', 'F3.2']
export function isStatementTest(path) {}                       // test/NN-name.test.js or test/NN-name.page.test.js
/** Gate for a statement test that a model wrote: imports, one top-level test per statement id, and the structure
 *  (`structureProblems` in `check-structure.js`: no catch, no check that may be left out). Sentences for the model.
 *  `acceptance` asks it again. */
export function statementTestProblems(text, { path, feature }) {}   // → string[]
/** acceptance, sql and reach. `answers`: the record of this run, read before anything else could write into it.
 *  @returns {Promise<{ checks: CheckResult[], failures: Failure[], notes: string[] }>} */
export async function stepChecks(env, { testsPassed, answers }) {}
/** Runs the step's statement tests on the state before the step. @returns {Promise<{ passing: string[], all: boolean }>} */
export async function testsThatPassBefore(env) {}
/** The one file to rewrite for this failure: the feature module for a failed request or a server error, the page
 *  script for a failed page step; undefined when the failure names no file of the step. */
export function repairTarget(env, failure) {}
/** For comparing two rounds: the number of failing tests and failed checks. */
export function failingCount(verify) {}
```

```js
// src/builder/steps/check-statements.js: the check `statements`, made by verifyProject at the end, when all else is green
// States: hollow (`hollowRoutes` of `check-off.js`: the routes answer 200 with {}) and no scripts (its page scripts are empty).
// A test of requests must fail in the first, one of a page in either. `failures[].files` is the test file.
export async function checkStatements(env, all) {}             // → { check, failures, notes }
// src/builder/verify.js: the browser that the builder had found did not start in the tests, two times in a row
export const lacksBrowserStart = (verify) => {};               // a failure of the check "pages in a browser" with no files
```

`runNodeTests` returns `failed: Array<{ file, name }>` (top-level tests that ran to their end and failed), `overdue: string[]` (files that
were stopped because one of their tests did not end) and `told: string[]`: what tests in `test/foundation/` wrote as a diagnostic
`NOTE: …`, at most 10 of 400 characters. `verifyProject` puts these into `VerifyResult.told` and `notes`, the engine into
`StepRecord.notes`, Part B into `steps[].notes` of the output.

It also returns `noBrowserStart: string | null` (what the browser printed, or that the path of the temporary folder is
too long). It is recognised by the reason with which the starter's `openBrowser` skips the test: `NO_BROWSER_REASON` followed by
` that starts. …`, or `<program> is installed, but it cannot start: the path of the temporary folder is too long for it …`. A
change of these words has to be made on both sides; `test/unit/builder/browser.test.js` compares them.

A1 calls `statementTestProblems` when a statement test is written (through the existing gates), `testsThatPassBefore`
after the files are written, and reads the checks through `verifyProject`. A2's repair loop uses `env.own`
(`BuildEnv.own`, exists) and `env.step`.

## Part B: the person's step, the full build, status and report

Part B calls `runStep` and `checkProject`. So that it can be built and tested before Part A is finished, the two
functions are **injected**: `buildInSteps(ctx, prepared, options, engine = { runStep, checkProject })` and
`stepProject(ctx, input, options, engine = …)`. Tests of Part B pass an engine of their own.

Run input (kind `build`, beside today's input):

```js
{ step: { project: '<project id>', wish?: string, missing?: boolean, unmet?: number, yes?: boolean } }   // forge step
{ check: { project: '<project id>' } }                                                   // forge check
{ strike: { project: '<project id>', unmet: number, quote?: string } }                   // "I do not need this wish", then a check
```

`unmet` is a place in `growth.unmet`, from 0 (the command line counts from 1). The step is then started for that wish and
its quote is the wish; when `wish` is given as well it must be that quote, so that a list that has changed is noticed. The
same holds for `quote` of `strike`. Both are compared with passwords masked, because the input of a run holds them masked.
Whoever creates a run from what a person typed calls `withoutSecrets(text)` (`wish.js`) first: the input and the title of a
run are stored for good. Whoever stores a person's answer to a question of a step calls `answerWithoutSecrets(run, answer)`.

Stored, in `projects.summary` and as a readable copy in `forge.spec.json` under `growth`:

```js
growth: {
  features: [{ id, number?, title, description, statements: [{ id, text, test, alreadyTrue? }], needs?,
               state: 'kept' | 'missing' | 'skipped', attempts, why?, files?,        // all features asked for, in order
               run?,                                                                 // the run that moved it in
               wish?, wrote?, open?, notReviewed?: { files, why } }],                // who asked, who wrote, what is open
  tried: [{ at, wish, title, statements: [text], why, lastFailedDir?, run? }],       // steps that were not kept, newest last, at most 20
  suggestions: [{ title, description, statements: [text] }],                         // what a too large wish was cut into, not built
  unmet: [{ quote, why }],                                                           // wishes of the request that the specification dropped
  uncompared?: [quote],                                                              // named as missing in words that the request has not; at most 5
  notCompared?: why,                                                                 // nobody has compared the request with the features
  locks: { '<path>': '<digest>' },
  version?: number, versionBy?: '<run id>',                                          // see below; absent means 0
  pending?: { run, name, record, opened, accepted, judged, wish, later,              // a step that is being moved in
              quote?, stays?,                                                        // the entry of unmet that it fulfils, or that stays
              checked?, release? },                                                  // what the checks said; its run asks about the release
}
```

An entry of `unmet` leaves the list with a kept step only as `quote`. When the wish was cut or corrected (`whyWishStays` in `wish.js`) it is
`stays`, and its `why` then names the kept feature.

Growth is written only by `changeGrowth(services, id, change, { since, known, addToSpec, by, standing })` of `growth-store.js`: it reads what is
stored now, applies one change and stores it, in one transaction. `by` is the run whose state this is from now on
(`projects.lastRunId`), `standing(project, growth)` returns the status and the parts of the summary that go with the change
(`standingWithStep` in `standing.js`); both count only when something changes. `version` goes up with every change of what is in the
project (a kept step, a settled promotion). A run notes the version when it begins (`step:project`; a whole build begins
with 0). On every entry and before every write `assertUnchanged` compares: when another run has made a newer version, the
run ends with `E_PROJECT_CHANGED` and changes nothing. `versionBy` is what lets a run go on after its own kept steps.
`settlePending(services, id)` ends an interrupted promotion; call it only when no other run on the project is live.

`summary.releaseRefused: { at, comment }`: a person said no to the release. A check keeps it; a step without `yes` asks again.
`summary.releaseOpen: { run }`: a step is in the project and nobody has answered its run's question about the release yet. The status is
`unverified`; a check keeps it; that run asks when it goes on, and so does the next kept step without `yes`.

Keys of a run on a project: `check:0` is the check at its beginning. What it said counts only in the same entry of the run and while the
files are the same; otherwise all checks run again as `check:entry-<n>` (`<n>`: the entry of the run). From the second entry on the
outcome is stored as `package:entry-<n>` instead of `package`.

Output of a build (`BuildOutput`) gains `growth?: { kept: number, of: number }`, `reviewGap`, `releaseRefused`, `releaseOpen`,
`struck?: { quote }` and `outdated?: true` (another run has stored the state of the project since: this one changed nothing, `status` is what
is stored, and `verify` is null), and keeps `status`. `steps[]` has `declined` (the person said no to the statements), `notes?: string[]` (what
the tests of the foundation could not try) and `wishStays?: { quote, why }` (the wish that it was started for is still on the list).
Label (one function beside `notReviewedLabel`): `Verified in part (6 of 8 features)`.

People are asked through `ctx.human` (kinds `approval` and `choice` exist):

- `step:statements` approval: title "Add this to <project>?", body the feature with its numbered statements in plain
  words; a comment is a correction and is applied once, then asked again as `step:statements:2`.
- `gate:release` approval: as in every build, and after a kept step also when a person had refused the release before.
- `step:after-failure` (with `missing`: `step:after-failure:<feature>`) choice: "Try again", "Stop"; body: the statement that failed, what was expected, what came,
  and where the attempt can be read.

## Part C: API, dashboard, documents

- `POST /api/projects/:id/steps` body `{ wish } | { missing: true } | { unmet, quote? }` → creates the run above (`yes` is
  never set by the dashboard: the person answers in the inbox). 409 when a run on that project is live. The same holds for
  `POST /api/runs/:id/retry`; there the engine itself refuses (`E_CONFLICT` with `details.runId`).
- `POST /api/projects/:id/steps/strike` body `{ unmet, quote? }` → creates the run `{ strike: { project, unmet, quote } }`.
- `POST /api/projects/:id/check` → creates the check run.
- `GET /api/projects/:id` already returns `summary`; the project page shows `summary.growth`: a table of features
  (state, statements with their tests), "Tried, not added", suggestions with a button that starts each as a step, a
  field "What should be added?" with a button, and the labels `Verified in part (…)` and
  `Checks passed, pages not tried in a browser` and `Checks passed, release not decided` (`summary.releaseOpen`). `growth.uncompared` stands
  below the wishes without buttons.
- The page of a run (`ui/run-outcome.js`) names for one that is cancelled, failed or waits the features with `run === run.id` and the known
  issues of the project, with "Check again"; for a kept step `notes` and, while it is on the list, `wishStays` with "Not needed"; for
  `outdated` that another run has stored the state since.
