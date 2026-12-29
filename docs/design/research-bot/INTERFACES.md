# Research bot: interfaces

Exact shapes between the parts. TypeScript notation; the code is JavaScript with JSDoc. The shapes for more than one
module are in `src/types.d.ts` and `src/research/deep/shapes.js`; when this page and the code differ, the code is right.

## Import direction

`core ← capabilities ← builder ← scheduler ← server, cli`, and `core ← research`. The bot imports from capabilities
only `roles.js` (the form of an answer); it reaches tools, web and models through `ctx.services`. No generated code ever
runs in the main process.

## Kits

```ts
// roadmaps/<roadmap>/<item>/item.json
interface KitItem { form: 'search' | 'read' | 'check' | 'data' | 'date' | 'package' | 'support';
  manifest: CapabilityManifest;
  spec: Omit<Spec, 'stack'>; plan: Plan; facts: string }             // facts: at most 2,500 characters
// form: the rules for the model are roadmaps/<roadmap>/rules/common.md and rules/<form>.md. There are: search, check,
//   package, date (page-date), support (endoflife-facts).
// manifest.version: raise it when the kit became better; then the tool of an older version is built again (R15).
//   "package" has the role research.search, asks "name", and gives one result in fixed whole sentences, or none.
// recorded.json (copied into the project as recorded/cases.json) and held-back.json (never copied): { cases: ReplayCase[] }
interface ReplayCase { name: string; input: Record<string, unknown>; exchanges: ReplayExchange[];
  expect?: unknown; expectError?: 'RateLimited' | 'SourceError'; note?: string }   // note: real, or made in the real form
interface ReplayExchange {
  request: { method?: 'GET' | 'POST'; url: string;                   // url: without its query
    query?: Record<string, string | number | { $set: string }>; optional?: string[]; body?: unknown };
  response: { status?: number; headers?: Record<string, string>; body: string | object };
  times?: number }                                                   // default 1
// In `expect`: { "$any": "text" } is any text that is not empty (wording is free). In `query`: { "$set": "a,b,c" } means
// these names in any order, none missing and none added. `optional`: parameters that may be sent or left out.
interface BuildInput { /* … */ kit?: string; kitVersion?: string }   // "<roadmap>/<item>", never from the public API

// src/builder/kits.js; root: the folder that holds roadmaps/ (the installation of AutoForge)
readKit(root, roadmap: string, key: string): { file: string; item }  // the only reader of item.json
listKits(root, roadmap: string): Array<{ key: string; title: string; capability: string }>
loadKit(root, id: string): Stack                                     // for one build
// id: "kit:deep-research/wikipedia-search". Stack.fixed: { spec, plan };
// Stack.heldBack: { entry, spec: CapabilityToolSpec, cases: () => ReplayCase[] }
// src/builder/held-back.js
HELD_BACK_CHECK = 'answers that are not in the project'
checkHeldBack({ projectDir, plan, stack, signal? }): Promise<{ check: CheckResult; failures: Failure[] }>
// a failure holds no value of any hidden case. After 2 repair rounds in which only this check fails, the build ends.
// src/builder/review.js: reviewProject(…, { remarksOnly: true }) is one request that changes and blocks nothing (R10)
```

### What every kit gets: `roadmaps/deep-research/base`

No model may change these files. `index.js` gives the input to `src/<tool>.js` and its result to `checkedResult`.

