// @ts-check
/**
 * End-to-end builds with a scripted model: every gate (syntax check, import smoke, node:test, server smoke) is real.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createEngine } from '../../src/engine/engine.js';
import { createEventBus } from '../../src/core/events.js';
import { createLogger } from '../../src/core/log.js';
import { createSettingsStore } from '../../src/core/settings.js';
import { systemClock } from '../../src/core/clock.js';
import { resolvePaths, ensureDirs } from '../../src/core/paths.js';
import { openDatabase } from '../../src/core/db.js';
import { LlmUnavailableError } from '../../src/core/errors.js';
import { createMockLlm } from '../../src/llm/mock.js';
import { createProjectStore } from '../../src/builder/projects.js';
import { registerBuildKind, enforceNoInvent } from '../../src/builder/pipeline.js';
import { validatePlan, orderFiles } from '../../src/builder/scratch.js';
import { getStack } from '../../src/builder/stacks.js';
import { parseTap } from '../../src/builder/gates.js';
import { useTempDir } from '../helpers/tmp.js';

const F = '```';
/** @param {string} p @param {string} body */
const fileAnswer = (p, body) => `Here is the file.\n\n${p}\n${F}js\n${body.trim()}\n${F}\nEND_OF_FILE\n`;

const SPEC = {
  title: 'Click Counter',
  summary: 'A tiny web app that shows a counter and lets people increase it through a JSON API.',
  stack: 'node-web',
  features: [
    { id: 'F1', title: 'Counter logic', description: 'A counter that starts at zero and can be increased.', acceptance: ['A new counter reads 0', 'Incrementing by 2 then reading returns 2'] },
    { id: 'F2', title: 'HTTP API', description: 'The counter is exposed over HTTP.', acceptance: ['GET /api/count returns {"count":0} at start', 'POST /api/increment increases the count by one'] },
  ],
  assumptions: ['The counter is kept in memory.'],
};

