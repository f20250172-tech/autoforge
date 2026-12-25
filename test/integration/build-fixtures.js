// @ts-check
/**
 * A small project and a scripted model that builds it, shared by the build tests. Only the model is scripted: every
 * gate (syntax check, import smoke, node:test, server smoke) is real.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEngine } from '../../src/engine/engine.js';
import { createEventBus } from '../../src/core/events.js';
import { createLogger } from '../../src/core/log.js';
import { createSettingsStore } from '../../src/core/settings.js';
import { systemClock } from '../../src/core/clock.js';
import { resolvePaths, ensureDirs } from '../../src/core/paths.js';
import { openDatabase } from '../../src/core/db.js';
import { createMockLlm } from '../../src/llm/mock.js';
import { createProjectStore } from '../../src/builder/projects.js';
import { registerBuildKind } from '../../src/builder/pipeline.js';
import { createLessonStore } from '../../src/lessons/store.js';
import { useTempDir } from '../helpers/tmp.js';

export const F = '```';
/** @param {string} p @param {string} body */
export const fileAnswer = (p, body) => `Here is the file.\n\n${p}\n${F}js\n${body.trim()}\n${F}\nEND_OF_FILE\n`;

export const SPEC = {
  title: 'Click Counter',
  summary: 'A tiny web app that shows a counter and lets people increase it through a JSON API.',
  stack: 'node-web',
  features: [
    { id: 'F1', title: 'Counter logic', description: 'A counter that starts at zero and can be increased.', acceptance: ['A new counter reads 0', 'Incrementing by 2 then reading returns 2'] },
    { id: 'F2', title: 'HTTP API', description: 'The counter is exposed over HTTP.', acceptance: ['GET /api/count returns {"count":0} at start', 'POST /api/increment increases the count by one'] },
  ],
  assumptions: ['The counter is kept in memory.'],
};

export const PLAN = {
  overview: 'A small node:http app with an in-memory counter module, a static page and tests for both modules.',
  testStrategy: 'Unit test for the counter, HTTP test for the app.',
  files: [
    { path: 'src/counter.js', purpose: 'In-memory counter with get and increment.', kind: 'source', exports: ['createCounter(start = 0) → { get(), increment(by = 1) }'], dependsOn: [], approxLines: 20, covers: ['F1'] },
    { path: 'test/counter.test.js', purpose: 'Unit tests of the counter module.', kind: 'test', exports: [], dependsOn: ['src/counter.js'], approxLines: 25, covers: ['F1'] },
    { path: 'src/app.js', purpose: 'createApp({ dataDir }) with /healthz, /api/count, /api/increment and the static page.', kind: 'source', exports: ['createApp({ dataDir }) → http.Server'], dependsOn: ['src/counter.js'], approxLines: 60, covers: ['F2'] },
    { path: 'test/app.test.js', purpose: 'HTTP tests of the API.', kind: 'test', exports: [], dependsOn: ['src/app.js'], approxLines: 40, covers: ['F2'] },
    { path: 'server.js', purpose: 'Entry point that starts the server.', kind: 'source', exports: [], dependsOn: ['src/app.js'], approxLines: 15, covers: ['F2'] },
    { path: 'public/index.html', purpose: 'Page that shows the counter and a button.', kind: 'asset', exports: [], dependsOn: ['src/app.js'], approxLines: 30, covers: ['F2'] },
  ],
};

export const COUNTER_BAD = `
export function createCounter(start = 0) {
  let n = start;
  return {
    get: () => n,
    increment(by = 1) {
      const before = n;
      n += by;
      return before;
    },
  };
}`;
export const COUNTER_GOOD = COUNTER_BAD.replace('const before = n;\n      n += by;\n      return before;', 'n += by;\n      return n;');

export const COUNTER_TEST = `
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCounter } from '../src/counter.js';

test('a new counter reads 0', () => {
  assert.equal(createCounter().get(), 0);
});

test('increment returns and stores the new value', () => {
  const c = createCounter();
  assert.equal(c.increment(2), 2);
  assert.equal(c.get(), 2);
});`;

export const APP = `
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCounter } from './counter.js';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp({ dataDir } = {}) {
  const counter = createCounter();
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/healthz') return json(200, { ok: true });
    if (url.pathname === '/api/count' && req.method === 'GET') return json(200, { count: counter.get() });
    if (url.pathname === '/api/increment' && req.method === 'POST') return json(200, { count: counter.increment() });
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(path.join(PUBLIC, 'index.html')));
    }
    return json(404, { error: 'not found' });
  });
}`;

