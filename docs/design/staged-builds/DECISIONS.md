# Steps: the design that is built

Three drafts (`weak-model.md`, `codebase-fit.md`, `verification.md`) were judged by two independent reviewers. This
page is what was decided. Where it is silent, `verification.md` holds for what is checked and `codebase-fit.md` for
how the present builder is reused. Where they disagree with this page, this page wins.

The owner's words: "autoforge is supposed to be able to make software not just finishing touches" and "if it can
build small code it could be helpful for me to make reliable softwares in short steps and thoroughly".

## The one invariant

**A project's folder only ever holds a state that passed every check.** A step is built in a working copy and moved
into the project only when it is green. AutoForge changes nothing in the project for a step that fails: not a file, not
its status.

Two rules keep this true when things go wrong:

- **Writing outside the working copy is noticed and told, not prevented.** The code of a step runs with the rights of the
  person. Around every run of it AutoForge compares the whole project folder (its data too), what it remembers about the
  project, and the other working copies. When code of the step has changed something there, the attempt ends at once, no
  second one starts by itself, what can be put back is put back, and the person reads which files it was. A change made
  while none of its code ran is somebody else's and says nothing about the step.
- **A promotion that is interrupted is settled before anything else happens** with the project: by the next step, check,
  retry or `forge steps`. It is completed, or undone and told under "Tried, not added". A cancel does not reach into it.

## Words

- **Step**: one feature added to a project. It has a title, a description and 1 to 4 **statements**: sentences
  about what a person does on a page or sends to an address, and what they then see. Ids: feature `F3`, statements
  `F3.1`, `F3.2`.
- **Attempt**: one try at a step in its own working copy. A step has at most 2 attempts; the second gets a new plan
  and the reasons why the first failed.
- **Kept**: the step was green and was moved into the project (promoted). **Not kept**: both attempts failed, or
  the person stopped it.
- **Staged stack**: a stack whose `starter.json` has `"staged": true`. Only `node-web-service` in this delivery.

## Numbers (each counted by code, each with a test of both sides)

| What | Number |
|---|---|
| statements of a step | 1 to 4 |
| files of a step | at most 8: at most 7 new, at most 3 changed |
| planned lines of a file | at most 180 |
| attempts of a step | 2 |
| repair rounds, review rounds | the existing settings (6, 2), per attempt |
| tries for a valid plan | 3 |
| map shown to a model | 6000 characters |
| features a wish may be cut into | 4 (the first is built, the others are kept as suggestions) |

No loop reads a counter from outside the durable steps (the ledger of model calls, the clock): a resumed run
replays the loop and must come to the same decisions.

## After the trial with the weakest free model (binding, it changes the above where it differs)

220 calls of Gemini flash-lite on 15 hand-made features (`wave1/trial-report.json` in the working notes). With the
builder's present form of the request only 5 of 9 features got page tests that check the right thing; with the final
form 6 of 6, and 19 of 20 files. Step plans: 27 of 27 valid at the first try. What made the difference is decided:

1. **7 new files, not 6** (8 in all stays). A feature with two pages is a module, two tests, two pages and two
   scripts; with 6 every such plan was refused, whatever the wording. The one step that must also bring the
   starter's required files (main page, its script, the styles) may have 8 new files: a first feature with an
   owner's page needs exactly 8.
2. **The page test is written with the finished feature module in view**, in the trial's final form
   (`prompts/FINAL-page-test.txt`), and with one more gate: it may use only members that `page`, `browser` and `site`
   have, and only ids and classes that the step's HTML has.
3. **The page-test helper** has `click(selector, text, { beside })`, `waitForTextGone(selector, text)` and
   `options(selector)`, and `waitForHidden`, `waitForVisible` and `isVisible` refuse a second argument. (Done.)
4. **Both statement tests of a step stand for every statement.** In all 27 plans both test files claimed the same
   statements. So code, not the model, sets it: the request test has one test per statement, sent as requests; when
   the step has a page test, it has one test per statement too, done on the page. `acceptance` then asks for both.
5. **The plan names the routes**: `routes: [{ method, path, takes, answers, refuses }]`, because the request test and
   the module are written in separate calls from the plan. Code adds a missing leading slash.
6. **Code corrects what it can decide**: foundation files in `changes` are dropped (the module is found by
   `src/app.js`, its link is shown by `/lib/site.js`), `dependsOn` is completed, `checks` on a file that is no test
   are removed. Each correction is logged.
7. Not every statement test can fail before the step ("is not on the page" also holds on a page without its script).
   At least one must fail there, and the check `statements` (below) looks at each of the others.

After the first real build with free models (26 December) two more were decided:

8. **The map names, for every route, the fields that it takes** as well as those it answers with, taken from requests that
   the tests sent and that were answered with 200 to 399. Names only, never values.
9. **A test first makes what it needs exist**, through the routes of the map, signed in as the owner where a route is the
   owner's. Both requests for tests say so in one sentence.

