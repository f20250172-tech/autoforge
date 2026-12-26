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
 * @property {string[]} notes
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

Durable step keys of one step: `s<number>.1:begin`, `s<number>.<attempt>:stage` (outer, contains the inner ones),
`s<number>.<attempt>:promote` and `s<number>.<attempt>:close`. `checkProject` uses the key `check:<n>` given by its
caller's context.

`describeProject(ctx, base)` returns what the project has as the text a model is shown (at most
`LIMITS.mapChars`); Part B gives it to the call that turns a wish into a feature.

What the engine remembers about a project between steps is in `<data>/work/kept/<slug>/`: the texts of the locked
tests (`tests/`, also given to the checks as `env.step.lockStore`), the record of what every route answered at the
last green check (`record/`), and special cases that were judged (`judged.json`). The last attempt that failed is
in `<data>/work/last-failed/<slug>/`. Both go when the project's files are deleted.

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
/** Gate for a statement test that a model wrote: imports, one top-level test per statement id. Sentences for the model. */
export function statementTestProblems(text, { path, feature }) {}   // → string[]
/** acceptance, sql and reach. @returns {Promise<{ checks: CheckResult[], failures: Failure[] }>} */
export async function stepChecks(env) {}
/** Runs the step's statement tests on the state before the step. @returns {Promise<{ passing: string[], all: boolean }>} */
export async function testsThatPassBefore(env) {}
/** The one file to rewrite for this failure: the feature module for a failed request or a server error, the page
 *  script for a failed page step; undefined when the failure names no file of the step. */
export function repairTarget(env, failure) {}
/** For comparing two rounds: the number of failing tests and failed checks. */
export function failingCount(verify) {}
```

A1 calls `statementTestProblems` when a statement test is written (through the existing gates), `testsThatPassBefore`
after the files are written, and reads the checks through `verifyProject`. A2's repair loop uses `env.own`
(`BuildEnv.own`, exists) and `env.step`.

## Part B: the person's step, the full build, status and report

Part B calls `runStep` and `checkProject`. So that it can be built and tested before Part A is finished, the two
functions are **injected**: `buildInSteps(ctx, prepared, options, engine = { runStep, checkProject })` and
`stepProject(ctx, input, options, engine = …)`. Tests of Part B pass an engine of their own.

Run input (kind `build`, beside today's input):

```js
{ step: { project: '<project id>', wish?: string, missing?: boolean, yes?: boolean } }   // forge step
{ check: { project: '<project id>' } }                                                   // forge check
```

Stored, in `projects.summary` and as a readable copy in `forge.spec.json` under `growth`:

```js
growth: {
  features: [{ id, number?, title, description, statements: [{ id, text, test, alreadyTrue? }], needs?,
               state: 'kept' | 'missing' | 'skipped', attempts, why?, files? }],   // all features asked for, in order
  tried: [{ at, wish, title, statements: [text], why, lastFailedDir? }],             // steps that were not kept, newest last, at most 20
  suggestions: [{ title, description, statements: [text] }],                         // what a too large wish was cut into, not built
  unmet: [{ quote, why }],                                                           // wishes of the request that the specification dropped
  locks: { '<path>': '<digest>' },
}
```

Output of a build (`BuildOutput`) gains `growth?: { kept: number, of: number }` and keeps `status`.
Label (one function beside `notReviewedLabel`): `Verified in part (6 of 8 features)`.

People are asked through `ctx.human` (kinds `approval` and `choice` exist):

- `step:statements` approval: title "Add this to <project>?", body the feature with its numbered statements in plain
  words; a comment is a correction and is applied once, then asked again as `step:statements:2`.
- `step:after-failure` choice: "Try again", "Stop"; body: the statement that failed, what was expected, what came,
  and where the attempt can be read.

## Part C: API, dashboard, documents

- `POST /api/projects/:id/steps` body `{ wish?: string, missing?: boolean }` → creates the run above (`yes` is never
  set by the dashboard: the person answers in the inbox). 409 when a run on that project is live.
- `POST /api/projects/:id/check` → creates the check run.
- `GET /api/projects/:id` already returns `summary`; the project page shows `summary.growth`: a table of features
  (state, statements with their tests), "Tried, not added", suggestions with a button that starts each as a step, a
  field "What should be added?" with a button, and the labels `Verified in part (…)` and
  `Checks passed, pages not tried in a browser`.