```ts
// lib/http.js: a neutral client name, 25 s for one try and 27 s for all, two more tries when the server fails (after
// 0.25 and 1 s), answers up to 120 MB. The limit of the host is 128 MB, so that the message of this file comes first.
getJson(url, { headers? }?): Promise<any>
getText(url, { headers? }?): Promise<string>
postJson(url, value, { headers? }?): Promise<any>
findJson(url, { headers? }?): Promise<any | null>  // null only for a 404 in which the source itself says so, in JSON
partIn(answer, path: string): object              // "query.page"; a SourceError when it is not there
listIn(answer, path: string): any[]               // '' for the answer itself; "nothing found" is an empty list
class SourceError extends Error { status?: number; body?: string }      // body: what came with a refusal
class RateLimited extends SourceError { retryAfterMs: number }          // 429, 403 or 503 with a pause, or in an answer
// lib/package.js
packageAsked(text): { name: string; version: string }                   // "flask==3.0.0", "react version 19", "vite"
findVersion(versions: string[], wanted: string): string                 // "19" is "19.0.0"; '' when there is none
packageResult({ source, name, wanted, found, newest, versions, times, url, first?, licence?, program?, range?, address?,
  description?, warning? }): object               // the one result, with every sentence; the tool only finds the fields
// lib/page.js, for the role research.date: what a page says about itself, also when it is broken or cut off
readPage(html): { data: object[]; meta: Record<string, string>; times: Array<{ value; means: 'published' | 'changed' | '' }> }
isThisPage(thing, url): boolean                   // is this one of `data` about the page at this address?
// lib/day.js
dayOf(value, now?): string                        // "2024-05-17", "2024-05", "2024"; '' when unclear or in the future
dayInAddress(url, now?): string                   // from /2024/05/17/tides; '' when there is none
onlyDay(values, now?): string                     // the day that all of them name; '' when they differ
dayInData(data, field, url): string               // lib/page.js: the day in the data that a page holds about itself
// lib/words.js    plainWords(query): string      the words of a question, without what a search reads as a command
// lib/mentions.js withoutUsers(markdown): string names of accounts are taken out
// lib/support.js  productAsked(query, products), findRelease(releases, wanted), supportResult({ … }): until when a
//   version gets support
// lib/doi.js  findDoi(text): string                 lib/kind.js    kindOfWork(type): string       '' when unknown
// lib/html.js textOf(html): string (also decodeEntities, withoutTags, oneLine)
// lib/xml.js  parseXml(xml), all(node, name), textIn(node, name)
// lib/result.js checkedResult(role, result, input)  a wrong field is a TypeError with its name and rule; empty fields are
//   left out, long texts are cut, tags are removed, never more results than `limit`
// lib/replay.js a copy of src/capabilities/replay.js, put there by loadKit
```

## Tools with a role

```ts
type ResearchRole = 'research.search' | 'research.read' | 'research.check' | 'research.date';
type ResearchField = 'general' | 'science' | 'medicine' | 'software' | 'experience' | 'numbers' | 'law' | 'books' | 'news'
  | 'archive';
type ResearchAsk = 'words' | 'few words' | 'name';
interface ToolOffer { role: ResearchRole; goodFor: ResearchField[];
  asks?: ResearchAsk;                             // only for research.search; default "words"
  hosts: string[];                                // the only ones, over https; empty: needs no network
  contract: string;                               // relative path of the recorded cases
  limits?: { pauseMs?: number; perDay?: number } }
interface CapabilityToolSpec { /* … */ offers?: ToolOffer }
// asks: "words": the words of a search. "few words": it finds only what has every word, so it gets the few that matter.
//   "name": it knows one thing by its name, maybe with a version ("fastify 5.0.0"), and is never asked with a phrase.

// what the roles are asked and what they answer (roles.js). Fields that are not named here are refused.
search  { query; limit?: 1..50; since?: Date; language?: 'en' }
  → { results: Array<{ title; url; snippet; date?; kind?; id?; authors?; text?; warning? }> }   // at most 50
read    { url } → { url; title; text; date?; kind? }
check   { id?; url?; title? }                     // at least one of them
  → { state: 'found' | 'missing' | 'withdrawn' | 'unclear'; title?; url?; date?; note? }
date    { url; html } → { date: Date | null; from? }
// text of a search result: what may be quoted without opening the link. Date: "2024", "2024-05" or "2024-05-17".
// kind: paper, preprint, review, question, comment, article, encyclopaedia, repository, package, data, law, book, page

// src/capabilities/roles.js
RESEARCH_FIELDS, RESEARCH_ASKS                    // the values above, as lists
ROLES: Record<ResearchRole, { input: JsonSchema; output: JsonSchema; risks: ToolRisk[]; maxTimeoutMs: 30_000 }>
formProblems(role, input, answer): Array<{ at: string; rule: string; got: string }>
// invokeTool does not check the form of an answer: askSource does, and leaves out single results that are wrong
// src/capabilities/replay.js (imports nothing)
createReplay(exchanges, { reveal? }?): { fetch; calls: string[]; problems: string[]; unused(): ReplayExchange[] }
differencesOf(want, got, at?): Array<{ at: string; want: string; got: string; why: string }>
linesOf(differences, reveal?): string[]           // one line for each field; no value when reveal is false
placeInSource(stack, root?): string               // "src/search.js:12"
// why: cut off, not escaped, escaped twice, too much, missing …; '' when it is none of the known kinds
// src/capabilities/contract.js
runContract({ dir, entry, tool, role, cases, reveal, signal? }): Promise<{ ok: boolean; problems: string[] }>
readCases(dir, file, spec): ReplayCase[]          // at least 5 complete cases that fit the manifest and its hosts
checkContract({ dir, entry, spec, signal? }): Promise<string>    // at installation; what was checked, or a ValidationError
// src/capabilities/host-call.js
callHost({ dir, entry, label, tool?, probe?, input?, workspace, dataDir, timeoutMs, signal?, hosts?, replay? })
  : Promise<unknown>
// host.js, on stdin: { dir, entry, tool, probe?, input, context, replay?: { exchanges, reveal }, hosts?: string[] }
// host.js, in the result line: { ok: true, result } or { ok: false, error: { name, message, retryAfterMs? } }, with a
//   replay also { problems, unused }. With `hosts`, also an empty list, the process gets the few rights of R5.
// invokeTool throws TimeoutError, or ForgeError E_CAPABILITY_TOOL with details { errorName, retryAfterMs? }
// src/capabilities/guarded-fetch.js, only in the child process
closeConnections(): void                          // no net, http, tls, WebSocket or Unix socket besides the fetch below
createToolFetch(hosts): typeof fetch              // https and only these hosts, 3 redirects, each checked again, 128 MB

// src/core/outbound.js
usesProxy(url: URL, env?): boolean                // decision R5
createGuardedFetch({ allowLocal, hosts? }): fetch-like               // pinned, or through the proxy; hands a redirect back
```

