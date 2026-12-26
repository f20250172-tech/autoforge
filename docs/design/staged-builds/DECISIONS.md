# Steps: the design that is built

Three independent drafts were judged by two reviewers; this page is what was decided, and what two rounds of
independent review changed afterwards. The code is described in `docs/ARCHITECTURE.md`, section "Steps"; where the
two differ, the code and its tests are right and this page has to be corrected. The drafts were working papers and
are no longer kept here (they are in the history of the repository, commit 275382c).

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
  second one starts by itself, and the person reads which files it was. What AutoForge remembers is always put back. A
  file of the project is put back only when what stands there is certainly the step's own doing: its content is one that
  only the working copy has, or it is a new file that the working copy has too. For a file that was there before, the last
  commit must also hold the version of before, and nothing is put back when the history itself was changed. Everything else
  may be the person's work at the same moment. It stays, also a deletion and everything in `data/`, and the person gets the
  commands that show the difference and take the old version from git. What was put aside stays until the person deletes
  it. A change made while none of its code ran is somebody else's and says nothing about the step.
- **A promotion that is interrupted is settled before anything else happens** with the project: by the next step, check,
  retry or `forge steps`. It is completed, or undone and told under "Tried, not added". A cancel does not reach into it.

## Words

- **Step**: one feature added to a project. It has a title, a description and 1 to 4 **statements**: sentences
  about what the software does after a person acted on a page or sent something to an address. "A visitor who sends the
  form without a name reads that the name is missing" is one, "The page shows our motto" is none: nothing in the software
  does it. Ids: feature `F3`, statements `F3.1`, `F3.2`.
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
   "Gone" is stricter than "not seen": it is what was removed, hidden (`hidden`, `display: none`, `visibility: hidden`, a closed
   `<details>`) or emptied. What is only covered, folded or out of view is still there; `isVisible` tells whether it is seen.
   With `beside` the parts of one list item, table row, article or other repeated element belong together. Parts that look alike (the
   same tag and class), each with a text of its own, are entries of their own when a heading or another text stands before them in the
   same entry, or when they stand in one table cell; then the button of another one is not pressed, and the message names the entry
   that has none. When a page has the text as whole words, only those count: "Ann" is not "Annabel". What the page gives no
   sign of stays open: alike parts in a list item without a heading, entries with different classes (`div.done`, `div.open`), a
   name in the options of somebody else's select, and bare `span`s with line breaks. An honest entry with a heading and
   two alike parts below it, the button in the second, is refused for the text of the first; its heading can be named.
   A text is found as it is written. Only its first letter may be a capital or not, where a whole word or words begin the text or
   a sentence; what follows a colon begins none.
4. **Both statement tests of a step stand for every statement.** In all 27 plans both test files claimed the same
   statements. So code, not the model, sets it: the request test has one test per statement, sent as requests; when
   the step has a page test, it has one test per statement too, done on the page. `acceptance` then asks for both.
5. **The plan names the routes**: `routes: [{ method, path, takes, answers, refuses }]`, because the request test and
   the module are written in separate calls from the plan. Code adds a missing leading slash.
6. **Code corrects what it can decide**: foundation files in `changes` are dropped (the module is found by
   `src/app.js`, its link is shown by `/lib/site.js`), `dependsOn` is completed, `checks` on a file that is no test
   are removed. Each correction is logged.
7. Not every statement test can fail before the step ("is not on the page" also holds on a page without its script).
   At least one must fail there. What each test is worth is measured by the check `statements` (below).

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
9. **promote** (code): first remove what a killed process was still writing (`.forge-<16 hex>.tmp`) in the folders of
   the files to be moved; the project folder still has the digests of step 1 (otherwise a person changed it: stop, say
   so, overwrite nothing; what does not count is below); copy new and changed files; commit; lock the step's tests; store the state.

What stops no promotion, and is neither moved nor deleted by it:
- `FORGE_REPORT.md`, `README.md` and `forge.spec.json`. AutoForge writes them itself, also in a check between a failed run
  and its retry; the end of the run writes them anew.
- What systems, editors and programs leave behind (`isLeftover` in `workcopy.js`), such as `.DS_Store`, `.idea/`, `.vscode/`,
  swap files and logs. It is not copied either, and the `.gitignore` of a new project names the same.
- Any other new file outside `src/`, `public/`, `test/` and `lib/` that the step does not know. A new file inside them, and a
  changed or deleted file that was there when the step began, still stops it. The commit of the step takes everything in
  the folder that `.gitignore` does not name, so such a new file of a person is in it.

There is one list of the files that AutoForge writes itself (`WRITTEN_BY_FORGE` in `projects.js`), used by everyone who needs it.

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
- **Each statement test must depend on what the step does**: a test of requests fails when the feature's server does nothing,
  a test of a page fails then or when the scripts of its pages are empty. See the check `statements`.