## What decides the path

- A build on a staged stack is built in steps: the features of the specification, in the order listed, each one
  step. Every other build runs exactly as before (proof: its existing tests pass unchanged).
- `forge step <project> "wish"` adds one step to a project that was built in steps and whose checks are green now.

## One attempt, in order

Everything happens in the working copy `<data>/work/<runId>/s<number>.<attempt>/`; `env.projectDir` is that folder.
The attempt is ONE outer durable step `s<N>.<A>:stage` that contains the inner steps, with prefixed keys
(`withKeys`) and its own answer cache (`withSalt`). Promotion is a separate, repeatable step `s<N>.<A>:promote`.

1. **open** (code): copy the project's files (not `data/`, not `.git`) to the working copy and store their digests.
2. **map** (code): what exists, measured on the started service: modules with exports, tables with columns, routes
   with the names of the fields that they took and answered in the tests, pages with titles and ids.
3. **plan** (model, role plan): the files of this step against the map. Validated by code, at most 3 tries.
4. **files** (model, role code, one call each, existing gates), in this order: request test, feature module, HTML,
   page test (it sees the real HTML), page script (it sees the page test), files that are changed.
5. **checks** of the whole project (code): all existing checks, plus `acceptance`, `sql`, `reach`, `statements` and the
   pages in a browser. All tests of all earlier steps run.
6. **repair** (existing loop): only files this step wrote or changed are rewritten. One target per round, chosen by
   the kind of failure: a failed request or a server error points to the feature module, a failed page step to the
   page script. Rounds are compared by the number of failing tests, not by a ratio.
7. **review** (existing, role review) of the step's files against its statements.
8. **accept** (code): green, no blocking finding, and the tests pass a second time in a row.
9. **promote** (code): the project folder still has the digests of step 1 (otherwise a person changed it: stop, say
   so, overwrite nothing); copy new and changed files; commit; lock the step's tests; store the state.

Not green: the working copy is moved to `<data>/work/last-failed/<project>/` (one per project, replaced by the next
failure) so that a person can read what was tried. Then attempt 2, or the step is "not kept". There is no attempt 2 when
the reason lies outside the step: something was written outside the working copy, a person changed the project, or the
browser that the builder had found does not start any more.

Working copies of a run that is over stay for 7 days after its end, so that a failed or cancelled run can go on where it
was; those of a run that no longer exists go at once. The next step clears them. Deleting a project with its files also
removes the working copies of its runs and everything that the steps remembered about it.

## Tests of a step

- `test/NN-name.test.js` sends requests; `test/NN-name.page.test.js` uses pages in a browser. `NN` is the step's
  number with two digits, given by AutoForge: the highest kept number + 1, never reused after promotion.
- **Statement tests may import only** `node:test`, `node:assert/strict`, `node:crypto`, `../lib/testing.js`,
  `../lib/browser-testing.js` and `../src/app.js`. So they can only do what a user can do. Other tests of functions
  may exist as `test/*.functions.test.js`; they never stand for a statement.
- **One top-level test per statement**, its name begins with the id: `test('F3.1 a visitor …', …)`.
- Check `acceptance`: every statement of every kept feature and of the running step has its test.
- At least one statement test of the step must fail on the state before the step. Tests that pass there are named
  in the report as "was already true before this step".
- **Each statement test must depend on what the software does**: it must fail on the state before the step or with the
  feature's server side switched off. See the check `statements`.
- **An assertion that failed and was caught fails a statement test**, also when the test itself passes. So does a test in
  which no assertion was seen. For all other tests both are a note.
- **The code under test cannot switch the measurement off and may not ask whether it runs under test.** Replacing a
  function of `node:assert` makes every result of that run worthless, and the module is what has to be corrected. A module
  of a step that reads whether tests run is refused when it is written, and again in the checks.