## Roadmap

```ts
interface Roadmap { name: string; title: string; description?: string; maxAttempts: number; retryAfterHours: number;
  items: string[] }                                                  // roadmap.json
interface BacklogItem { /* … */
  roadmap?: { name: string; key: string; attempts: number; maxAttempts: number; notBefore: number | null } }
interface RoadmapStatus { name: string; title: string; installed: number; total: number;
  items: Array<{ key: string; title: string; attempts: number; maxAttempts: number; notBefore: number | null;
    state: 'not started' | 'waiting' | 'building' | 'installed' | 'given up' | 'skipped';
    runId: string | null; projectId: string | null; why: string }> }
// src/scheduler/roadmap.js
listRoadmaps(services): Roadmap[]
startRoadmap(services, name): RoadmapStatus       // adds what is missing; safe to repeat
stopRoadmap(services, name): RoadmapStatus        // takes waiting items out; what runs goes on
retryItem(services, name, key): RoadmapStatus     // attempts back to 0
buildItem(services, name, key): Run               // at once, also outside the production hours; counts as an attempt
roadmapStatus(services, name): RoadmapStatus
buildInputOf(services, name, key): BuildInput     // { kind: 'capability', kit, kitVersion, name, request, research: 'off' }
isDone(backlog, input): boolean                   // the tool is in use, and not one of an older version of its kit
changeOf(item, { run, installed, retryAfterMs, now }): Change        // the one rule for when an item is done
```

Commands: `forge roadmap list | status <name> | start <name> | stop <name> | retry <name> <item>`, and
`forge roadmap build <name> <item> [--wait]`.
API: `GET /api/roadmaps`, `GET /api/roadmaps/:name`, `POST /api/roadmaps/:name/start`, `…/stop`, `…/items/:key/retry`.
Read from the output of a build: `status`, `capability?.installed`, `projectId`.

## The bot

`src/research/deep/shapes.js` holds the shapes and the sizes. In short, and with every field that other parts use:

```ts
type SlotKind = 'number' | 'date' | 'name' | 'yes or no' | 'list' | 'explanation';
interface Slot { id: string; ask: string; kind: SlotKind; key: boolean;       // id: "S2.1"
  about?: 'premise'; maxAgeMonths: number | null;
  of?: string; label?: string;                    // of a list: `of` is the slot that names the things ("licence of each
                                                  // program" belongs to "name of the program"); label: head of its column
  condition?: string }                            // it shows what the question demands of every thing: "still maintained"
interface Part { id: string; question: string; fields: ResearchField[]; slots: Slot[] }   // "S0" is the question itself
interface Brief { question: string; today: string; parts: Part[];
  kind: 'fact' | 'comparison' | 'list' | 'latest' | 'claim' | 'explanation' }
type SourceClass = 'authority' | 'study' | 'data' | 'maker' | 'reference' | 'press' | 'community' | 'shop' | 'unknown';
interface Page { id: string; url: string; title: string; tool: string; kind: string; class: SourceClass;
  date: string | null; dateFrom: string; origin: string; warning: string; sourceId: string;
  about?: string;                                 // of a repository: the package whose project it is, as a register says
  home?: string }                                 // of a package: where its code lies, as its register says: "owner/name"
interface Unit { n: number; kind: 'text' | 'heading' | 'item' | 'row' | 'code'; text: string; start: number; end: number;
  head?: number; under?: number }                 // head: row with the names of the columns; under: heading above
interface Claim { id: string; slot: string; text: string; value?: string; unit?: string; year?: string; place?: string;
  page: string; sentences: number[]; quote: string; context: string; signs: string[]; lang: string | null;
  isQuote: boolean; support: 'not asked' | 'all' | 'part' | 'no';
  thing?: string;                                 // of a list: what it is about, as the page writes it
  shown?: string }                                // a quoted row with the names of its columns, for a reader
interface ClaimGroup { id: string; slot: string; lead: string; claims: string[]; origins: number;
  classes: SourceClass[]; newest: string | null; thing?: string }   // thing: of a list; '' when nobody can tell
interface Conflict { slot: string; groups: string[]; sentence: string; thing?: string;
  likely: 'other time' | 'other unit' | 'other place' | 'one page' | 'replaced' | 'open' }   // one page: or copies of it
interface SlotState { slot: string; state: 'filled' | 'thin' | 'empty'; why: string; groups: string[]; key: boolean;
  claims: number; origins: number;
  settled?: boolean;                              // from the place that decides it, so one source is enough
  lacks?: { parts: string[]; isSure: boolean };   // of a point that asks for several things: those with no statement
  without?: string[] }                            // of a list: the things for which this fact is not known
interface OpenedPage { url: string; sourceId: string; tool: string; readAt: number }   // readAt: ms since 1970
interface Report { claims: Array<{ text; citations: number[] }>; points: Array<{ ask; state; why }>; open: string[];
  sources: SourceUse[]; modelCalls: number; models: string[] }
SIZES: small 15 calls, medium 40, large 100, each with rounds, parts, queries, tools, pages, keep, write
```

Core modules are pure functions: no model, no network, no clock but the one passed in.