const PLAN = {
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

const COUNTER_BAD = `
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
const COUNTER_GOOD = COUNTER_BAD.replace('const before = n;\n      n += by;\n      return before;', 'n += by;\n      return n;');

const COUNTER_TEST = `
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

const APP = `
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

const APP_TEST = `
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

const SERVER = `
import { createApp } from './src/app.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';
const server = createApp({ dataDir: process.env.DATA_DIR ?? './data' }).listen(port, host, () => {
  console.log('listening on http://' + host + ':' + port);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));`;

const INDEX = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Click Counter</title></head>
<body><h1>Count: <span id="count">0</span></h1><button id="inc">+1</button></body>
</html>`;

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const root = useTempDir(t, 'forge-build-');
  const paths = resolvePaths({ root, home: path.join(root, 'data'), env: {} });
  ensureDirs(paths);
  const clock = systemClock;
  const db = openDatabase(':memory:', clock);
  const logger = createLogger({ scope: 'test', level: 'error' });
  const llm = createMockLlm();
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
function script(llm, options = {}) {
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

test('from scratch: a failing unit is repaired and the project ends verified', { timeout: 180_000 }, async (t) => {
  const { engine, llm, services } = setup(t);
  script(llm, { badCounterFirst: true });
  const run = engine.createRun({ kind: 'build', title: 'Counter', input: { request: 'Build a click counter web app with a JSON API.', mode: 'scratch' } });
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const out = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  assert.equal(out.status, 'verified');
  assert.equal(out.mode, 'scratch');
  assert.deepEqual(out.verify?.checks.map((c) => [c.name, c.ok]), [['syntax', true], ['tests', true], ['smoke', true]]);
  assert.equal(out.verify?.testsPassed, 3);
  for (const rel of ['package.json', 'server.js', 'src/app.js', 'src/counter.js', 'test/counter.test.js', 'public/index.html', 'README.md', 'FORGE_REPORT.md', 'forge.spec.json']) {
    assert.ok(fs.existsSync(path.join(out.projectDir, rel)), `${rel} exists`);
  }
  assert.match(fs.readFileSync(path.join(out.projectDir, 'src/counter.js'), 'utf8'), /return n;/, 'the repaired version is on disk');
  assert.ok(llm.callsMatching({ purpose: 'build.repair' }).length >= 1, 'a repair call was made');
  const repairPrompt = llm.callsMatching({ purpose: 'build.repair' })[0].messages[1].content;
  assert.match(repairPrompt, /increment returns and stores the new value/, 'the failing test name reached the model');
  const report = fs.readFileSync(out.reportFile, 'utf8');
  assert.match(report, /\*\*Verified\*\*/);
  assert.match(report, /tests \| passed/);
  const project = services.projects.get(out.projectId);
  assert.equal(project.status, 'verified');
  assert.equal(project.summary.run.portEnv, 'PORT');
  // test-first: the test file was requested before the module it tests
  const order = llm.calls.map((c) => c.purpose);
  assert.ok(order.indexOf('build.test') < order.indexOf('build.source'));
});

test('from scratch: quota exhaustion suspends and the build resumes without redoing finished steps', { timeout: 180_000 }, async (t) => {
  const { engine, llm } = setup(t);
  script(llm);
  llm.fail({ purpose: 'build.plan' }, new LlmUnavailableError('no model right now', { retryAt: Date.now() + 50 }), 1);
  const run = engine.createRun({ kind: 'build', title: 'Counter', input: { request: 'Build a click counter web app with a JSON API.', mode: 'scratch', limits: { maxReviewRounds: 0 } } });
  const waiting = await engine.runToCompletion(run.id, { waitForTimers: false });
  assert.equal(waiting.status, 'waiting_quota');
  await new Promise((r) => setTimeout(r, 80));
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.equal(llm.callsMatching({ purpose: 'build.spec' }).length, 1, 'the specification was written once');
  assert.equal(/** @type {any} */ (done.output).status, 'verified');
});

test('human gates: a rejected specification stops the build; approval lets it continue', { timeout: 180_000 }, async (t) => {
  const { engine, llm } = setup(t);
  script(llm);
  const input = { request: 'Build a click counter web app with a JSON API.', mode: /** @type {const} */ ('scratch'), gates: { spec: true }, limits: { maxReviewRounds: 0 } };
  const rejected = engine.createRun({ kind: 'build', title: 'Counter', input });
  assert.equal((await engine.runToCompletion(rejected.id)).status, 'waiting_human');
  const [task] = engine.listHumanTasks({ runId: rejected.id });
  assert.match(task.body ?? '', /Counter logic/);
  engine.answerHumanTask(task.id, { approved: false }, 'test');
  const stopped = await engine.runToCompletion(rejected.id);
  assert.equal(stopped.status, 'failed');
  assert.equal(stopped.error?.code, 'E_REJECTED');

  const approved = engine.createRun({ kind: 'build', title: 'Counter 2', input });
  await engine.runToCompletion(approved.id);
  engine.answerHumanTask(engine.listHumanTasks({ runId: approved.id })[0].id, { approved: true }, 'test');
  assert.equal((await engine.runToCompletion(approved.id)).status, 'succeeded');
});

test('blueprint mode: the configuration is generated, invented contact details are blanked, checks are real', { timeout: 120_000 }, async (t) => {
  const { engine, llm, blueprints, root } = setup(t);
  const bpDir = path.join(root, 'bp');
  fs.mkdirSync(path.join(bpDir, 'template', 'test'), { recursive: true });
  fs.writeFileSync(path.join(bpDir, 'template', 'package.json'), JSON.stringify({ name: 'tpl', type: 'module' }));
  fs.writeFileSync(path.join(bpDir, 'template', 'site.config.json'), JSON.stringify({ business: { name: 'Sample Shop', phone: '' }, items: ['a'], testimonials: [] }));
  fs.writeFileSync(
    path.join(bpDir, 'template', 'test', 'config.test.js'),
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\ntest('config has a business name', () => {\n  const c = JSON.parse(fs.readFileSync(new URL('../site.config.json', import.meta.url), 'utf8'));\n  assert.ok(c.business.name.length > 1);\n  assert.notEqual(c.business.name, 'BROKEN');\n});\n`,
  );
  const manifest = {
    name: 'mini-site',
    version: '1.0.0',
    title: 'Mini site',
    description: 'A small business site.',
    keywords: ['bakery', 'website'],
    templateDir: 'template',
    configFile: 'site.config.json',
    configSchema: { type: 'object', required: ['business'], properties: { business: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 2 }, phone: { type: 'string' } } } } },
    customization: { guidance: 'Describe the business.', noInvent: ['business.phone', 'testimonials'] },
    verify: [{ name: 'tests', cmd: 'node', args: ['--test', '--test-reporter=tap', 'test/config.test.js'] }],
    run: { cmd: 'node', args: ['server.js'], portEnv: 'PORT', defaultPort: 8080, healthPath: '/healthz' },
    docs: ['README.md'],
  };
  blueprints.set('mini-site', { manifest, dir: bpDir, source: 'test' });

  llm.on({ purpose: 'build.intake' }, () => JSON.stringify({ useBlueprint: true, name: 'Rosa Bakery', reason: 'it is a small business website' }));
  llm.on({ purpose: 'build.blueprint-config' }, () =>
    JSON.stringify({ business: { name: 'Rosa Bakery', phone: '+1 555 010 9999' }, items: ['bread'], testimonials: [{ quote: 'Best bread!', name: 'Invented Person' }] }),
  );
  const run = engine.createRun({ kind: 'build', title: 'Bakery', input: { request: 'A website for my bakery called Rosa Bakery.' } });
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const out = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  assert.equal(out.mode, 'blueprint');
  assert.equal(out.status, 'verified');
  const config = JSON.parse(fs.readFileSync(path.join(out.projectDir, 'site.config.json'), 'utf8'));
  assert.equal(config.business.name, 'Rosa Bakery');
  assert.equal(config.business.phone, '', 'a phone number that was never stated is not kept');
  assert.deepEqual(config.testimonials, [], 'testimonials are never invented');
  const report = fs.readFileSync(out.reportFile, 'utf8');
  assert.match(report, /business\.phone/);
  assert.match(report, /mini-site@1\.0\.0/);

  // A configuration that breaks the blueprint's own checks falls back to the sample content, honestly reported.
  llm.reset();
  llm.on({ purpose: 'build.intake' }, () => JSON.stringify({ useBlueprint: true, name: 'Broken' }));
  llm.on({ purpose: 'build.blueprint-config' }, () => JSON.stringify({ business: { name: 'BROKEN' } }));
  const second = await engine.runToCompletion(engine.createRun({ kind: 'build', title: 'Bakery 2', input: { request: 'Another bakery website please.' } }).id);
  const out2 = /** @type {import('../../src/types.js').BuildOutput} */ (second.output);
  assert.equal(out2.status, 'verified');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out2.projectDir, 'site.config.json'), 'utf8')).business.name, 'Sample Shop');
  assert.match(fs.readFileSync(out2.reportFile, 'utf8'), /sample content was restored/);
});

