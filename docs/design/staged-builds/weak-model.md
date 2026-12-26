# Staged builds for the weakest model: "contract first, code wires"

## 1. The idea

A flash-lite model writes a correct 100-line file when it needs to know nothing but that file. It fails on agreement
between files. So this design removes agreement from the model:

1. Software grows feature by feature. A feature only **adds files**; no file of the project lists or wires features by hand.
2. For each feature the model first returns a small JSON **contract**: tables, routes with inputs and an example answer,
   parts of pages. Code checks it, turns it into SQL, route registration, input checks, limits, forms and navigation,
   and into the exact skeleton of the file that the model writes next.
3. Tests are JSON too: one **scenario** per acceptance statement, made of steps a person does (open, fill, press, see).
   Code checks every name in it against the contract before any program code exists. The foundation runs it.
4. The model writes program code in two places only: the bodies of route handlers, and what a page part shows.
5. A stage is kept when every check of the whole project passes, otherwise it is undone completely.

I adopt the direction given (stages = features, map, tests first, checkpoint, undo, "verified in part", `extend`) with
three changes: the small plan of 8 files is replaced by the contract, because a file plan holds no names that matter;
tests are data, not code; later features may react to earlier ones (`after`), otherwise "purely additive" cannot
express "WhatsApp message for every new order".

### What the evidence says

| Seen | Where | Cause |
|---|---|---|
| `chat.js` creates `visitors(session_id NOT NULL …)`, `orders.js` creates `visitors` again with `IF NOT EXISTS` and other columns; every order then fails ("NOT NULL constraint failed", reproduced) | baseline, first 200 lines | tables decided per file |
| `notify('owner', text)` in `chat.js`, `notify(text)` in `orders.js` | baseline | shared helper that nobody defined |
| `router.admin('POST', '/admin/reply')`, which the router refuses at start | baseline | model registers routes |
| WhatsApp became "simulation: a line in notifications.log" | baseline specification | specification not compared with the request |
| Same route registered twice (`app.js` and `admin.js`) | builds 1, 2 | wiring by the model |
| Table `sign_up` / `sign_ups`, `workshop_date` / `workshop_dates` | builds 2, 4 | names repeated from memory |
| Page asks for addresses, ids that do not exist | builds 2 to 5 | HTML, script and server written apart |
| Owner's page reads `data.authenticated`; `/api/admin/me` never returns it, so the sign-in form stays | build 6 | answer fields invented |
| CSV handler gives a text where rows are needed | build 6 | helper used wrongly, route never called by a test |
| Tests that call functions, or test sign-in and CSRF | builds 3, 6 | free-form test code |
| `app.js` rewritten 6 times, 3 to 5 rounds undone | builds 1, 2, 3, 5 | one shared file carries everything |

## 2. What the starter provides (convention)

```
src/features/index.json                ["products","chat","orders"]      written by code, build order
src/features/<name>/contract.json      the checked contract              written by code
src/features/<name>/tables.sql         migration of this feature         written by code
src/features/<name>/routes.js          bodies of the handlers            WRITTEN BY THE MODEL, up to 150 lines
public/parts/<part>.js                 one part of a page                WRITTEN BY THE MODEL, up to 120 lines
test/<name>.scenarios.json             scenarios                         model's JSON, checked, printed by code
test/<name>.test.js                    3 lines: runs the scenarios       written by code
src/site.json                          name, tagline, intro, colours     model's JSON, checked
src/app.js                             loads index.json, creates the service   foundation, never changes
```

`<name>` = slug of the feature title, chosen by code (`chat`, `chat-2`). Everything "written by code" is added to
`env.foundation` / `env.originals`, so the existing `restoreFoundation` protects it (P3).

New foundation files (all generic; a test refuses the words customer, order, product, chat, booking in `lib/`, so the
foundation cannot slowly become the template the owner objects to):

- **`lib/features.js`** `loadFeatures({ dataDir, env })`: reads `index.json`, collects migrations in that order, imports
  each `routes.js`, registers each route of the contract. For a request it: applies the limit, reads the input with
  `readFields` from the contract's rules (body + path + query in one object), runs the handler in `db.tx` when the
  method is not GET, runs the `after` handlers of other features in the same transaction, shapes the answer.
  - Answer rule (tests and production alike): keys not in the contract's example are dropped (a `SELECT *` cannot leak a
    phone number); a missing key is an error naming route, key and the keys returned; 0/1 becomes false/true where the
    example is a boolean; `null` is always allowed. Lists are compared by their first example element.
  - `{ "csv": ["name","email"] }` as answer: the handler returns a list of objects, the foundation makes the file.
