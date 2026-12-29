// @ts-check
/**
 * A stand-in for the daemon behind the dashboard: serves ui/ with the strict headers of the real server and answers
 * docs/API.md from memory. Tests change `state` and send live events with the returned functions, so nothing here
 * runs on a timer.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS } from '../../src/core/settings.js';
import { ValidationError } from '../../src/core/errors.js';
import { parseLesson, renderLesson } from '../../src/lessons/format.js';
import { matchLessons } from '../../src/lessons/match.js';
import { lessonHash } from '../../src/lessons/store.js';
import { PROVIDER_PRESETS } from '../../src/llm/providers.js';
import { ownSources } from './deep-research-fixture.js';

const UI_DIR = fileURLToPath(new URL('../../ui/', import.meta.url));
const TYPES = /** @type {Record<string, string>} */ ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' });
const TERMINAL = ['succeeded', 'failed', 'cancelled'];
const MIN = 60_000;

/** Payloads that must show up as text and never run. */
export const XSS = {
  script: '<script>window.__pwned = "script"</script>',
  image: '<img src=x onerror="window.__pwned = \'img\'">',
  link: '[click](javascript:window.__pwned=1)',
};

class HttpError extends Error {
  /** @param {number} status @param {string} code @param {string} message @param {any} [details] */
  constructor(status, code, message, details = {}) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}

/** @param {string} id @param {any} [patch] */
export function makeRun(id, patch = {}) {
  const now = Date.now();
  return {
    id, kind: 'build', title: id, status: 'queued', input: {}, output: null, error: null, priority: 0, parentRunId: null, projectId: null,
    workflowId: null, backlogId: null, trigger: 'manual', ignoreWindow: false, progress: {}, attempt: 1, wakeAt: null, waitReason: null,
    cancelRequested: false, pauseRequested: false, createdAt: now, startedAt: null, finishedAt: null, updatedAt: now, ...patch,
  };
}

/** A lesson as the store keeps it, with what the API adds. @param {string} id @param {any} [patch] */
export function makeLesson(id, patch = {}) {
  return {
    id, title: `Lesson ${id}`, applies: ['forms'], kinds: ['web'], severity: 'medium', source: 'a review', mistake: 'Something went wrong.',
    rule: ['Do it right.'], counterCase: 'Somebody honest.', check: ['Given a form, when it is sent, then it is stored.'],
    status: 'active', origin: { type: 'builtin' }, accepted: patch.status !== 'proposed', ...patch,
  };
}

/** One tool of a roadmap as the API describes it. @param {string} key @param {string} state @param {any} [patch] */
export const makeRoadmapItem = (key, state, patch = {}) => ({
  key, title: `${key[0].toUpperCase()}${key.slice(1)} search`, state, attempts: 0, maxAttempts: 3, notBefore: null, runId: null, projectId: null, why: '', ...patch,
});

/**
 * A project that is built in steps, with everything its page can show.
 * @param {Partial<import('../../src/types.js').ProjectGrowth>} [growth] replaces parts of `summary.growth` @param {any} [patch] of the project
 */
export function makeGrownProject(growth = {}, patch = {}) {
  const now = Date.now();
  /** Typed, so that a fixture that differs from what the builder stores does not pass. @type {import('../../src/types.js').ProjectGrowth} */
  const stored = {
    features: [
      { id: 'F1', number: 1, title: 'Order bread', description: '', state: 'kept', attempts: 1, statements: [
        { id: 'F1.1', text: 'A visitor sends the form and sees the number of the order.', test: 'test/01-orders.test.js' },
        { id: 'F1.2', text: 'The page has a title.', test: 'test/01-orders.page.test.js', alreadyTrue: true },
      ] },
      { id: 'F2', title: 'Opening hours', description: '', state: 'missing', attempts: 2, why: 'The page never showed Sunday.', statements: [{ id: 'F2.1', text: 'A visitor sees when the shop is open.', test: null }] },
      { id: 'F3', title: 'Holiday notice', description: '', state: 'skipped', attempts: 0, why: 'It needs "Opening hours".', statements: [{ id: 'F3.1', text: 'A visitor sees the next holiday.', test: null }] },
    ],
    tried: [
      { at: now - 50 * MIN, wish: 'Older wish', title: 'Vouchers', statements: ['A code lowers the price.'], why: 'The price stayed the same.' },
      { at: now - 40 * MIN, wish: 'Newer wish', title: 'Newsletter', statements: [], why: 'The address was not stored.', lastFailedDir: '/home/me/autoforge/data/work/last-failed/bakery' },
    ],
    suggestions: [{ title: 'Print the orders', description: 'For the kitchen.', statements: ['The owner opens a page for printing.', 'It lists the orders of today.'] }],
    unmet: [{ quote: 'I get a message on WhatsApp', why: 'No feature sends messages.' }],
    locks: {},
  };
  return {
    id: 'prj_bakery', slug: 'bakery', name: 'Bakery orders', kind: 'app', dir: '/home/me/autoforge/projects/bakery', stack: 'node-web-service', blueprint: null,
    status: 'unverified', request: 'Customers order bread, I see the orders, and I get a message on WhatsApp.', lastRunId: null, createdAt: now - 60 * MIN, updatedAt: now - 30 * MIN,
    ...patch,
    summary: {
      description: 'Customers order bread; the owner sees all orders.', run: { cmd: 'node', args: ['src/server.js'] },
      verify: { ok: true, testsPassed: 12, testsFailed: 0, checks: [] },
      partial: '2 features are missing: F2 Opening hours, F3 Holiday notice',
      ...patch.summary,
      growth: { ...stored, ...growth },
    },
  };
}