```ts
// sentences.js
splitSentences(text): Unit[]
numbered(units, { from?, maxChars? }?): { text; next: number | null }                 // what the model reads: "[12] text"
quoteOf(page, units, numbers): { quote; text; heading; numbers; unknown }
//   quote: word for word, with GAP " [...] " where something was left out; text: the same as the model read it, for the
//   guard; numbers: also the head of a table row; unknown: numbers that the page does not have
contextOf(units, numbers, title?): string                                             // beside a quote, never inside it
// guard.js
guard(claim, quote, { context?, page?, lang?, claimLang? }?): { ok; problems: Array<{ kind; words; hard }> }
signsOf(problems): string[]                                          // what is not hard, as questions for the checking call
// ok: nothing hard. Kinds: number, unit, bound, date, name, not, maybe, cause, direction, scope, group, now, order, subject,
//   word
// guard-orders.js: sentences that are written for a program that reads the page
ordersIn(sentences): boolean[]; isForProgram(quote, linesAbove): boolean; isAboutOrders(question): boolean
// claims.js
bindClaims({ items, page, text, sentences, brief, nextId, guard? }): { claims: Claim[];
  refused: Array<{ why; item }>; replaced: Array<{ id; said; problems: string[] }> }
//   items: as the model gave them, { slot, sentences, claim, value?, unit?, year?, place?, thing? }; text: as stored;
//   sentences: splitSentences(text), all of them. Something hard makes the claim its quote (isQuote).
//   Refused: a sentence for a program (unless that was asked about), and a quote that cannot answer the point
// claim-fields.js: value, unit and thing hold only what the words of the claim say too
valueOf({ value, unit }, slot, place, about), thingOf(named, { text, place, known }), canStandIn(point, quote, lang, around)
// doubts.js: "That is wrong." behind a quote, "Myth:" before it, a heading such as "Popular misconceptions"
doubtsAt(units, numbers): { after: string; isTakenBack: boolean }
mergeClaims(claims, pages, brief): ClaimGroup[]              // same slot, thing and statement; counts origins
conflictsOf(groups, pages, claims, brief): Conflict[]
// copies.js, source-class.js, coverage.js, budget.js
groupCopies(documents: Array<{ id; url; text; date? }>): Record<id, originId>
independentOrigins(pages): number
classOf({ url, kind?, question? }): SourceClass
coverageOf(brief, groups, pages, claims): SlotState[]                // of a list: each thing counts for itself
isOpen(state): boolean                                               // worth another search
nextStep({ size, round, coverage, before, used }): 'search' | 'write'                 // used: number of calls
newBudget(size), spend(budget, stage, calls?), budgetFrom(size, steps), callsUsed(budget), callsLeft(budget, stage)
//   stage "finish" is the last look at the finished sentences: one call is kept back that only this stage may use
// point-parts.js, conditions.js, judgement.js: what a question or a point demands, in plain rules
missingParts(ask, claims)                                            // "licence and downloads": which part nobody named
conditionOf(slot, question): string                                  // "still maintained", also unmarked in the plan
isShownByDate(condition): boolean; ACTIVE_MONTHS = 12                // such a condition is shown by the newest day alone
failing(slot, condition, claims, today), newestDay(claims)           // only what clearly fails; "not known" does not fail
asksForChoice(question): boolean; judges(statement): boolean         // "which is better", and who gives such a judgement
// things.js: "find all of …" is a table with a row for each thing and a column for each fact
listOf(brief): { things: Slot; facts: Slot[] } | null                // null when no list is asked for
canBeName(value): boolean                                            // no licence, date, number or "yes"
thingsOf(brief, claims, pages): Map<claimId, name>                   // one spelling for each thing; '' when unclear
answerIn(text, kind, names): string                                  // "MIT" of "The licence of Zola is MIT."
sortRows(brief, groups, claims): { rows: Row[]; leftOut: LeftOut[] } // Row { name; claims; cells: Map<slotId, Cell> }
//   leftOut: what a source calls none of the things asked for, or what fails a condition; named below the table, but
//   not counted.
//   Names in a register are exact: only `Page.home` makes a repository and a package one thing
rowsOf(brief, groups, claims): Row[]                                 // the rows alone
// names.js, beside the names that registers are asked for
ownNameOf(page): string                                              // of the thing that an entry of a register is about
isNameOf(name, page): boolean                                        // "graphile/worker" is the package graphile-worker
decides(page, ask, about): 'register' | 'project' | ''               // the place that decides a version, a licence, a date
// phrases.js, phrases-de.js: all set phrases of the program, one file for each language, of the same shape
LANGUAGES: { en, de }; phrasesOf(lang); headingsOf(key): string[]    // key: "evidence", "made", …; one per language
frameOf(lang)                                                        // of the headings; English until FRAMES names more
// claim-words.js, rows.js, compared.js
claimAsSentence(claim, reader, introduction?): WrittenSentence       // a claim in another language is introduced as such
readableRows(units, numbers), shownQuote(claim)                      // rows of a table with the names of the columns
unlimited(sentence, claims): string                                  // compares things and does not say where that holds
// marks.js: at most four numbers behind a sentence (MOST_MARKS), in one about several things behind the name of each
newCiter({ claims, pages, groups, lang? }): { evidence; numbers(ids); mark(ids, most?); sentence({ text, claims }) }
// writing-check.js, report.js, table.js
checkSentences(sentences: Array<{ text; claims: string[] }>, claims, { question, pages }): CheckedSentence[]
//   each without the claims that have nothing to do with it, and with `signs`: what code cannot decide, as questions
replaceRefused(checked, claims, reader?): WrittenSentence[]
// exchanged.js: "9 euros at the Northbath and 6 at the Southbath", where the claims have it the other way round
exchangedIn(text, claims): Array<{ thing; figure }>                  // only where things and figures take turns
// finished.js, put-back.js: the last look, and what the writer left out although it speaks against the rest
confirmFinished(study, texts): Promise<…>                            // one call for up to 20 sentences of all texts
putBack(written, { leads, groups, conflicts, claims, pages, reader }): WrittenSentence[]   // at most two for a point
renderReport(input: ReportInput): { answerMd; citations; report: Report }
tableLines(input, citer, phrases): string[]                          // of the report; none when no list was asked for
gapsOf(input): string[]                                              // "Licence (Zola)": asked for and not known
// progress.js
progressOf(steps: RunStep[], size?): { pagesRead: number; points: { asked; found } | null; calls: { used; most } }
```