- **Handler context** `{ input, visitorId, db, now, notify, refuse, notFound, newCode }`; any other name fails with the
  list of names that exist (`namesWhatExists`, already there). Handlers are synchronous; a promise is refused with that
  sentence. `db` gets two additions: `db.insert(table, { column: value })` → id (fills `created_at`) and
  `db.update(table, id, { … })`. `refuse('message', 'field')` = 400, `notFound('message')` = 404, `newCode()` = 22 random
  characters.
- **`visitorId`**: a random id in an HttpOnly cookie, made by the foundation. No page sends a session id, no handler looks
  a person up by a typed phone number to find "their" record.
- **Pages** (`lib/pages.js`, `public/lib/page.js`, `public/lib/page.css`): the service answers every page of the contracts
  with one HTML shell (title, menu, intro of `site.json` as real HTML), then imports the parts of that page in build
  order and calls `show(section, tools)` for each. `/admin` is one page: sign-in, choice of password, sign-out and a menu
  of all owner's parts are foundation. `"place": "corner"` puts a part in a button at the lower right, `"page": "*"` on
  every visitor's page (support chat). A part that throws shows a message in its own section and is reported as a page
  error; the others keep working.
- **Page tools** `{ call, form, el, link, repeat, params }`:
  `await call('GET /api/orders/:code', { code })` takes the route exactly as in the contract; unknown routes throw with the
  list of routes. The answer is wrapped so that reading a field that does not exist throws ("the answer of … has no
  field authenticated; it has: csrf, generated"; `then`, `toJSON` and symbols exempt).
  `form('POST /api/orders', { button: 'Order', fixed: { product_id: 3 }, done: (answer) => … })` builds the whole form
  from the contract: labels, input types, lengths, choices, errors next to fields, button disabled while sending.
  `link('/follow', { code }, 'text')`, `repeat(5, fn)` (seconds, pauses in a hidden tab).
- **`lib/messages.js`**: `notify('owner' | phone, text)` stores the message in `lib_messages` in the same transaction; a
  sender delivers it through the WhatsApp Cloud API when `WHATSAPP_TOKEN` and `WHATSAPP_PHONE_ID` are set (retry after
  1, 5, 30 minutes, then "failed"; at most 10 messages a day to one number that is not the owner's), otherwise it stays
  "waiting: WhatsApp is not set up", visible in a foundation section of `/admin`. Incoming messages: webhook with
  signature check over `rawBody`; features may declare `"onMessage": true`. This is a connector like the database, not
  business logic; the report says that AutoForge did not write it.
- **`lib/scenarios.js`**: runs scenario files (section 5). **`Dockerfile`, `docs/DEPLOY.md`**: generic.

Kept unchanged: router, database, validation, sign-in, limits, all foundation tests. `requiredFiles` becomes `[]`.

## 3. The path rule

**A build is staged exactly when its stack has a `staged` block in `starter.json`.** Only `node-web-service` gets one.
`node-web`, `node-cli`, `static-site`, `forge-capability` and blueprints run today's code unchanged, byte for byte the
same prompts. Small web services are staged too (2 features = 2 stages): that is where five of six builds failed.

## 4. The model calls

Every call: system message of one role, one complete worked example, tagged sections, instruction last (as today). Each
role sees only its own guide (`guides/*.md`, each at most 90 lines), not today's 106-line conventions for all roles.
Up to 3 attempts, each rejection as a list of sentences that say what is wrong **and what to write instead**. Where only
one correction is possible, code corrects and does not ask.

### C1 Specification (role `plan`, 1 per build)
Shown: request, stacks, lessons as today. For a staged stack the features get other rules: 1 to 12 features **in build
order**, each one thing that one kind of person does, `who: "visitor" | "owner"`, 2 to 4 acceptance statements in the form
"A visitor/The owner does …, then sees …". Told: sign-in, protection, headers, limits, start, storage and WhatsApp
delivery exist; no statement about them; what the request asks for is built, never simulated.
Why it works: the baseline shows flash-level models list sensible features; the errors were foundation topics and the
simulation, both addressed here and in C2. The schema keeps `Spec` and adds `who`.

### C2 Second judgement on coverage (role `review`, 1 to 2 per build)
Shown: request and feature list. Returns `{ "missing": [{ "quote": "…", "why": "…" }] }`. Code keeps an entry only when
the quote stands literally in the request (spaces folded, at least 3 words). Any left: C1 once more with them as feedback,
then C2 once more; what is still open goes into the report as a note and blocks nothing (P1).
Why: comparing two short lists is easy, and an invented quote is discarded.

### C3 Site (role `plan`, 1 per build)
Returns `{ name, tagline, intro, accent, background }` (`intro` at most 600 characters, colours `#rrggbb`). Code: contrast
of text on both colours at least 4.5, otherwise the default palette; a phone number, mail or street that is not in the
request is removed (`enforceNoInvent` exists). Cannot fail a build: after 3 attempts the defaults are used.

### C4 Contract (role `plan`, 1 per stage)
Shown: the feature with its statements; one line for each other feature; the **map** (section 6); the guide with this
example. Returns:

```json
{
  "tables": { "orders": { "code": "text unique", "product_id": "ref products", "visitor": "text",
      "name": "text", "phone": "text", "status": "text" } },
  "adds": {},
  "start": {},
  "routes": {
    "POST /api/orders": {
      "who": "visitor", "does": "stores an order and tells its code",
      "input": { "product_id": { "type": "integer", "label": "Product" },
        "name": { "type": "text", "max": 100, "label": "Your name" },
        "phone": { "type": "phone", "label": "Phone number" } },
      "answer": { "code": "k3J…" } },
    "GET /api/orders/:code": {
      "who": "visitor", "does": "the state of one order",
      "input": { "code": { "type": "code", "label": "Order code" } },
      "answer": { "status": "new", "product": "Rose candle", "created_at": 1767000000000 } } },
  "after": {},
  "onMessage": false,
  "pages": { "/follow": { "title": "Follow your order", "menu": true } },
  "parts": {
    "order-form": { "page": "/", "place": "page", "title": "Order a candle",
      "calls": ["GET /api/products", "POST /api/orders"], "buttons": ["Order now"],
      "shows": "a choice of product, name, phone; afterwards the code and a link to /follow" },
    "order-state": { "page": "/follow", "place": "page", "title": "Your order",
      "calls": ["GET /api/orders/:code"], "buttons": ["Show"],
      "shows": "a field for the code; then product, date and status" } }
}
```

Grammar: column = `text | integer | yesno | time | ref <table>` + optional `unique`, `optional`. Input types = `text,
longtext, email, phone, contact (phone or mail), integer, choice, yesno, date, code`, plus `max`, `min`, `options`,
`optional`, `label`. `adds` = optional columns for tables that exist. `start` = at most 10 first rows per new table
(workshop dates, sample products); the report lists them as "check these texts". `after` = `{ "POST /api/orders": "tells
the owner" }`: a reaction to a changing route that exists.

**Correction by code:** owner's routes get the prefix `/api/admin/` everywhere they are named; path parameters missing in
`input` are added; `id` and `created_at` are removed from tables (always there); pages under `/admin…` become `/admin`.

**Rejection by code**, all certain (`checkContract`):
1. Limits: 1 to 6 routes (0 when there is `after` or `onMessage`), at most 3 new tables, 8 inputs per route, 2 new parts.
2. Names: `^[a-z][a-z0-9_]{1,30}$`; a table, page or part that exists already is refused with "orders exists (feature F2)
   with columns …; use it, or add columns with adds".
3. The generated SQL, with all earlier migrations and `start` rows, runs in an in-memory SQLite. Its error is shown.
4. Every `calls` entry is a route of the contract or the map; a visitor's part calls no owner's route.
5. Every new route is called by a part of this contract. Every feature has a new part, an `after`, an `onMessage`, or restates.
6. **Restating:** an existing route or part may be written again to widen it (one more answer field, one more button). It
   must contain everything the old one has; new inputs must be optional. At most 2 existing files per stage are
   rewritten this way. This is the only way in which a working file is touched.
7. `"needs": ["F2"]` in place of a contract is accepted only if F2 was really not built; then the stage is skipped with that reason.

Why it works: 40 to 70 lines of JSON after an example of the same form; existing names are in view and any invented or
clashing one is answered with the right one. This is the hardest call, so the scarce better model does it.

### C5 Scenarios (role `plan`, 1 per stage)
Shown: the numbered statements, the contract, the map's routes and pages, the step list, one example. Returns one
scenario per statement, see section 5. Made before the code and without it, as today.
Why it works: no code, no HTTP, no status numbers, no imports, no cookies or addresses. Every name is checked.

### C6 Handlers `routes.js` (role `code`, 1 per stage)
Shown: feature, columns of the tables that the contract names or refers to, the scenarios, rules (20 lines), an example,
and the **skeleton that code made**:

```js
export const handlers = {
  /** stores an order and tells its code. Return { code: text }.
   *  input: { product_id: whole number, name: text, phone: text like '+447911123456' } */
  'POST /api/orders': ({ input, visitorId, db, now, notify, refuse, newCode }) => {
  },
  /** the state of one order. Return { status: text, product: text, created_at: whole number }. input: { code: text } */
  'GET /api/orders/:code': ({ input, db, notFound }) => {
  },
};
```

`after` handlers have the key
`'after POST /api/orders'` and get `{ input, answer, visitorId, db, now, notify }`; `'message received'` gets
`{ from, text, isOwner, db, notify }`.
Returned: the complete file. Why it works: one file, nothing to import, register, limit or validate; only SQL and `if`.

Gates after each attempt, all certain:
- syntax; no import except `node:crypto`; keys of `handlers` are exactly those of the contract;
- **SQL gate**: each string or template without `${}` that begins with `SELECT`, `INSERT INTO`, `UPDATE … SET`,
  `DELETE FROM` or `WITH` is prepared (never run) against the in-memory database. "no such table: sign_up. Tables:
  sign_ups (id, name, …)". Tried on the kept projects: it finds the three wrong statements of build 4, and none in the
  baseline, whose error only shows when the statement runs; hence:
- **trial call**: in a child process with an empty data folder each route is called once with a valid example value for
  every input (made by code from the rules). A refusal is right; an unexpected error or a wrong answer shape is not.

### C7 Part `public/parts/<part>.js` (role `code`, 1 per part)
Shown: the part's entry; for each of its `calls` input and answer example; the page tools; class names of `page.css`
(12: `card, grid, list, row, badge, muted, …`); the scenario steps that touch this page; one example part. Returns a file
that exports `show(root, tools)`.
Gates: syntax; no import; exports `show`; first argument of `call` and `form`, when a fixed text, is in `calls`; each text of
`buttons` stands in the file; no `innerHTML` (page rules, exists); **trial show** in the browser: the page opens without a page error.
Why it works: no HTML file, no ids, no field names to match; the form, where most code and most mistakes were, is one call.

### C8 Repair (role `code`), C9 Verdict (role `review`), C10 Review (role `review`)
Section 7.

## 5. Scenarios

```json
{ "scenarios": [
  { "accept": 1, "title": "a visitor orders and gets a code", "steps": [
    { "as": "visitor 1", "do": "open", "page": "/" },
    { "as": "visitor 1", "do": "fill", "field": "name", "value": "Ann" },
    { "as": "visitor 1", "do": "fill", "field": "phone", "value": "+44 7911 123456" },
    { "as": "visitor 1", "do": "press", "button": "Order now" },
    { "as": "visitor 1", "do": "see", "text": "Your code" } ] },
  { "accept": 2, "title": "a code shows only its own order", "steps": [
    { "as": "visitor 1", "do": "call", "route": "POST /api/orders", "send": { "product_id": 1, "name": "Ann",
      "phone": "+44 7911 123456" }, "result": "ok", "keep": { "code": "code" } },
    { "as": "visitor 2", "do": "call", "route": "GET /api/orders/:code", "send": { "code": "{code}" },
      "result": "ok", "answer": { "status": "new" } },
    { "as": "visitor 2", "do": "call", "route": "GET /api/orders/:code", "send": { "code": "wrong" }, "result": "refused" } ] } ] }
```

Steps: `open page [query]`, `fill field value`, `choose field value`, `press button`, `see text`, `not see text`,
`call route send result [answer] [absent] [keep]`, `message to contains` (what `notify` stored), `receive from text`
(incoming WhatsApp), `wait minutes` (moves the clock). `as` = `visitor 1` to `visitor 9`, `owner`, `each` with
`times: 2…20` (a new visitor each time). Each visitor has a cookie and network address of its own; the owner is signed in.
`result` is `ok` (2xx) or `refused` (4xx, optional `field`): the model never picks a status number.
`answer` is a subset; `[x]` = some element matches; `{ "count": 8 }` for lists; `"*"` = not empty. `{code}` = kept value.
`see` waits up to 8 seconds (above the 5 of `repeat`); `not see` is judged when the page has been quiet for 1 second.

`checkScenarios` rejects, all certain: not exactly one scenario per statement; more than 14 steps; route, page, button, field,
answer key or `{name}` unknown; `send` lacks a required input or breaks its rule while `result` is `ok` (the real `field`
rules decide); a scenario without a check after its last action; a new route that is neither called nor used by a pressed
button of a part that calls it; a new part whose page is never opened; a button never pressed; no `refused` step
in a feature with inputs. An owner's route asked by a stranger (401) and the CSRF token are tested by code for every
route, the model is told not to.

The file is run by the foundation's runner through today's guarded test runner. For the check "no answers fitted to
tests" each `call` step is also given to `findSpecialCases` as the assertion it stands for.

## 6. The map

`projectMap(projectDir)`, pure code, from the stored contracts (no parsing of program text): tables with columns, routes with
`who`, input names and answer example, pages with parts and buttons, `after` reactions. As text about 6 lines per
feature. Limit: 12 000 characters; above it, answer examples of features that share no table with the
words of this feature are left out first (routes and tables always stay).

## 7. The stage loop

Keys are prefixed `stage:<F>:<try>:` with the `withKeys` of `replan.js` (exported). Order for each feature:

| # | Step key | Who | What |
|---|---|---|---|
| 1 | `start` | code | `takeSafePoint` of `index.json` and all files that may be restated; list of new files kept for undoing |
| 2 | `contract` | C4 + code | up to 3 attempts |
| 3 | `scenarios` | C5 + code | up to 3 attempts |
| 4 | `prepare` | code | writes contract, SQL, index, scenario and test file; project must still start (it does, rule 3 of C4) |
| 5 | `gen:<path>` | C6, C7 | `routes.js`, then the parts, restated files last; existing `generateFile` with the gates above |
| 6 | `round:0:run` | code | scenarios of this feature; when green, `verifyProject` (every scenario of every feature, foundation, smoke, secrets) |
| 7 | `round:<n>:…` | C8, C9 | n = 1 to 4, as below |
| 8 | `review` | C10 | `reviewProject` with the stage's files and statements, 1 round; a fix is kept only if everything is still green |
| 9 | `keep` or `undo` | code | git checkpoint "F3 Support chat", or removal of every new file and `returnToSafePoint` |

**Repair round.** Code picks **one** file for the first failing step (in scenario order):
- step `call`, `message`, `receive`: the `routes.js` of the stage;
- step on a page: `routes.js` when a request of that page was answered with 5xx or an answer-shape error, else the part
  whose contract holds the button or whose page it is (two candidates: the later one);
- failure of an older feature: the restated file if there is one, else `routes.js` (its `after`);
- page rules, syntax, secrets, fitted: the named file, as today.

C8 is shown: the skeleton or part entry, the current file, the failing scenario with the failing step marked, what happened
instead (answer received, what the service logged, page errors, visible text of the section, at most 3000 characters), what
the last round tried. It returns the complete file. The gates run. A round is undone when fewer scenarios pass than before.

**Verdict.** When the same step fails after 2 rounds on it, or the model objects (`TEST_DISPUTE`, exists), C9 decides once per
scenario and at most twice per try: statement, contract entry, scenario, what happened → `{ fault: "scenario" | "code", reason }`. Only for
"scenario" C5 writes that single scenario again (same statement, all checks of section 5, must still check the same
route or page); code replaces just that one and the report lists it. No scenario is ever dropped.

**Second try.** Not green after 4 rounds: undo, and the stage starts again at C4 once, with "a first attempt failed at: …"
(a wrong contract is the usual reason why code cannot be repaired). Then the feature is given up.

Numbers, each with a test of both sides: 12 features, 4 statements, 6 routes, 3 tables, 2 parts, 2 restated files,
14 steps, 3 attempts, 4 rounds, 1 verdict per scenario and 2 per try, 2 tries.

### When a stage fails
The project is the last green state, byte for byte. The next feature gets its turn with the honest map. No list of
dependencies is asked from the specification: it would be a guess that blocks (P1). A stage that cannot do without a
missing feature says so with `needs`, which code can check. `LlmUnavailableError` and pause are no failures; the run waits
inside the step, as everywhere. An internal error (file system) fails the run, and a retry goes on at that step.

## 8. After the stages, status and report

Final: `verifyProject` over everything (`verify:final`), then `package`.

- `verified`: all features of the specification built, final checks green, no open serious finding, browser steps ran.
- Otherwise project status `unverified` (so no code that asks for "verified" can be misled) plus
  `summary.stages = { built: 6, of: 8 }`; when the final checks are green it is **shown** everywhere as "verified in part
  (6 of 8 features)". 0 built = "not verified".
- No browser installed: page steps are skipped with the fixed reason; scenarios made only of `call` steps run. The label is
  "checks passed, pages not tried in a browser", treated like `notReviewed` today, never "verified".

`FORGE_REPORT.md` gets two tables. **Features**: id, title, built / not built and why (failing step in plain words, or
"needs F2"), tries, rounds, corrected scenarios, statements proven. **Who wrote what**: lines written by models (with
model names), lines made by AutoForge from their contracts, lines of the tested foundation. It answers the owner's
question "did AutoForge write this?" with numbers. The README names only built features. The end of an incomplete
build says: `forge extend <project>` tries the missing ones again.

## 9. `forge extend`

`forge extend <project> ["what to add"]`, dashboard button "Add a feature", `POST /api/projects/:id/extend`. Input: `BuildInput`
with `extend: projectId`; same run kind `build`, same loop.

1. Refuse with a sentence when: the project has no `stages` in `forge.spec.json` (built the old way or from a blueprint);
   another run works on it; `verifyProject` is not green as it stands (failing checks are named; hand-made changes are
   welcome as long as they pass).
2. Foundation: digests are kept in the project's row in AutoForge's database, not in the project. If the installed starter
   is newer, its files replace the unchanged old ones; if the checks then fail, they are put back and the command stops with that.
3. With a text: C1 in the form "existing features (titles, statements); return 1 to 4 new ones", then C2. Without a text: the features not
   built so far. Ids go on (F9).
4. Stages as in section 7. Migrations are only appended, so a database in use is brought up to date at the next start;
   `adds` makes only optional columns. If nothing could be added, the project is as before, and so is its status.

`forge.spec.json` becomes `{ spec, stages: [{ feature, name, state: "built" | "failed" | "skipped", reason, files }] }`.

## 10. The demonstration in this form

| Feature | New tables | Notable |
|---|---|---|
| F1 Products on the first page (owner edits them) | products (`start` rows) | parts on `/` and `/admin` |
| F2 Support chat for every visitor, answers from the products | messages | `place: corner`, `page: *`, `visitorId`, `repeat` |
| F3 Owner reads and answers chats | none | writes to `messages` |
| F4 Order with a code | orders | |
| F5 Order progress page | none | restates nothing, reads by code |
| F6 Owner changes status with a note | order_steps | F5 shows them only if built before; else it restates `GET /api/orders/:code` and its part |
| F7 Customers with history of chats, interests, orders | interests, customer_notes | groups by `visitor` |
| F8 WhatsApp: owner on chat and order, customer on status | none | three `after`, no page; proven with `message` steps |
| F9 Answers by WhatsApp reach the chat | none | `onMessage`, `receive` steps |

Every requirement of the request is expressible. Not expressible, and refused by the contract instead of faked: file
upload, payment, live sockets, calls to other websites.

## 11. Model calls (8 features, 10 parts)

| Step | Smallest | Expected | Most |
|---|---|---|---|
| C1 to C3 | 3 | 5 | 7 |
| C4 contract | 8 | 11 | 48 |
| C5 scenarios | 8 | 11 | 48 |
| C6 handlers | 8 | 10 | 48 |
| C7 parts | 10 | 13 | 60 |
| C8 repair (4 rounds, 2 attempts) | 0 | 14 | 128 |
| C9 verdict and corrected scenario (2 attempts) | 0 | 4 | 96 |
| C10 review, fix of 2 files, confirmation | 8 | 12 | 48 |
| **Sum** | **45** | **about 80** | **about 480** |

"Expected" is an estimate from today's figures (build 6: 27 calls for 3 features and 8 files), not a measurement. Prompts are
about 2000 to 4000 tokens. The role `plan` needs about 25 calls, so the good free model (20 a day) covers most contracts
and scenarios; `code` and `review` run on flash-lite. Every number above is the product of limits in section 7.

## 12. The failures one by one

| Failure | Prevented by | Sure? |
|---|---|---|
| table made twice with other columns | code makes tables; contract check 2 and 3 | yes |
| wrong table or column name | SQL gate, trial call | yes, except SQL in branches that no scenario reaches |
| helper called in two ways | helpers are foundation, fixed context | yes |
| route twice, under a wrong prefix, not registered | code registers | yes |
| page asks for a missing address, wrong method | `call` with contract keys, part gate | yes |
| element id missing | parts have no ids to share | yes |
| field names differ between page and server | `form` and `readFields` from one contract | yes |
| invented answer field (`authenticated`) | strict answer object, page error in the browser | yes with a browser |
| CSV crash | `csv` answer; route called by the trial and by a scenario | yes |
| sign-in form stays | sign-in is foundation, with its own browser test | yes |
| tests of functions or of the foundation | scenarios have only steps of a person | yes |
| wrong expectation in a test | rules checked before code; verdict | no, only less likely |
| repairs of the wrong file | one file per round, chosen by the kind of step | mostly |
| working `app.js` ruined | it is never written | yes |
| rewriting ruins a working part | only restated files; old scenarios guard; undo | yes as far as scenarios go |
| WhatsApp simulated | real connector; coverage check | mostly |
| stranger's phone changes a customer | `visitorId`; review | mostly |

## 13. Code changes

| File | Change |
|---|---|
| `src/builder/contract.js` (new) | `CONTRACT_SCHEMA`, `normalizeContract`, `checkContract(contract, map)`, `mergeContract` |
| `src/builder/contract-code.js` (new) | `tablesSql`, `routesSkeleton`, `exampleInput`, `testFile` |
| `src/builder/project-map.js` (new) | `projectMap(dir)`, `mapText(map, feature)` |
| `src/builder/scenarios.js` (new) | `SCENARIO_SCHEMA`, `checkScenarios`, `describeFailedStep`, `fileToRepair` |
| `src/builder/stage-gates.js` (new) | `checkSql`, `checkHandlers`, `trialCall`, `checkPart`, `trialShow` |
| `src/builder/stage-prompts.js` (new) | messages of C2 to C9 |
| `src/builder/stages.js` (new) | `buildStages(ctx, env, features)` → `{ stages, incidents, files }` |
| `src/builder/extend.js` (new) | section 9, points 1 to 3 |
| `src/builder/pipeline.js` | after `spec`: `if (stack.staged)` → `buildStages`, otherwise as today; the end of `buildFromScratch` moves to `finish.js` and serves both |
| `src/builder/generate.js` | `generateFile` takes optional `gates(file, content)`; `findSuspicions` adds scenarios |
| `src/builder/verify.js` | `tests` also collects `test/<name>.test.js` of stages; a page skip becomes `pagesNotTried` |
| `src/builder/replan.js` | export `withKeys` |
| `src/builder/starters.js`, `stacks.js` | optional manifest block `staged` (below), its guides read and size-checked like conventions |
| `src/builder/report.js`, `src/cli/outcome.js`, dashboard project page | labels and tables of section 8 |
| `src/cli/commands-build.js`, `help.js`, `src/server` route | `forge extend` |
| `src/types.d.ts` | `SpecFeature.who?`, `BuildInput.extend?`, `Stack.staged?`, `Contract`, `Scenario`, `StageRecord`, `ProjectSummary.stages?`, `.pagesNotTried?`, `.foundation?`, `BuildOutput.stages?` |

`starter.json`: `"staged": { "contract": "guides/contract.md", "scenarios": "guides/scenarios.md", "handlers":
"guides/handlers.md", "part": "guides/part.md" }`. In the starter: `src/app.js` moves into the template, the example is
written again as two features, `project-routes.test.js` uses `exampleInput`, `project-pages.test.js` stays.

**Needed from the browser driver:** a page with its own cookie and extra header (`X-Forwarded-For`); fill by field name and
press by visible button text inside one section; visible text of page and section; wait for a text; list of page errors and
of requests with status; one browser for a whole test file; the fixed skip reason.

## 14. Tests

Integration, with the scripted model of `build-fixtures.js` and the real starter:

1. Three features are built; removing any one line of a handler turns the build red.
2. A contract that creates an existing table is refused and the second answer used; one that uses it passes at once.
3. SQL gate: `sign_up` refused with the real name; the right name, and the text `'DELETE'` as a method, accepted.
4. A missing answer key fails the trial call; an extra one is dropped and is not in the response.
5. A page that reads `data.authenticated` fails with that name (browser); one that reads `generated` passes.
6. Stage 2 never gets green: the folder equals the state after stage 1 (digest of all files), stage 3 is built, label "2 of 3";
   with a good stage 2: "verified".
7. `after`: an order stores a message for the owner; when the reaction throws, no order is stored.
8. Restating: a version that lost a button is refused; a full one accepted; one that breaks an old scenario is undone.
9. Verdict "scenario" replaces one scenario and leaves the others byte-equal; "code" replaces none.
10. A scenario that sends a wrong phone number and expects `ok` is refused before code is asked for; `refused` is accepted.
11. The run stops for lack of allowance in each step of section 7 and resumes: same files, no call twice.
12. Extend: adds F4 to a database with rows, rows are kept; a project with a failing check is refused.
13. Extend without a text builds only what is missing; nothing missing: a sentence and no call.
14. A stack without `staged`: prompts and steps are identical to a recording made before the change; with it: staged.
15. No browser: label "pages not tried", never "verified"; with a browser "verified".
16. C2: an invented quote is ignored; a literal one leads to one new specification, never two.
17. `lib/` holds none of the business words; a file with one fails the test.
Each limit of section 7: the greatest allowed value passes, one more is refused.

## 15. Order of work and proof

0. **Before anything is built (half a day):** the guides for C4 and C5 with `checkContract` and `checkScenarios`, run on flash-lite
   for the nine features of section 10, three times each. Go on when at least 80 % are accepted within 3 attempts and a
   person finds at least 7 of 9 contracts sensible. This is the assumption on which everything rests.
1. Starter runtime with a hand-written example of two features. 2. Contract, gates, stage loop. 3. Report and labels.
4. Extend. 5. Three full runs of the business website, used by a person in a browser. Goal: at least 6 of 8 features
   built in each on flash-lite alone, and no built feature that does not work by hand.

## 16. Risks

- The contract is the narrow place: a poor one gives a working but clumsy feature that no check notices. Better model for
  `plan`, second try, spec gate for the person; no guarantee.
- More foundation means more code that we must get right (about 1500 lines). It is ordinary, testable code.
- The owner may see the foundation as a template again. The word test and "who wrote what" keep the line visible.
- Scenarios prove what they say. A weak statement gives a weak proof; "verified" means the statements, and the report prints them.
- Every site has the same page structure; only colours, texts and parts differ.
- WhatsApp: outside the 24-hour window Meta demands an approved template and an account that the person sets up; only a
  fake server is tested here. The report puts it under "what you must still do".
- `visitorId` is a browser: a customer with two devices is two entries until the owner joins them (not built).

## 17. Not decided

- Whether the WhatsApp connector may be foundation (my advice: yes), or must be written by AutoForge as well.
- Whether an old `node-web-service` project may be converted for `extend` (my advice: no, build it again).
- Whether the person should be asked to approve each contract (`--gate contract`); simple to add with `approvalGate`.
- An external model for chat answers: needs asynchronous handlers, left out.
- Design freedom beyond colours (a style file by the model) once the features work.