/** @param {boolean} configured */
function initialState(configured) {
  const now = Date.now();
  const file = (/** @type {string} */ name) => JSON.parse(fs.readFileSync(new URL(`../../workflows/${name}.json`, import.meta.url), 'utf8'));
  return {
    signedIn: true,
    providers: /** @type {any[]} */ (configured ? [{
      id: 'freellmapi', kind: 'freellmapi', label: 'FreeLLMAPI (local proxy)', baseUrl: 'http://localhost:3001/v1', enabled: true, hasKey: true, keyHint: '••••a1b2',
      options: { auth: 'bearer', limits: { rpm: 60 }, models: ['auto', 'auto:smart', 'auto:fast', 'gemini-2.5-pro', 'llama-3.3-70b'], modelsFetchedAt: now - 60 * MIN },
    }] : []),
    /** `RouterStatus.routes` @type {any[]} */
    routeStates: [],
    /** What the next tests of providers find, instead of a model that answers. @type {any} */
    probe: null,
    routes: /** @type {any} */ (configured
      ? Object.fromEntries(['plan', 'code', 'review', 'fast', 'chat'].map((r) => [r, [{ provider: 'freellmapi', model: r === 'fast' ? 'auto:fast' : 'auto:smart' }]]))
      : { plan: [], code: [], review: [], fast: [], chat: [] }),
    settings: /** @type {any} */ (structuredClone(DEFAULT_SETTINGS)),
    scheduler: /** @type {any} */ ({ running: true, withinWindow: true, nextWindowStart: null, windowEndsAt: null, lastTickAt: now }),
    runs: [
      makeRun('run_done', { title: 'Repair shop booking page', status: 'succeeded', projectId: 'prj_shop', input: { request: 'A page where customers book a repair appointment.' }, output: { mode: 'scratch', projectId: 'prj_shop' }, progress: { phase: 'done', percent: 100 }, createdAt: now - 180 * MIN, startedAt: now - 180 * MIN, finishedAt: now - 142 * MIN }),
      makeRun('run_failed', { title: 'Invoice reminder tool', status: 'failed', input: { request: 'Reminds me of unpaid invoices.' }, error: { message: 'The checks still failed after 6 repair rounds: 2 of 14 tests fail.' }, progress: { phase: 'repair', percent: 80 }, createdAt: now - 1500 * MIN, startedAt: now - 1500 * MIN, finishedAt: now - 1450 * MIN }),
      makeRun('run_research', { kind: 'research', title: 'Which free models write the best code?', status: 'succeeded', input: { question: 'Which free models write the best code?' }, output: { answerMd: 'Two model families stand out [1].\n\n- **Qwen Coder**\n- **DeepSeek**', citations: [{ n: 1, title: 'Model comparison', uri: 'https://example.com/models' }] }, createdAt: now - 2900 * MIN, startedAt: now - 2900 * MIN, finishedAt: now - 2894 * MIN }),
    ],
    steps: /** @type {Record<string, any[]>} */ ({ run_done: [{ key: 'spec', status: 'done', attempt: 1, startedAt: now - 180 * MIN, finishedAt: now - 178 * MIN }, { key: 'gen:src/server.js', status: 'done', attempt: 1, startedAt: now - 170 * MIN, finishedAt: now - 168 * MIN }] }),
    events: /** @type {any[]} */ ([]),
    tasks: /** @type {any[]} */ ([]),
    projects: /** @type {any[]} */ ([
      { id: 'prj_shop', slug: 'repair-shop', name: 'Repair shop booking', kind: 'app', dir: '/home/me/autoforge/projects/repair-shop', stack: 'node-web', blueprint: null, status: 'verified', request: 'A page where customers book a repair appointment, and where I see the week.', summary: { description: 'Customers pick a free time and leave their number; the owner sees all bookings of the week.', run: { cmd: 'node', args: ['src/server.js'] }, todo: ['Set your opening hours in config.json.'], models: ['google/gemini-2.5-pro (21)'] }, lastRunId: 'run_done', createdAt: now - 180 * MIN, updatedAt: now - 142 * MIN },
      { id: 'prj_words', slug: 'word-count', name: 'Word counter', kind: 'capability', dir: '/home/me/autoforge/projects/word-count', stack: 'forge-capability', blueprint: null, status: 'unverified', request: 'A tool that counts words in text files.', summary: { description: 'Counts words, lines and characters of text files.', run: null, knownIssues: ['One test was skipped, because Python is not installed.'] }, lastRunId: null, createdAt: now - 4000 * MIN, updatedAt: now - 3990 * MIN },
    ]),
    files: /** @type {Record<string, Record<string, string>>} */ ({
      prj_shop: {
        'FORGE_REPORT.md': '# Build report: Repair shop booking\n\n**Verified** — every check listed below ran and passed.\n\n- Built: 2026-03-11 14:02 UTC\n- Model calls: 21 successful\n\n## Checks\n\n| Check | Result | Time |\n|---|---|---|\n| syntax | passed | 0.8 s |\n| unit tests | passed | 3.1 s |\n| smoke run | passed | 1.2 s |\n\n## How to run\n\n```bash\nnpm start\n```\n',
        'README.md': '# Repair shop booking\n\nRun `npm start`.\n', 'package.json': '{\n  "name": "repair-shop",\n  "type": "module"\n}\n',
        'src/server.js': "import http from 'node:http';\n\nhttp.createServer((req, res) => {\n  res.end('<h1>Book a repair</h1>');\n}).listen(process.env.PORT);\n",
        'src/lib/bookings.js': 'export const bookings = [];\n', 'test/bookings.test.js': "import test from 'node:test';\n",
      },
      prj_words: { 'capability.json': '{ "name": "word-count" }', 'index.js': 'export const tools = {};\n' },
    }),
    running: /** @type {Record<string, any>} */ ({}),
    workflows: /** @type {any[]} */ (['daily-research-digest', 'idea-to-backlog'].map((name, i) => {
      const definition = file(name);
      return { id: definition.id, name: definition.name, definition, enabled: i === 1, origin: { builtIn: true }, createdAt: now, updatedAt: now };
    })),
    capabilities: /** @type {any[]} */ ([
      { name: 'secret-scan', version: '1.1.0', kind: 'tool', dir: '/x', status: 'active', origin: { builtIn: true }, installedAt: now, validation: { ok: true, checks: [] }, manifest: { title: 'Secret scan', description: 'Finds passwords and keys that were left in the files of a project.', tools: [{ name: 'scan' }] } },
      { name: 'secret-scan', version: '1.0.0', kind: 'tool', dir: '/x', status: 'superseded', origin: { builtIn: true }, installedAt: now, validation: { ok: true, checks: [] }, manifest: { title: 'Secret scan', description: '', tools: [{ name: 'scan' }] } },
    ]),
    sources: /** @type {any[]} */ ([{ id: 'src_1', kind: 'url', uri: 'https://example.com/models', title: 'Model comparison', collection: 'default', bytes: 48_200, createdAt: now - 2894 * MIN }]),
    notes: /** @type {any[]} */ ([{ id: 'note_1', topic: 'models', question: 'Which free models write the best code?', answerMd: 'Two model families stand out [1].', citations: [{ n: 1, title: 'Model comparison', uri: 'https://example.com/models' }], collection: 'default', runId: 'run_research', createdAt: now - 2894 * MIN }]),
    /** Where a deep research searches. */
    tools: { webEnabled: true, sources: ownSources() },
    /** How far each deep research is; without an entry it has only begun. @type {Record<string, any>} */
    progress: {},
    backlog: /** @type {any[]} */ ([
      { id: 'blg_1', title: 'Newsletter page', kind: 'build', input: { request: 'A small page where people subscribe to my newsletter.' }, status: 'pending', priority: 0, runId: null, note: '', createdAt: now - 90 * MIN, updatedAt: now },
      { id: 'blg_2', title: 'Stock list', kind: 'build', input: { request: 'A list of the spare parts in my workshop, with a warning when something runs out.' }, status: 'pending', priority: 0, runId: null, note: '', createdAt: now - 80 * MIN, updatedAt: now },
    ]),
    roadmaps: /** @type {any[]} */ ([{
      name: 'deep-research', title: 'Tools for deep research', items: [
        makeRoadmapItem('wikipedia', 'installed', { attempts: 1, runId: 'run_done', projectId: 'prj_shop' }),
        makeRoadmapItem('openalex', 'building', { attempts: 1, runId: 'run_failed' }),
        makeRoadmapItem('crossref', 'waiting', { attempts: 1, notBefore: now + 300 * MIN, runId: 'run_failed', why: 'A check did not pass: a result has a date.' }),
        makeRoadmapItem('github', 'given up', { attempts: 3, runId: 'run_failed', why: 'No model answered in time.' }),
        makeRoadmapItem('arxiv', 'not started'),
      ],
    }]),
    lessons: /** @type {any[]} */ ([
      makeLesson('encode-output', { title: 'Encode foreign text where it is written', applies: ['ui', 'forms'], severity: 'high' }),
      makeLesson('count-the-tests', { title: 'An exit code of 0 does not show that a test ran', applies: ['testing'], kinds: ['any'], status: 'off' }),
    ]),
    skippedLessons: /** @type {any[]} */ ([]),
    usage: { calls: 148, okCalls: 141, promptTokens: 412_000, completionTokens: 96_500 },
  };
}