test('plan validation, ordering, noInvent and TAP parsing', () => {
  const stack = /** @type {import('../../src/builder/stacks.js').Stack} */ (getStack('node-web'));
  const spec = /** @type {any} */ ({ ...SPEC, users: [], dataModel: [], interfaces: [], nonGoals: [], risks: [] });
  assert.deepEqual(validatePlan(/** @type {any} */ (PLAN), spec, stack, { maxFiles: 40 }), []);
  assert.deepEqual(orderFiles(/** @type {any} */ (PLAN))?.map((f) => f.path).slice(0, 2), ['src/counter.js', 'test/counter.test.js']);
  const bad = structuredClone(PLAN);
  bad.files[0].dependsOn = ['src/app.js'];
  bad.files.push({ path: 'package.json', purpose: 'package metadata file', kind: 'config', exports: [], dependsOn: [], approxLines: 10, covers: [] });
  bad.files.push({ path: '../evil.js', purpose: 'escapes the project', kind: 'source', exports: ['x()'], dependsOn: ['missing.js'], approxLines: 900, covers: [] });
  const errors = validatePlan(/** @type {any} */ (bad), spec, stack, { maxFiles: 40 });
  assert.ok(errors.some((e) => /already exists/.test(e)));
  assert.ok(errors.some((e) => /not a clean project-relative path/.test(e)));
  assert.ok(errors.some((e) => /not in the plan/.test(e)));
  assert.ok(errors.some((e) => /900 lines/.test(e)));
  const cyclic = structuredClone(PLAN);
  cyclic.files[0].dependsOn = ['src/app.js'];
  assert.ok(validatePlan(/** @type {any} */ (cyclic), spec, stack, { maxFiles: 40 }).some((e) => /cycle/.test(e)));

  const cfg = { business: { phone: '+91 98765 43210', email: 'made@up.example', name: 'X' }, offerings: [{ priceFrom: 450 }, { priceFrom: 99 }], testimonials: [{ quote: 'q' }] };
  const blanked = enforceNoInvent(cfg, ['business.phone', 'business.email', 'offerings.*.priceFrom', 'testimonials'], 'Call us on 9876543210 (+91). Tables from 450.', { business: { email: 'made@up.example' } });
  assert.equal(cfg.business.phone, '+91 98765 43210', 'stated in the request (digits match)');
  assert.equal(cfg.business.email, 'made@up.example', 'supplied by the person');
  assert.deepEqual(cfg.offerings, [{ priceFrom: 450 }, { priceFrom: null }]);
  assert.deepEqual(cfg.testimonials, []);
  assert.deepEqual(blanked.sort(), ['offerings.1.priceFrom', 'testimonials']);

  const tap = parseTap(
    ['TAP version 13', '# Subtest: a', 'ok 1 - a', '# Subtest: b', 'not ok 2 - b', '  ---', "  location: '/p/test/x.test.js:5:1'", "  failureType: 'testCodeFailure'", '  error: |-', '    Expected 1 to equal 2', "  code: 'ERR_ASSERTION'", '  stack: |-', '    TestContext.<anonymous> (file:///p/test/x.test.js:6:10)', '    Test.run (node:internal/test_runner/test:1047:25)', '  ...', '1..2', '# tests 2', '# pass 1', '# fail 1', '# cancelled 0', '# skipped 0', '# todo 0'].join('\n'),
    '/p',
  );
  assert.equal(tap.tests, 2);
  assert.equal(tap.fail, 1);
  assert.deepEqual(tap.failures.map((f) => [f.name, f.file, f.line]), [['b', 'test/x.test.js', 5]]);
  assert.match(tap.failures[0].error, /Expected 1 to equal 2/);
});