`guard.js` decides, its parts each look at one thing: `guard-sides`, `guard-clauses`, `guard-subject`, `guard-table`,
`guard-not`, `guard-cause`, `guard-opposites`, `guard-copy`, `guard-orders`, `guard-words`. A problem is hard only where
code is certain. A right claim that is refused becomes its quote; a wrong one that passes meets the checking call.

Every claim that is used gets the checking call, with text, quote, context, signs, the question, the point, the thing and
the next sentence of the page: the guard misses about half of the wrong ones (R11). The call also says `trap`: "called
wrong" (by the page itself) or "other thing" (of the same name); such a claim is left out. What repeats its quote word for
word can only be such a trap. It rides along in the call for the others (up to 10 pairs, at most 5 of them worded), and has
one of its own only when a run has checked nothing before. When no call sees it, `doubts.js` decides. Entries of a
register (`page.live`) need no call.

The finished sentences are looked at as well. One that says word for word what its claims say needs nothing. In every other
one, plain rules refuse what is certain (a number, a name, a lost "not" without any new word, two facts that changed
places, more than four statements); it is written once more, and then its claims stand there. The rest goes with its claims
to one last call (`finished.js`), together with the questions of the guard, such as which of several things a fact belongs
to. The model takes the sentence apart into facts first and says `covered` after that; an answer that contradicts itself
confirms nothing. What is not confirmed, or not looked at because no call is left, is replaced by its claims.

Why sources disagree: the model chooses "other time", "other thing", "other method" or "not known", and the program writes
the sentence (`disagree.maybe` in the phrases). "Other time" needs different years, and never explains two dates.

The parts below ask models and sources. Each works on one `Study` (`study.js`), which holds everything a run knows and
comes again from the results of the steps when a run goes on.

