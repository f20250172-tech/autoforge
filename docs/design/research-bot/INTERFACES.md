# Research bot: interfaces

Exact shapes between the work packages. TypeScript notation; the code is JavaScript with JSDoc. The shapes for more than
one module are in `src/types.d.ts` and `src/research/deep/shapes.js`; when this page and the code differ, the code is right.

## Import direction

`core ← capabilities ← builder ← scheduler ← server, cli`, and `core ← research`. The bot reaches capabilities, web and
models only through `ctx.services`. No generated code ever runs in the main process.

## Kits (package K)

```ts
// roadmaps/<roadmap>/<item>/item.json
interface KitItem { manifest: CapabilityManifest; spec: Omit<Spec, 'stack'>; plan: Plan; facts: string }
// recorded.json (copied into the project as recorded/cases.json) and held-back.json (never copied): { cases: ReplayCase[] }
interface ReplayCase { name: string; input: Record<string, unknown>; exchanges: ReplayExchange[];
  expect?: unknown; expectError?: 'RateLimited' | 'SourceError' }
interface ReplayExchange {
  request: { method?: 'GET' | 'POST'; url: string; query?: Record<string, string>; optional?: string[]; body?: unknown };
  response: { status?: number; headers?: Record<string, string>; body: string | object };
  times?: number }                                                   // default 1
interface BuildInput { /* … */ kit?: string }                        // "<roadmap>/<item>", never from the public API

// src/builder/kits.js
loadKit(root: string, id: string): Stack                             // id "kit:deep-research/wikipedia-search"
listKits(root: string, roadmap: string): Array<{ key: string; title: string; capability: string }>
// src/builder/held-back.js
checkHeldBack(env, stack, signal): Promise<Check>                    // name "answers that are not in the project"
```

## Tools with a role (package T)

```ts
type ResearchRole = 'research.search' | 'research.read' | 'research.check' | 'research.date';
type ResearchField = 'general' | 'science' | 'medicine' | 'software' | 'experience' | 'numbers' | 'law' | 'books' | 'news' | 'archive';
interface ToolOffer { role: ResearchRole; goodFor: ResearchField[]; hosts: string[]; contract: string;
  limits?: { pauseMs?: number; perDay?: number } }
interface CapabilityToolSpec { /* … */ offers?: ToolOffer }

// what the roles answer
interface SearchAnswer { results: Array<{ title: string; url: string; snippet: string; date?: string; kind?: string;
  id?: string; authors?: string; text?: string; warning?: string }> }   // text: what may be quoted without opening the link
interface ReadAnswer { url: string; title: string; text: string; date?: string; kind?: string }
interface CheckAnswer { state: 'found' | 'missing' | 'withdrawn' | 'unclear'; title?: string; url?: string; date?: string; note?: string }
interface DateAnswer { date: string | null; from?: string }             // asked with { url, html }
// kind: paper, preprint, review, question, comment, article, encyclopaedia, repository, package, data, law, book, page

// src/capabilities/replay.js (imports nothing: every kit gets a copy as lib/replay.js)
createReplay(exchanges, { reveal? }): { fetch; calls: string[]; problems: string[]; unused(): ReplayExchange[] }
differencesOf(want, got): Array<{ at: string; want: string; got: string }>
// src/capabilities/roles.js
ROLES: Record<ResearchRole, { input: JsonSchema; output: JsonSchema; risks: ToolRisk[]; maxTimeoutMs: number }>
// src/capabilities/contract.js, used by checkHeldBack and at installation
runContract({ dir, entry, tool, role, cases, reveal, signal? }): Promise<{ ok: boolean; problems: string[] }>
// host.js, on stdin: { dir, entry, tool, probe?, input, context, replay?: { exchanges, reveal }, hosts?: string[] }
// host.js, error in the result line: { name, message, retryAfterMs? }
// invokeTool throws TimeoutError, or ForgeError E_CAPABILITY_TOOL with details { errorName, retryAfterMs? }

// src/core/outbound.js
usesProxy(url: URL, env?): boolean                                   // decision R5
createGuardedFetch({ allowLocal, hosts? }): fetch-like               // pinned, or through the proxy; never follows a redirect itself
```

## Roadmap (package R)

```ts
interface Roadmap { name: string; title: string; maxAttempts: number; retryAfterHours: number; items: string[] }   // roadmap.json
interface BacklogItem { /* … */ roadmap?: { name: string; key: string; attempts: number; maxAttempts: number; notBefore: number | null } }
interface RoadmapStatus { name: string; title: string; installed: number; total: number;
  items: Array<{ key: string; title: string; state: 'not started' | 'waiting' | 'building' | 'installed' | 'given up' | 'skipped';
    attempts: number; maxAttempts: number; notBefore: number | null; runId: string | null; projectId: string | null; why: string }> }
// src/scheduler/roadmap.js
listRoadmaps(services): Roadmap[]
startRoadmap(services, name): RoadmapStatus                          // adds what is missing; safe to repeat
stopRoadmap(services, name): RoadmapStatus                           // takes waiting items out; what runs goes on
retryItem(services, name, key): RoadmapStatus                        // attempts back to 0
roadmapStatus(services, name): RoadmapStatus
buildInputOf(services, name, key): BuildInput                        // { kind: 'capability', kit, name, request, research: 'off' }
```

Commands: `forge roadmap list | status <name> | start <name> | stop <name> | retry <name> <item> | build <name> <item> [--wait]`.
API: `GET /api/roadmaps`, `GET /api/roadmaps/:name`, `POST /api/roadmaps/:name/start`, `…/stop`, `…/items/:key/retry`.
Read from the output of a build: `status`, `capability?.installed`, `projectId`.

## The bot (packages C = core without model, B = run)

`src/research/deep/shapes.js` holds the typedefs and the sizes. Core modules are pure functions: no model, no
network, no clock but the one passed in.

```ts
splitSentences(text): Sentence[]                                     // sentences.js   { n, text, heading? }
guardClaim(claim: { text; value?; unit?; year? }, quote: string): { ok: boolean; problems: string[] }      // guard.js
bindClaims({ items, page, sentences, brief, nextId }): { claims: Claim[]; refused: Array<{ why; item }> }    // claims.js
mergeClaims(claims, pages): ClaimGroup[]                             // same slot and same statement; counts origins
conflictsOf(groups, pages): Conflict[]
groupCopies(documents: Array<{ id; url; text; date? }>): Record<id, originId>                              // copies.js
classOf({ url, title, kind }): SourceClass                           // source-class.js
coverageOf(brief, groups, pages): SlotState[]                        // coverage.js    filled | thin | empty, and why
nextStep({ size, round, coverage, before, used }): 'search' | 'write'
checkSentences(sentences: Array<{ text; claims: string[] }>, claims): Array<{ ok; text; claims; problems }>  // writing-check.js
renderReport(input: ReportInput): { answerMd; citations; report }    // report.js

listSources(services): SourceTool[]                                  // sources.js
askSource(source, input, deps): Promise<{ ok: true; value } | { ok: false; why: 'resting' | 'limited' | 'slow' | 'broken'; until: number | null; message }>
runDeepResearch(ctx, input): Promise<ResearchOutput>                 // run.js
```