export const APP_TEST = `
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

test('the API counts', async (t) => {
  const server = createApp({ dataDir: '.' }).listen(0);
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  assert.deepEqual(await (await fetch(base + '/api/count')).json(), { count: 0 });
  assert.deepEqual(await (await fetch(base + '/api/increment', { method: 'POST' })).json(), { count: 1 });
  assert.equal((await fetch(base + '/nope')).status, 404);
});`;

export const SERVER = `
import { createApp } from './src/app.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const server = createApp({ dataDir: process.env.DATA_DIR ?? './data' }).listen(port, host, () => {
  console.log('listening on http://' + host + ':' + port);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));`;

export const INDEX = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Click Counter</title></head>
<body><h1>Count: <span id="count">0</span></h1><button id="inc">+1</button></body>
</html>`;

const STARTERS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'starters');

/**
 * @param {import('node:test').TestContext} t
 * @param {{ llm?: any, lessons?: any[], starters?: boolean }} [options] `llm`: use another router; `lessons`: with a
 *   lesson store that holds these as active lessons; `starters`: with the starters of test/fixtures
 */
export function setup(t, options = {}) {
  const root = useTempDir(t, 'forge-build-');
  if (options.starters) fs.cpSync(STARTERS, path.join(root, 'starters'), { recursive: true });
  const paths = resolvePaths({ root, home: path.join(root, 'data'), env: {} });
  ensureDirs(paths);
  const clock = systemClock;
  const db = openDatabase(':memory:', clock);
  const logger = createLogger({ scope: 'test', level: 'error' });
  const llm = options.llm ?? createMockLlm();
  /** @type {Map<string, any>} */
  const blueprints = new Map();
  /** @type {any} */
  const services = {
    paths,
    clock,
    logger,
    db,
    bus: createEventBus(),
    settings: createSettingsStore(db, clock),
    llm,
    research: { search: () => [] },
    blueprints: {
      get: (/** @type {string} */ name) => blueprints.get(name),
      match: (/** @type {string} */ request) => {
        for (const bp of blueprints.values()) if (bp.manifest.keywords.every((/** @type {string} */ k) => request.toLowerCase().includes(k))) return { blueprint: bp, score: 0.9, matched: bp.manifest.keywords };
        return null;
      },
    },
  };
  if (options.lessons) {
    const builtinDir = path.join(root, 'lessons');
    fs.mkdirSync(builtinDir);
    services.lessons = createLessonStore({ db, builtinDir, clock, logger });
    for (const lesson of options.lessons) services.lessons.add(lesson, { origin: { type: 'person' }, status: 'active' });
  }
  services.projects = createProjectStore({ db, clock, paths });
  const engine = createEngine({ db, bus: services.bus, clock, logger, getServices: () => services, sleepFn: async () => {} });
  services.engine = engine;
  registerBuildKind(engine);
  t.after(async () => {
    await engine.shutdown();
    db.close();
  });
  return { engine, llm, services, blueprints, root };
}

/** @param {ReturnType<typeof createMockLlm>} llm @param {{ badCounterFirst?: boolean }} [options] */
export function script(llm, options = {}) {
  llm.on({ purpose: 'build.spec' }, () => JSON.stringify(SPEC));
  llm.on({ purpose: 'build.plan' }, () => `Here is the plan:\n${F}json\n${JSON.stringify(PLAN, null, 1)}\n${F}`);
  llm.on({ purpose: 'build.test', match: /path: test\/counter\.test\.js/ }, () => fileAnswer('test/counter.test.js', COUNTER_TEST));
  llm.on({ purpose: 'build.test', match: /path: test\/app\.test\.js/ }, () => fileAnswer('test/app.test.js', APP_TEST));
  if (options.badCounterFirst) llm.on({ purpose: 'build.source', match: /path: src\/counter\.js/ }, () => fileAnswer('src/counter.js', COUNTER_BAD), 1);
  llm.on({ purpose: /build\.(source|repair|fresh)/, match: /path: src\/counter\.js/ }, () => fileAnswer('src/counter.js', COUNTER_GOOD));
  llm.on({ purpose: 'build.source', match: /path: src\/app\.js/ }, () => fileAnswer('src/app.js', APP));
  llm.on({ purpose: 'build.source', match: /path: server\.js/ }, () => fileAnswer('server.js', SERVER));
  llm.on({ purpose: 'build.source', match: /path: public\/index\.html/ }, () => `public/index.html\n${F}html\n${INDEX}\n${F}\nEND_OF_FILE`);
  llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'approve', issues: [] }));
}