```ts
// sources.js
interface SourceTool { id: string; role; title: string; goodFor; asks?; hosts: string[]; schema: JsonSchema | null;
  limits: { pauseMs: number; perDay: number | null }; timeoutMs: number; built: boolean; everySite?: boolean;
  call(input, { signal?, timeoutMs }): Promise<unknown> }
//   id: "builtin.web", "builtin.page", "builtin.base", or "cap.<capability>.<tool>"; everySite: asks another site each time
listSources(services, { collection? }?): SourceTool[]                // own ones first, then those that brought the most
askSource(source, input, { db, clock, signal?, sleep?, onWait?, checkpoint? }): Promise<{ ok: true; value }
  | { ok: false; why: 'resting' | 'busy' | 'limited' | 'slow' | 'broken' | 'our fault'; until: number | null;
      message; detail?; gone? }>
//   'our fault': our question had the wrong form, so the source is not blamed; gone: the page is not there any more
restoreSources(services, known, options?), takes(source, field), dayOf(ms), countClaims(db, tools)
// source-states.js
sourceStates(services): { webEnabled: boolean; sources: SourceState[] }
wakeSource(services, id): SourceState                                // ends a rest; ConflictError for a limit per day
interface SourceState { id; title; role; does: string; hosts: string[]; from: 'built' | 'added' | 'own';
  state: 'ready' | 'resting'; restUntil: number | null; why: string; canWake: boolean; callsToday: number;
  perDay: number | null; calls: number; results: number; claims: number; lastOkAt: number | null; lastError: string }

// model.js: one attempt is one durable step and one call
askModel(desk, { key, stage, role, purpose, prompt, use, doing?, percent?, tries? }): Promise<T | null>
// null: nothing usable, or no call left for this stage; `use` turns the answer into T, or refuses it
// brief.js planBrief, premiseFirst, planByCode · search.js firstQueries, nextQueries, searchAll · pages.js gatherPages,
// gatherForReading · read.js readPages, lookAgain · papers.js checkPapers · check.js checkClaims, quoteUnchecked ·
// conflicts.js explainConflicts · write.js writeReport · names.js: which names are asked of sources that ask "name"
// points.js: one point asks for one thing, and what a question demands of every thing of a list
singlePoints(ask, question): Array<{ ask; label }>; demandsOf(proposed, question): string[]
factFor(demand, question): { ask; kind; label; condition }           // a day for "actively maintained", else yes or no
pointOfThings(wanted, question): number | { ask; kind: 'list' }      // which point names the things; a new one if none does
withKind(ask, question, demands): string                             // that point says which kind of thing is asked for
// leads.js: names that the model remembers (R14); lookups.js: the register for each name, then its project by its address
leadsOf(answer, { brief, packages, registers }): Lead[]              // at most 8, only for a question for things of a kind
isOfKind(study, { title, snippet, text? }): boolean                  // has the entry any word of what was asked for?
suggestedIn(study): Array<{ name; state }>                           // for the end of the report; states: shapes.js
askNames(study, round): Promise<boolean>
askForFound(study, round): Promise<void>                             // the register for projects that a search found, when
//   packages are asked for or something that only a register knows
// fitting.js: an entry is asked only what it can know. It puts nothing on a list when it has no word about the kind of
// thing, and where packages are asked for ("Which npm packages …"), a project is one when the register gives its address
notFor(study, candidate): string[]                                   // ids of the points it can say nothing about
packagesAskedFor(question): string                                   // names.js: the register, '' for things of any kind
// entries.js: up to five short entries of registers and of sites for code in one reading call, only for lists
entriesPerCall(study, points): number; readEntries(study, documents, slots, { key, perCall, percent }): Promise<void>
keepQuoted(study, from?): void                                       // study.js: after each reading; a stored statement
//   whose quotation is not on the page that it names is left out, because an update can number the pages in another way
runDeepResearch(ctx, input): Promise<ResearchOutput>                 // run.js
interface ResearchInput { question: string; depth?: 'quick' | 'standard' | 'deep'; size?: 'small' | 'medium' | 'large';
  collection?: string; urls?: string[] }                             // size only with depth deep, default medium
interface ResearchOutput { noteId; answerMd; citations; sourcesAdded: number; usedWeb: boolean; size?; report?: Report }
// citations: Array<{ n; title; uri; sourceId?; quote?; date?; kind?; tool? }>
// a deep run also gives pages: OpenedPage[], every page that was opened, also those that no citation names. url and tool
// are those of the citations, and the text is that of the source `sourceId`
```

Names of the steps (`progress.js` reads those of the plan, the pages and the reading): `deep:start`, `deep:plan`,
`deep:plan:rest`, `deep:r<round>:gaps`, `deep:r<round>:search:<n>:<source>`, `deep:name:…`, `deep:page:…`, `deep:text:…`,
`deep:copy:…`, `deep:r<round>:read:<n>`, `deep:r<round>:entries:<n>` (several entries in one call, `pages` says how many),
`deep:again:read:<n>`, `deep:paper:…`, `deep:r<round>:check:<n>`, `deep:check:<n>`, `deep:conflicts`, `deep:write:<n>`,
`deep:write:answer`, `deep:write:check:<n>` (the last look), `deep:count`, `note`. A second try has `:again` at its end.

API: `POST /api/research/ask`, `GET /api/research/runs/:id` (the run with its progress), `GET /api/research/tools` (the
source states), `POST /api/research/tools/:id/wake`; details in `docs/API.md`. Commands: `forge research ask … --depth deep
--size …`, `research sources`, `research wake <id>`, `research measure` (`docs/MEASURING.md`). A research step of a workflow
takes the same `depth` and `size`.