- **Locked tests**: tests of kept steps are locked by digest and restored before every check, like foundation files.
  No model changes them. (Changing an earlier statement is a person's act; not in this delivery.)

## Checks that are new

- `acceptance`: see above.
- `sql`: every fixed SQL text in the step's modules (no `${`) is prepared, never run, against a database with all
  migrations. A refusal names the real tables and columns.
- `statements`: every statement test of the step is measured in copies of the project, in up to three states, each only for
  the tests that passed in the one before:
  1. the routes of the step's feature module switched off (each answers 500, all else works);
  2. the state before the step;
  3. a service that answers everything with 500.

  Failing in state 1 or 2: the test depends on the step. Passing in both and failing in state 3: the statement "was already
  true before this step". Passing in all three: the test checks nothing, and the step is not kept with it. A page test that
  passes in state 1 and fails in state 2 gets a note. What could not be measured is a note, never a pass.
- `reach`: every route of the project was answered with a status from 200 to 399 in at least one test. (Whether
  every call of a page script was made by a real page is only reported in this delivery.)
- Pages in a browser: the foundation's page test and the step's page tests. **The builder decides whether a browser
  exists** (it looks once, before any model wrote anything, and passes the program on). With a browser, a skipped
  page test is a failure. Without one, steps are still built and kept, the label is "Checks passed, pages not tried
  in a browser", the status is never "verified", and `forge check <project>` completes it later.
- **A browser that was found and does not start in the tests is a fault of the computer, not of the step.** The run is
  repeated once. Then the unit under construction is not judged, no model is asked to repair anything, there is no second
  attempt, and that reason is said first. No other program is tried in its place, whatever `CHROME_PATH` names. When only
  the path of the temporary folder is too long, exactly that is said, with what to set, and nothing is repeated.

## Status and what is stored

- The stored status stays `verified` or `unverified`. `summary.growth` holds
  `{ features: [{ id, number, title, statements, state: 'kept'|'missing'|'skipped', attempts, why? }], tried: [...] }`.
- `verified`: every feature that was asked for is kept, all final checks ran and passed, no blocking finding.
- Features missing, all else green: status `unverified`, label **"Verified in part (6 of 8 features)"**.
- A wish of the request that the specification dropped (found by one review call that must quote the request
  literally; code checks the quote) keeps a full build from "verified" and is listed. It leaves the list in exactly two
  ways: a step that was started for it is kept (`forge step <project> --wish 1`, "Build this"), or a person strikes it
  (`forge steps <project> --strike 1`, "Not needed"). A wish in other words that mentions it changes nothing. After "Not
  needed" on the dashboard all checks run, which brings status and known problems up to date.
- After a kept step that a person asked for, the project is verified when everything it promises so far is checked.
  A step that was not kept changes nothing; it is listed under "Tried, not added".
- **`forge check` never changes what a person decided.** A release that a person refused stays refused, whatever the checks
  say; only the next step that is kept asks again. A check calls no model and asks nobody.
- **What is stored about a project has a version**, which goes up with every kept step. A run notes it when it begins. A
  run that was started on an older version, and goes on or is retried after another run has kept something, changes
  nothing: it ends and says that the project has changed since.
- The state lives in AutoForge's database (`projects.summary`), with a readable copy in `forge.spec.json`.
  Generated code can write into its own folder and must not decide its own result.

## `forge step`

`forge step <project> "what to add"` · `forge step <project> --missing` · the same through the API and a field on
the project page.

1. All checks run on the project as it is. Not green: refuse and name what fails.
2. One model call turns the wish into one feature with 1 to 4 statements (a wish that is too large comes back as
   up to 4 features; the first is built, the others are stored as suggestions).
3. The statements are shown in plain words. The person says yes, corrects them once, or stops. (`--yes` for
   unattended use.)
4. Attempt 1. If it fails and a person is there: show the statement that failed with what was expected and what
   came, and ask: try again, change the wish, stop.
5. "Kept: …" with the statements and their tests, or "Not kept, because …" and where the attempt can be read.

One run at a time per project. Retrying a run is refused as well while another one works on the project.

## The starter (`node-web-service`)

- `src/app.js` is delivered and protected. It loads `src/features/NN-name.js` in order of number. A feature module
  exports `feature = { migrations, routes(service, env), pages, widgets }`.
- **Every route of a feature begins with `/api/`**, the owner's with `/api/admin/`. Anything else stops the start: it could
  hide a page or a file.
- **Migrations of a feature may only add**: tables, indexes, views, triggers, columns, rows. `DROP`, `DELETE`, `RENAME` and
  `PRAGMA` stop the start, and so does a new column that is `NOT NULL` without a `DEFAULT`. Beside the text it is measured: a
  test of the foundation puts rows into the tables and then runs the later migrations; no table, column or row may be gone.
  `UPDATE` is allowed, and that it overwrites values is not measured.
- `public/lib/site.js`: navigation from the features' `pages`, `widgets` on every page, `ownerReady()` for the
  owner's pages. A later step gets its link without rewriting `index.html`.
- `lib/describe.js` prints the map as JSON; the test helper records, for every answered request, method, pattern, status
  and the names (never values) of the answer's fields, and of the fields that were sent when it was not refused.
- A random visitor id in an HttpOnly cookie, made by the foundation.
- In browser tests, reading a field that an answer does not have is a page error that names the fields it has.
- `outside(url, options)`: the one way to call another service (https only, 10 seconds, stand-ins in tests).
  WhatsApp and the like are features that a model writes with it; the report says "only tried against a stand-in".
- `specRules` in `starter.json`: what a specification on this stack may and may not ask for.

## Not in this delivery

Steps for command-line tools and other stacks; taking back a kept step (needs copies of the data folder); a step
that repairs ("this does not work": first a test that fails now); changing an earlier statement; trying a step
before keeping it; restarting a running site after promotion; an estimate of the cost before a step; the check that
every call of a page was made by a page; the check against a copy of the site's own database.