/**
 * @param {{ configured?: boolean }} [options] `configured: false` starts without any provider (first run)
 */
export async function startMockDashboard({ configured = true } = {}) {
  const state = initialState(configured);
  const token = 'test-token';
  let nextId = 1;
  /** @type {Array<{ method: string, path: string, body: any }>} */
  const requests = [];
  /** @type {Set<http.ServerResponse>} */
  const streams = new Set();
  /** Answers to replace the normal one, once each: `POST /api/runs` → { status, error }. @type {Map<string, any>} */
  const failures = new Map();

  /** @param {string} topic @param {any} payload */
  const emit = (topic, payload) => {
    for (const res of streams) res.write(`event: ${topic}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  /** @param {any[]} list @param {string} id @param {string} what */
  const find = (list, id, what) => {
    const found = list.find((x) => x.id === id);
    if (!found) throw new HttpError(404, 'E_NOT_FOUND', `Not found: ${what} ${id}`);
    return found;
  };
  /** @param {string} runId @param {string} message @param {string} [level] @param {boolean} [live] */
  const log = (runId, message, level = 'info', live = true) => {
    const event = { id: nextId++, runId, ts: Date.now(), level, type: 'log', message, data: {} };
    state.events.push(event);
    if (live) emit('run.event', event);
    return event;
  };
  /** @param {string} id @param {any} patch */
  const updateRun = (id, patch) => {
    const run = Object.assign(find(state.runs, id, 'run'), patch, { updatedAt: Date.now() });
    if (patch.progress) emit('run.progress', { runId: id, progress: patch.progress });
    if (patch.status) emit('run.status', { runId: id, status: patch.status });
    return run;
  };
  /** @param {string} runId @param {any} request */
  const ask = (runId, request) => {
    const task = { id: `tsk_${nextId++}`, runId, stepKey: 'gate', status: 'pending', answer: null, answeredVia: null, createdAt: Date.now(), answeredAt: null, ...request };
    state.tasks.push(task);
    updateRun(runId, { status: 'waiting_human', waitReason: request.title });
    emit('human.requested', { taskId: task.id, runId, title: task.title, kind: task.kind });
    return task;
  };
  /** @param {any} spec */
  const addRun = (spec) => {
    const run = makeRun(`run_${nextId++}`, spec);
    state.runs.unshift(run);
    emit('run.status', { runId: run.id, status: run.status });
    return run;
  };

  const status = () => {
    const count = (/** @type {string} */ s) => state.runs.filter((r) => r.status === s).length;
    const pending = state.backlog.filter((b) => b.status === 'pending').length;
    return {
      version: '1.0.0', node: process.version, home: '/home/me/autoforge/data',
      scheduler: { ...state.scheduler, activeRuns: count('running'), queuedRuns: count('queued'), waitingHuman: count('waiting_human'), waitingQuota: count('waiting_quota'), pendingBacklog: pending },
      llm: { routes: state.routeStates, today: state.usage, nextAvailableAt: { plan: null, code: null, review: null, fast: null, chat: null }, configured: Object.values(state.routes).some((/** @type {any} */ r) => r.length > 0) },
      counts: { runs: {}, projects: state.projects.length, humanPending: state.tasks.filter((t) => t.status === 'pending').length, backlogPending: pending },
    };
  };
  /** @param {any} p */
  const testResult = (p) => (p.key === 'bad-key'
    ? { ok: false, detail: `${p.label} rejected the key (HTTP 401). Check that you pasted the right key.`, models: [], latencyMs: 12, probe: null }
    : { ok: true, detail: 'Connected. 3 models available.', models: ['auto:smart', 'auto:fast', 'gemini-2.5-pro'], latencyMs: 12, probe: state.probe ?? { answered: true, summary: '', keyProblem: null, models: [{ model: 'auto', state: 'answers', text: 'auto: answers.' }] } });
  /** @param {any} p */
  const publicProvider = ({ key: _key, ...p }) => p;
  /** @param {any} definition */
  const checkWorkflow = (definition) => {
    const errors = [];
    if (!definition?.name) errors.push({ path: 'name', message: 'is required' });
    if (!Array.isArray(definition?.steps) || definition.steps.length === 0) errors.push({ path: 'steps', message: 'needs at least one step' });
    if (errors.length > 0) throw new HttpError(400, 'E_VALIDATION', 'The workflow is not valid.', { errors });
  };
  /** @param {any} l */
  const lessonOf = ({ status: _status, origin: _origin, accepted: _accepted, ...lesson }) => lesson;
  /** The dashboard says what it showed; the server refuses when that is no longer so. @param {any} l @param {any} shown */
  const assertShown = (l, { shownHash, shownStatus }) => {
    if (shownHash === lessonHash(lessonOf(l)) && shownStatus === l.status) return;
    throw new HttpError(409, 'E_CONFLICT', `Nothing was changed: the lesson "${l.id}" is not what was shown any more. Look at it again.`);
  };
  /** @param {any} l */
  const wholeLesson = (l) => ({ lesson: { ...l, hash: lessonHash(lessonOf(l)), markdown: renderLesson(lessonOf(l)) } });
  /** @param {any} p */
  const withRunning = (p) => ({ ...p, running: state.running[p.id] ?? null });
  /** Like the real server: one run at a time per project. @param {string} id @param {any} input @param {string} title */
  const startWork = (id, input, title) => {
    const project = find(state.projects, id, 'project');
    if (state.runs.some((r) => r.projectId === id && !TERMINAL.includes(r.status))) throw new HttpError(409, 'E_CONFLICT', `"${project.name}" is still being worked on.`);
    return { run: addRun({ title: `${project.name}: ${title}`, projectId: id, input }) };
  };
  /** Like the real server: the place in the list must still hold what the person saw. @param {string} id @param {number} unmet @param {string} [quote] */
  const unmetOf = (id, unmet, quote) => {
    const entry = find(state.projects, id, 'project').summary.growth.unmet[unmet];
    if (!entry || (quote !== undefined && quote !== entry.quote)) throw new HttpError(409, 'E_CONFLICT', 'The wishes that were not built have changed since.');
    return entry.quote;
  };
  /** @param {any} roadmap */
  const withCounts = (roadmap) => ({ ...roadmap, installed: roadmap.items.filter((/** @type {any} */ i) => i.state === 'installed').length, total: roadmap.items.length });
  /** @param {string} name */
  const roadmapOf = (name) => {
    const roadmap = state.roadmaps.find((r) => r.name === name);
    if (!roadmap) throw new HttpError(404, 'E_NOT_FOUND', `Not found: roadmap ${name}`);
    return withCounts(roadmap);
  };
  /** @param {string} name @param {string[]} from @param {string} to */
  const changeItems = (name, from, to) => {
    for (const item of roadmapOf(name).items) if (from.includes(item.state)) item.state = to;
    return roadmapOf(name);
  };
  const childOf = (/** @type {string} */ id) => state.runs.filter((r) => r.parentRunId === id);

  /** Method, path pattern (`:x` = one segment), handler. @type {Array<[string, string, (p: string[], body: any, q: URLSearchParams) => any]>} */
  const routes = [
    ['GET', '/api/status', () => status()],
    ['GET', '/api/providers', () => ({ providers: state.providers.map(publicProvider), presets: PROVIDER_PRESETS, routes: state.routes })],
    ['POST', '/api/providers', (_p, body) => {
      const preset = /** @type {any} */ (PROVIDER_PRESETS.find((x) => x.id === body.preset));
      const id = body.id ?? preset?.id;
      let provider = state.providers.find((x) => x.id === id);
      if (!provider) state.providers.push((provider = { id, kind: preset?.kind ?? 'openai', label: preset?.label ?? id, baseUrl: preset?.baseUrl ?? '', enabled: true, hasKey: false, keyHint: '', options: { ...preset?.options } }));
      for (const k of ['label', 'baseUrl', 'enabled']) if (body[k] !== undefined) provider[k] = body[k];
      if (body.options) provider.options = { ...provider.options, ...body.options };
      if (body.apiKey !== undefined) Object.assign(provider, { key: body.apiKey, hasKey: body.apiKey !== '', keyHint: body.apiKey ? `••••${body.apiKey.slice(-4)}` : '' });
      const test = testResult(provider);
      if (test.ok) {
        provider.options = { ...provider.options, models: test.models, modelsFetchedAt: Date.now() };
        for (const role of Object.keys(state.routes)) if (state.routes[role].length === 0) state.routes[role] = [{ provider: id, model: role === 'fast' ? 'auto:fast' : 'auto:smart' }];
      }
      return { provider: publicProvider(provider), test };
    }],
    ['POST', '/api/providers/:id/test', ([id]) => testResult(find(state.providers, id, 'provider'))],
    ['DELETE', '/api/providers/:id', ([id]) => {
      state.providers.splice(state.providers.indexOf(find(state.providers, id, 'provider')), 1);
      for (const role of Object.keys(state.routes)) state.routes[role] = state.routes[role].filter((/** @type {any} */ r) => r.provider !== id);
      return { ok: true };
    }],
    ['PUT', '/api/routes', (_p, body) => ({ routes: (state.routes = body.routes) })],
    ['GET', '/api/settings', () => ({ settings: state.settings, defaults: DEFAULT_SETTINGS })],
    ['PUT', '/api/settings/:key', ([key], body) => ({ key, value: (state.settings[key] = body.value) })],
    ['GET', '/api/runs', (_p, _b, q) => {
      const wanted = q.get('status')?.split(',') ?? [];
      const kind = q.get('kind');
      return { runs: state.runs.filter((r) => (wanted.length === 0 || wanted.includes(r.status)) && (!kind || r.kind === kind)).sort((a, b) => b.createdAt - a.createdAt).slice(0, Number(q.get('limit') ?? 50)) };
    }],
    ['POST', '/api/runs', (_p, body) => ({ run: addRun({ kind: body.kind, title: body.title ?? body.input.name ?? body.input.request, input: body.input, ignoreWindow: body.ignoreWindow === true }) })],
    ['GET', '/api/runs/:id', ([id]) => {
      const run = find(state.runs, id, 'run');
      return { run, steps: state.steps[id] ?? [], humanTasks: state.tasks.filter((t) => t.runId === id), children: childOf(id), project: state.projects.find((p) => p.id === run.projectId) ?? null };
    }],
    ['GET', '/api/runs/:id/events', ([id], _b, q) => ({ events: state.events.filter((e) => e.runId === id && e.id > Number(q.get('after') ?? 0)).slice(0, Number(q.get('limit') ?? 500)) })],
    ['POST', '/api/runs/:id/:action', ([id, action]) => {
      const run = find(state.runs, id, 'run');
      if (action === 'cancel') return { run: updateRun(id, { status: 'cancelled', finishedAt: Date.now() }) };
      if (TERMINAL.includes(run.status) && action !== 'retry') throw new HttpError(409, 'E_CONFLICT', `Run ${id} already ${run.status}`);
      if (action === 'pause') return { run: updateRun(id, { status: 'paused' }) };
      if (action === 'resume' || action === 'retry') return { run: updateRun(id, { status: 'queued', error: null, finishedAt: null }) };
      throw new HttpError(404, 'E_NOT_FOUND', 'Not found');
    }],
    ['GET', '/api/human-tasks', (_p, _b, q) => ({ tasks: state.tasks.filter((t) => t.status === (q.get('status') ?? t.status)).map((t) => ({ ...t, runTitle: state.runs.find((r) => r.id === t.runId)?.title ?? '' })) })],
    ['POST', '/api/human-tasks/:id/answer', ([id], body) => {
      const task = find(state.tasks, id, 'human task');
      if (task.status !== 'pending') throw new HttpError(409, 'E_CONFLICT', `This request was already ${task.status}`);
      Object.assign(task, { status: 'answered', answer: body.answer, answeredVia: 'dashboard', answeredAt: Date.now() });
      emit('human.answered', { taskId: id, runId: task.runId });
      updateRun(task.runId, { status: 'queued', waitReason: null });
      return { task };
    }],
    ['GET', '/api/projects', () => ({ projects: state.projects.map(withRunning) })],
    ['GET', '/api/projects/:id', ([id]) => {
      const project = find(state.projects, id, 'project');
      const live = state.runs.find((r) => r.projectId === id && !TERMINAL.includes(r.status));
      const questions = state.tasks.filter((t) => t.runId === live?.id).map((t) => ({ id: t.id, title: t.title, status: t.status }));
      return { questions, project, files: Object.keys(state.files[id] ?? {}).sort(), process: state.running[id] ? { running: true, ...state.running[id], recentOutput: 'Listening\n' } : { running: false }, runs: state.runs.filter((r) => r.projectId === id) };
    }],
    ['GET', '/api/projects/:id/file', ([id], _b, q) => {
      const file = q.get('path') ?? '';
      const content = Object.hasOwn(state.files[id] ?? {}, file) ? state.files[id][file] : undefined;
      if (content === undefined) throw new HttpError(404, 'E_NOT_FOUND', `Not found: file ${file}`);
      return { path: file, content, truncated: false };
    }],
    ['POST', '/api/projects/:id/start', ([id]) => (state.running[id] = { port: 5123, url: 'http://localhost:5123', pid: 1 })],
    ['POST', '/api/projects/:id/stop', ([id]) => ({ ok: delete state.running[id] })],
    ['POST', '/api/projects/:id/incorporate', () => ({ capability: { name: 'word-count', version: '1.0.0' } })],
    ['POST', '/api/projects/:id/steps', ([id], { quote, ...body }) => {
      const wish = body.unmet === undefined ? body.wish : unmetOf(id, body.unmet, quote);
      return startWork(id, { step: { project: id, ...body, ...(wish === undefined ? {} : { wish }) } }, wish ?? 'build what is missing');
    }],
    ['POST', '/api/projects/:id/steps/strike', ([id], { unmet, quote }) => startWork(id, { strike: { project: id, unmet, quote: unmetOf(id, unmet, quote) } }, `not needed: ${unmetOf(id, unmet, quote)}`)],
    ['POST', '/api/projects/:id/check', ([id]) => startWork(id, { check: { project: id } }, 'check again')],
    ['DELETE', '/api/projects/:id', ([id], _b, q) => {
      const project = find(state.projects, id, 'project');
      const filesDeleted = q.get('files') === '1';
      project.status = 'archived';
      return { ok: true, filesDeleted, dir: project.dir, message: filesDeleted ? 'Its files were deleted.' : `Its files are still in ${project.dir} .` };
    }],
    ['GET', '/api/lessons', (_p, _b, q) => {
      const list = (/** @type {string} */ name) => q.get(name)?.split(',').filter(Boolean) ?? [];
      const count = (/** @type {string} */ s) => state.lessons.filter((l) => l.status === s).length;
      const found = state.lessons.filter((l) => (list('status').length === 0 || list('status').includes(l.status))
        && (list('tag').length === 0 || list('tag').some((t) => l.applies.includes(t)))
        && (list('kind').length === 0 || l.kinds.includes('any') || list('kind').some((k) => l.kinds.includes(k)))
        && JSON.stringify(l).toLowerCase().includes((q.get('q') ?? '').toLowerCase()));
      return { lessons: found.map((l) => ({ ...l, hash: lessonHash(lessonOf(l)) })), counts: { proposed: count('proposed'), active: count('active'), off: count('off') }, skipped: state.skippedLessons, settings: state.settings['lessons.defaults'] };
    }],
    ['GET', '/api/lessons/:id', ([id]) => wholeLesson(find(state.lessons, id, 'lesson'))],
    ['POST', '/api/lessons', (_p, body) => {
      const lesson = { ...parseLesson(body.markdown), status: 'active', origin: { type: 'person' }, accepted: true };
      state.lessons.push(lesson);
      return wholeLesson(lesson);
    }],
    ['POST', '/api/lessons/match', (_p, body) => ({
      enabled: state.settings['lessons.defaults'].enabled,
      matches: matchLessons(state.lessons.filter((l) => l.status === 'active').map(lessonOf), { text: body.text, kind: body.kind })
        .map(({ lesson, score, why }) => ({ id: lesson.id, title: lesson.title, severity: lesson.severity, tags: lesson.applies, score, why })),
    })],
    ['PUT', '/api/lessons/settings', (_p, body) => ({ key: 'lessons.defaults', value: Object.assign(state.settings['lessons.defaults'], body.value) })],
    ['POST', '/api/lessons/:id/status', ([id], body) => {
      const lesson = find(state.lessons, id, 'lesson');
      assertShown(lesson, body);
      return wholeLesson(Object.assign(lesson, { status: body.status, accepted: lesson.accepted || body.status === 'active' }));
    }],
    ['DELETE', '/api/lessons/:id', ([id], _b, q) => {
      const lesson = find(state.lessons, id, 'lesson');
      assertShown(lesson, { shownHash: q.get('shownHash'), shownStatus: q.get('shownStatus') });
      if (lesson.origin.type === 'builtin') throw new HttpError(409, 'E_CONFLICT', `"${id}" is a built-in lesson and cannot be removed; switch it off instead.`);
      state.lessons.splice(state.lessons.indexOf(lesson), 1);
      return { ok: true };
    }],
    ['GET', '/api/workflows', () => ({ workflows: state.workflows, upcoming: state.workflows.filter((w) => w.enabled).flatMap((w) => (w.definition.triggers ?? []).filter((/** @type {any} */ t) => t.type === 'schedule').map((/** @type {any} */ t) => ({ workflowId: w.id, name: w.name, at: Date.now() + 600 * MIN, cron: t.cron }))) })],
    ['POST', '/api/workflows', (_p, body) => {
      checkWorkflow(body.definition);
      const workflow = { id: body.definition.id, name: body.definition.name, definition: body.definition, enabled: body.enabled ?? true, origin: {}, createdAt: Date.now(), updatedAt: Date.now() };
      state.workflows.push(workflow);
      return { workflow };
    }],
    ['POST', '/api/workflows/generate', (_p, body) => ({ definition: { id: 'generated', name: 'Generated workflow', description: body.description, triggers: [{ type: 'schedule', cron: '0 8 * * 1-5' }], steps: [{ id: 'look', type: 'research', question: 'What is new?' }, { id: 'ok', type: 'human', kind: 'approval', title: 'Keep it?' }] }, notes: 'Runs on **weekdays** only.' })],
    ['PUT', '/api/workflows/:id', ([id], body) => {
      const workflow = find(state.workflows, id, 'workflow');
      if (body.definition) {
        checkWorkflow(body.definition);
        Object.assign(workflow, { definition: body.definition, name: body.definition.name });
      }
      if (body.enabled !== undefined) workflow.enabled = body.enabled;
      return { workflow };
    }],
    ['DELETE', '/api/workflows/:id', ([id]) => ({ ok: state.workflows.splice(state.workflows.indexOf(find(state.workflows, id, 'workflow')), 1).length === 1 })],
    ['POST', '/api/workflows/:id/run', ([id], body) => ({ run: addRun({ kind: 'workflow', title: find(state.workflows, id, 'workflow').name, workflowId: id, input: body.input ?? {} }) })],
    ['GET', '/api/capabilities', () => ({
      // Like the real server: the version in use says where a rollback would lead.
      capabilities: state.capabilities.map((c) => ({
        ...c,
        rollbackTo: c.status === 'superseded' ? null
          : state.capabilities.find((x) => x.name === c.name && x.status === 'superseded')?.version ?? null,
      })),
      tools: [{ name: 'fs.read', description: 'Read a text file of the project.', risk: 'safe', source: 'builtin' }, { name: 'shell.run', description: 'Run an allowed program in the project folder.', risk: 'exec', source: 'builtin' }, { name: 'cap.secret-scan.scan', description: 'Scan the text files of a project.', risk: 'safe', source: 'capability:secret-scan' }],
      blueprints: [{ name: 'support-site', version: '1.0.0', title: 'Small-business website with support chat', description: 'Public pages, live chat, order tracking and an admin dashboard.', source: 'builtin' }],
    })],
    ['POST', '/api/capabilities/:name/:action', ([name, action]) => {
      const c = state.capabilities.find((x) => x.name === name && x.status !== 'superseded');
      if (action !== 'rollback') c.status = action === 'enable' ? 'active' : 'disabled';
      return { capability: c };
    }],
    ['DELETE', '/api/capabilities/:name', ([name]) => ({ ok: Boolean((state.capabilities = state.capabilities.filter((c) => c.name !== name))) })],
    ['GET', '/api/research/search', (_p, _b, q) => ({ hits: /model/i.test(q.get('q') ?? '') ? [{ chunkId: 1, sourceId: 'src_1', title: 'Model comparison', uri: 'https://example.com/models', collection: 'default', snippet: `…the best free [models] for code ${XSS.image} are…`, text: 'the best free models for code are…', score: 3 }] : [] })],
    ['GET', '/api/research/sources', (_p, _b, q) => {
      const offset = Number(q.get('offset') ?? 0);
      return {
        sources: state.sources.slice(offset, offset + Number(q.get('limit') ?? 100)),
        stats: { sources: state.sources.length, chunks: 9, notes: state.notes.length, collections: ['default'], lessons: state.lessons.filter((l) => l.status === 'active').length },
      };
    }],
    ['POST', '/api/research/sources', (_p, body) => {
      const source = { id: `src_${nextId++}`, kind: body.url ? 'url' : 'text', uri: body.url ?? 'text:1', title: body.title ?? body.url, collection: 'default', bytes: 900, createdAt: Date.now() };
      state.sources.unshift(source);
      return { source };
    }],
    ['DELETE', '/api/research/sources/:id', ([id]) => ({ ok: Boolean((state.sources = state.sources.filter((s) => s.id !== id))) })],
    ['GET', '/api/research/notes', () => ({ notes: state.notes })],
    ['POST', '/api/research/ask', (_p, body) => ({ run: addRun({ kind: 'research', title: body.question, input: body }) })],
    ['GET', '/api/research/runs/:id', ([id]) => {
      const run = find(state.runs, id, 'research');
      const begun = { pagesRead: 0, points: null, calls: { used: 0, most: 40 } };
      return { run, progress: run.input.depth === 'deep' ? state.progress[id] ?? begun : null };
    }],
    ['GET', '/api/research/tools', () => state.tools],
    ['POST', '/api/research/tools/:id/wake', ([id]) => ({ source: Object.assign(find(state.tools.sources, id, 'source'), { state: 'ready', restUntil: null, why: '', canWake: false }) })],
    ['GET', '/api/backlog', () => ({ items: [...state.backlog].sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt) })],
    ['POST', '/api/backlog', (_p, body) => {
      const item = { id: `blg_${nextId++}`, title: body.title ?? body.request, kind: 'build', input: { request: body.request, mode: body.mode }, status: 'pending', priority: body.priority ?? 0, runId: null, note: '', createdAt: Date.now(), updatedAt: Date.now() };
      state.backlog.push(item);
      return { item };
    }],
    ['PATCH', '/api/backlog/:id', ([id], body) => ({ item: Object.assign(find(state.backlog, id, 'backlog item'), body) })],
    ['DELETE', '/api/backlog/:id', ([id]) => ({ ok: Boolean((state.backlog = state.backlog.filter((b) => b.id !== id))) })],
    ['GET', '/api/roadmaps', () => ({ roadmaps: state.roadmaps.map(withCounts) })],
    ['GET', '/api/roadmaps/:name', ([name]) => ({ roadmap: roadmapOf(name) })],
    ['POST', '/api/roadmaps/:name/start', ([name]) => ({ roadmap: changeItems(name, ['not started', 'skipped'], 'waiting') })],
    ['POST', '/api/roadmaps/:name/stop', ([name]) => ({ roadmap: changeItems(name, ['waiting'], 'skipped') })],
    ['POST', '/api/roadmaps/:name/items/:key/retry', ([name, key]) => {
      const item = roadmapOf(name).items.find((/** @type {any} */ i) => i.key === key);
      if (!item) throw new HttpError(404, 'E_NOT_FOUND', `Not found: item ${key}`);
      Object.assign(item, { state: 'waiting', attempts: 0, notBefore: null, why: '' });
      return { roadmap: roadmapOf(name) };
    }],
    ['GET', '/api/usage', () => ({ today: state.usage, byDay: [], byModel: [], freellmapi: { month: '2026-03', requests: 2210, tokens: 5_100_000, resetsAt: 0 } })],
  ];

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (url.searchParams.get('token') === token) {
      res.writeHead(302, { 'Set-Cookie': `forge_session=${token}; HttpOnly; SameSite=Strict; Path=/`, Location: '/' }).end();
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      serveStatic(url.pathname, res);
      return;
    }
    if (!state.signedIn || !(req.headers.cookie ?? '').includes(`forge_session=${token}`)) throw new HttpError(401, 'E_AUTH', 'Not signed in.');
    if (url.pathname === '/api/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': hello\n\n');
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw === '' ? {} : JSON.parse(raw);
    const method = req.method ?? 'GET';
    requests.push({ method, path: url.pathname, body });
    const failure = failures.get(`${method} ${url.pathname}`);
    if (failure) {
      failures.delete(`${method} ${url.pathname}`);
      throw new HttpError(failure.status, failure.code ?? 'E_UNEXPECTED', failure.message, failure.details);
    }
    if (method === 'GET' && /^\/api\/projects\/[^/]+\/download$/.test(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="project.zip"' }).end('PK');
      return;
    }
    const parts = url.pathname.split('/');
    for (const [m, pattern, handler] of routes) {
      const want = pattern.split('/');
      if (m !== method || want.length !== parts.length || !want.every((w, i) => w.startsWith(':') || w === parts[i])) continue;
      const params = parts.filter((_, i) => want[i].startsWith(':')).map(decodeURIComponent);
      const text = JSON.stringify(handler(params, body, url.searchParams));
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(text);
      return;
    }
    throw new HttpError(404, 'E_NOT_FOUND', `Not found: ${method} ${url.pathname}`);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.end();
      const error = { code: err.code ?? 'E_UNEXPECTED', message: err.message, details: err.details ?? {} };
      return res.writeHead(err.status ?? (err instanceof ValidationError ? 400 : 500), { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    /** Opening it signs the browser in. */
    signInUrl: `${origin}/?token=${token}`,
    state, requests, failures, emit, log, updateRun, ask, addRun,
    /** Cut the live connections, as a restart of the daemon does. */
    dropStreams() {
      for (const res of streams) res.destroy();
    },
    streamCount: () => streams.size,
    async close() {
      for (const res of streams) res.destroy();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** @typedef {Awaited<ReturnType<typeof startMockDashboard>>} MockDashboard */

/** @param {string} pathname @param {http.ServerResponse} res */
function serveStatic(pathname, res) {
  const asset = pathname.startsWith('/ui/') ? path.resolve(UI_DIR, decodeURIComponent(pathname.slice(4))) : path.join(UI_DIR, 'index.html');
  if (!asset.startsWith(path.resolve(UI_DIR) + path.sep) || !fs.existsSync(asset)) {
    res.writeHead(404).end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': `${TYPES[path.extname(asset)] ?? 'text/plain'}; charset=utf-8`, 'Cache-Control': 'no-store' });
  res.end(fs.readFileSync(asset));
}