- **A statement test cannot hide a failure, and its checks cannot be left out.** The file is refused when it is written, and
  again in `acceptance`, for: `catch` and `.catch()` anywhere (also `Promise.allSettled` and the like, a second function of
  `.then()`, `return` in `finally`, `process.on()`); an assertion, or a wait or action on a page, behind `if`, `? :`, `&&`, `||`, `??`,
  `while` or `switch`, behind a `return` or `continue`, in a function that is only passed somewhere or never called, or used
  under another name; and the plain `assert(x)`, which cannot be counted.
  `try` with `finally`, loops over lists, subtests, `assert.throws`, `assert.rejects`, helper functions that the file calls
  unconditionally, functions given to such a helper when it calls them unconditionally, and methods of an object of the file
  that the test calls by name are allowed. `t.assert.ok` is refused like the plain `assert(x)`: neither can be counted. Of 147 different test files that free models had
  written in the trial and the first builds, 2 are refused, both for such a place.
- **Every check that is written has to run.** The gate cannot know whether a loop has anything to go through, so this is measured: when the tests of the
  finished step have run, every assertion and every wait on a page that stands in a statement test of the step must have run at least once. One that
  did not keeps the step out, and the reason names its line and the line of the loop. The same rule finds conditions in other forms (`for (; x;)`, a named
  block with `break`, a default value), so the gate needs no exceptions for them. `assert.fail()` is not meant: it must not run. Only the
  tests of the running step are judged: nobody may change a locked test, so a project would be blocked without a way out.
- **An assertion that failed and was caught fails a statement test** also when it runs, whatever its text looks like. So does
  a test in which no assertion was seen. For all other tests both are a note.
- **The code under test cannot switch the measurement off and may not ask whether it runs under test.** Replacing a
  function of `node:assert` makes every result of that run worthless, and the module is what has to be corrected. A module
  of a step that reads whether tests run is refused when it is written, and again in the checks.
- **Locked tests**: tests of kept steps are locked by digest and restored before every check, like foundation files.
  No model changes them. (Changing an earlier statement is a person's act; not in this delivery.)

## Checks that are new

- `acceptance`: see above.
- `sql`: every fixed SQL text in the step's modules (no `${`) is prepared, never run, against a database with all
  migrations. A refusal names the real tables and columns.
- `statements`: when all else is green, every statement test of the step is run on the finished step in copies (without a browser only the tests of requests;
  the pages then count as not tried). First the step is as it is, and the builder's own files around the two test helpers of the copy note what the tests do.
  Every written check must have run (above). Then the step is measured in up to four states:
  1. *last hollow*, for a test with more than one request to the routes of the step's feature modules: all are answered for real, only the last one with 200 and an
     empty object. The same request sent again and again counts as one. The test must fail, or its last check does not look at what that request answers;
  2. *hollow*: every route of the step's feature module answers 200 with an empty object, to anybody, and does nothing else. Files of the server that the
     step changed are as before the step (when the service does not start so, the routes of the changed feature modules are hollow too). The service
     starts, and every other feature works;
  3. *no scripts*: the step's own page scripts are empty files, the server is as written;
  4. *no pages*, only for a test of a page that passed in 2 and 3: the step's module has no `pages` and no `widgets`. So a statement that the new page is in the
     navigation can be kept.

  A test of requests must fail in states 1 and 2, a test of a page in state 2, 3 or 4. One that passes all the same checks only what is written in the page, or
  nothing: the step is not kept, the reason names the statement and the state, and the test file is written again. How a test fails there does not matter: a
  TypeError while it reads a field of the empty answer shows that it reads the answer. That a page complains about an answer without fields (`page.errors`) is no failure
  of the test there. A test that does not end in a state, though it does with the step, has failed there; those behind it are run on their own. A test without
  any result is "not measured", and that keeps the step out as well. A test for which there is nothing to switch off (no route, no page script) is not measured
  in this way, and the report says so. So a statement about nothing but fixed text of a page cannot be kept in a step that has routes: what a statement
  promises must come from the software. The state before the step is measured for the note "was already true before this step", and at least one test must fail there.
- **A page test that acts must wait for something that the action brings.** When everything that a page test waits for after its last action (click, fill, select, check) was
  true already before that action, the step is not kept. It is measured, not read: a second run tries those waits once right before the action, with
  the same rules for what a person can see. A test that only opens a page and reads it is not touched, and neither is a wait on a page that was opened later. The rule
  asks about all waits after the action and not only about the last one: an honest test of a free model saved, waited for "saved successfully", opened the page again and
  ended with a wait for a text that had been there before.
- **What this costs.** The last request of a statement test to the routes of the step must be the one whose answer it checks: a request that only prepares
  something, or only shows that a route works, comes before it, and "is gone" compares the whole list. A test that does the same thing twice and waits for the same
  message, still on the page, is refused. The check took about a third longer than before (up to 40 seconds for one step in three real projects).
- **What stays open, and only the review can see.** A weak check of an answer that is not the last one, such as the status of a refused request that is asked for before
  the set-up. A single comparison that no empty 200 satisfies and that is still true for wrong software: "400 or 201", "not 200", "the id is a number". A page test
  that waits first for what the action brings and then for something fixed that its statement is really about. A page test that only looks for the navigation entry although its statement
  says something else. A module that is written on purpose to notice the copies (`import.meta.url`, the files that the builder puts there) and
  behaves differently in them. A project whose foundation is older than `holdsNow` in `lib/browser-page.js`: there the waits after an action are not measured.
- `reach`: every route of the project was answered with a status from 200 to 399 in at least one test. (Whether
  every call of a page script was made by a real page is only reported in this delivery.) What the tests
  saw is recorded in a folder outside the working copy, under a random name that is made for each run and that only the test
  helper is told. Lines that another process wrote do not count. A module that searches the whole temporary folder of the
  computer could still find it.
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
- **What the tests of the foundation could not try is told.** A line `NOTE: …` that one of them writes as a diagnostic (for
  example: a table could not be filled) is a note of the step: it stands in the report, in the outcome of the step on the
  command line and on the page of the run. It decides nothing. What code prints, and what other tests write, is no such note.
- A wish of the request that the specification dropped (found by one review call that must quote the request; code checks
  the quote) keeps a full build from "verified" and is listed in the words of the request. The quote may differ in white
  space, capital letters, the form of apostrophes, quotation marks and dashes, and punctuation at its ends. One that still
  does not stand in the request may be invented: it counts for nothing; the report, `forge steps` and the page of the
  project name it in a list of its own below the wishes, where nothing can be pressed.
- Such a wish leaves the list in exactly two ways. A step that was started for it (`forge step <project> --wish 1`, "Build
  this") is kept **and is that wish beyond doubt**: it came back as one feature, code left out none of its statements, and
  the person did not correct it. Or a person strikes it (`forge steps <project> --strike 1`, "Not needed"). After a step that
  was cut or corrected it stays with a note that names the kept feature; the question before the step shows what was cut, and
  the outcome says how to strike it, and the page of the run has "Not needed" beside it. A wish in other words that mentions it changes nothing. After "Not needed" on the
  dashboard all checks run, which brings status and known problems up to date.
- After a kept step that a person asked for, the project is verified when everything it promises so far is checked.
  A step that was not kept changes nothing; it is listed under "Tried, not added".
- **`forge check` never changes what a person decided.** A release that a person refused stays refused, whatever the checks
  say; only the next step that is kept asks again. A check calls no model and asks nobody. In the same way the question
  about a release stays open (`summary.releaseOpen`, status `unverified`) until a person answers it: when its run goes on, or
  with the next step that is kept without `--yes`. The label is then "Checks passed, release not decided", as long as the checks
  passed and no serious finding is open.
- **The stored status is always measured on the project as it is.** What the checks said counts only within the same entry
  of a run and while the files are still the same. A run that is entered again (retry, resume, an answer to a question), and
  one during which the project was changed by hand, checks everything again before it stores a status. After a step was moved
  in, "the same" means what the attempt accepted, as it was announced before the first file was moved, and never what the
  folder holds a moment later: a person can have saved a file in between. The folder is compared at the end of the run and
  once more as the last thing before the status is written, after the lessons, the report and the commit. A changed or
  missing file that was checked counts, and so does a new one in `src/`, `public/`, `test/` or `lib/`; a new file elsewhere,
  a leftover and AutoForge's own files do not. Somebody who goes on saving files gets at most three more checks; then the
  project is `unverified`, and the known issues say which file was changed. A run that nobody interrupts checks nothing twice.
  What stays open: an edit in the milliseconds between the last comparison and the write, and an edit that is saved while a
  kept step is committed is in the commit of that step.
- **What a person cannot do in a browser yet is told, and decides nothing.** A step is checked against its statements, and its
  tests may call a route that no page calls, because the page belongs to a feature that is missing. So for every kept feature
  the routes other than GET that its modules add are compared with `public/`. A route is called when its path up to the first
  parameter stands in a script or a page there, or when a page asked for it in the recorded tests. The others are named with
  their feature: in the report and the known problems of the project, and as a note of the step that was just kept. It is no
  reason against "verified", because a route can be meant for another program. A project without `public/` has no pages and
  gets no such note. Not seen: a route that shares its path with one that a page calls, a GET, and a route whose path is not
  written where it is added. Told wrongly: a route for another program, and an address that a script puts together from pieces
  when no test opened that page. On the example of the web starter and on the second real build it says nothing; on the third
  it names the one route that was missing in the browser.
- **No run overwrites a status that a later run has stored** (`lastRunId`). It reports what is stored, says so, and changes nothing.
  Two cases are none: a check that is entered again starts from what is stored then, and a run whose own question about the
  release is still open may ask it, after all checks.
- **Moving a step in brings everything the project says about itself up to date, in one transaction**, also when a later run
  finishes the move: not reviewed or in part, pages not tried, open release question, known issues, status. Its run may never
  come to its end. README and report cannot be part of a transaction; right after it they get a line that says they are older
  than the step. A run that is cancelled, has failed or waits names its steps that are in the project and what is
  open there, on the command line and on its page; when it is over, a new check can be started from there.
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
   Passwords and keys are taken out before anything is stored or sent: what looks generated, and, because people think
   up passwords that look like words, whatever stands directly after password, passwort, pass, pwd, secret, key or token
   (plurals too) and ":", "=" or "is". The same holds for corrections and comments. A fixed list of ordinary words
   ("required", "stored", "too short", …) stays. The wish is shown masked before it is built, so a wrong mask costs one
   correction. **What remains**: a password in free text without such a word in front of it and without the look of a key,
   and the second word of one that is written with spaces and without quotation marks, are not recognised.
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
  `PRAGMA` stop the start, and so does a new column that is `NOT NULL` without a `DEFAULT`, a UNIQUE index on a table of an
  earlier feature, and a trigger that refuses, changes or deletes its rows. Beside the text it is measured: a test of the
  foundation fills each table of the earlier features and then runs the later migrations; they must succeed, no table,
  column or row may be gone, and the tables still take such rows. The rows are what a site in use has, as far as the rules of
  the table allow it: two that are alike, one with every optional column empty, for every column two that have only this value
  in common (one customer, two requests) and two that differ only in it, one with the texts in capital letters, and one
  for each value that a CHECK lists. So `SELECT DISTINCT email, name` into a table with a UNIQUE e-mail is refused, and the same
  copy with `ON CONFLICT DO NOTHING` or `GROUP BY email` is not. There is no rule about the words of a copy: it would refuse
  honest ones. The price: a migration that relies on what only the code of the earlier feature guarantees is refused as
  well. A table that a migration uses and that could not be filled is a note of the step. That a migration overwrites values, with
  `UPDATE` or with `ON CONFLICT DO UPDATE`, is allowed and not measured.
- **Nothing is deleted, rebuilt or put back while the service starts.** Until it listens, `db` refuses `DROP`, `ALTER`, `DELETE`,
  `REPLACE`, `DO UPDATE`, an `UPDATE` without `WHERE` or with one that is always true, and new triggers and UNIQUE indexes. The
  same test then starts the service once on a filled database and compares every stored row: new rows are fine, a row that is
  gone or has another value is a failure that names the table and the column. So a first value ends with `ON CONFLICT DO
  NOTHING`, and an `UPDATE` that is needed once is a migration, also one that only fills an empty column. Not seen: an `UPDATE`
  of a row that only the code knows by its key, such as `WHERE key = 'hours'`, because the invented rows have other keys, and what
  runs later than right after the start. A start that fails there because code could not read the invented rows is a note and no
  failure.
- `public/lib/site.js`: navigation from the features' `pages`, `widgets` on every page, `ownerReady()` for the
  owner's pages. A later step gets its link without rewriting `index.html`.
- `lib/describe.js` prints the map as JSON; the test helper records, for every answered request, method, pattern, status
  and the names (never values) of the answer's fields, and of the fields that were sent when it was not refused.
- A random visitor id in an HttpOnly cookie, made by the foundation. An answer that holds it is not sent, and a request that
  brings the id of its own sender, or one that was given out since the start (the last 10,000), anywhere but in that cookie is
  answered with 400 before a handler runs, the owner's routes included.
- In browser tests, reading a field that an answer does not have is a page error that names the fields it has.
- `outside(url, options)`: the one way to call another service (https only, 10 seconds, stand-ins in tests).
  WhatsApp and the like are features that a model writes with it; the report says "only tried against a stand-in".
- `specRules` in `starter.json`: what a specification on this stack may and may not ask for.

## Not in this delivery

Steps for command-line tools and other stacks; taking back a kept step (needs copies of the data folder); a step
that repairs ("this does not work": first a test that fails now); changing an earlier statement; trying a step
before keeping it; restarting a running site after promotion; an estimate of the cost before a step; the check that
every call of a page was made by a page; the check against a copy of the site's own database.
