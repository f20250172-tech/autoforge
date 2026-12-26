// @ts-check
/** Working projects must end "verified", and a build must finish on a small quota. Every check is real. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getStack } from '../../src/builder/stacks.js';
import { verifyProject } from '../../src/builder/verify.js';
import { createFakeClock } from '../../src/core/clock.js';
import { LlmRateLimitError } from '../../src/core/errors.js';
import { copyDir } from '../../src/core/fsx.js';
import { createLogger } from '../../src/core/log.js';
import { createSecretStore } from '../../src/core/secrets.js';
import { createSettingsStore } from '../../src/core/settings.js';
import { createLlmRouter } from '../../src/llm/router.js';
import { createTestDb } from '../helpers/db.js';
import { useTempDir } from '../helpers/tmp.js';
import { findProjectBrowser } from '../../src/builder/browser.js';
import { keptFeatures } from '../../src/builder/growth.js';
import { checkProject } from '../../src/builder/steps/index.js';
import { isGreen } from '../../src/builder/verify.js';
import { APP, APP_TEST, COUNTER_GOOD, COUNTER_TEST, F, INDEX, PLAN, SERVER, SPEC, fileAnswer, script, setup } from './build-fixtures.js';

const TIMEOUT = { timeout: 240_000 };
const REQUEST = 'Build a click counter web app with a JSON API.';
const CODE = /build\.(test|source|repair|fresh|review-fix)$/;
const EXAMPLES = fileURLToPath(new URL('../../examples/built-by-autoforge/', import.meta.url));

/** @param {ReturnType<typeof setup>} world @param {Record<string, unknown>} [input] */
async function build(world, input = {}) {
  const run = world.engine.createRun({ kind: 'build', title: 'Counter', input: { request: REQUEST, mode: 'scratch', ...input } });
  const done = await world.engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const output = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(output.projectDir, rel), 'utf8');
  return { output, read, checks: Object.fromEntries((output.verify?.checks ?? []).map((c) => [c.name, c.ok])) };
}

/**
 * A project that was built in steps has no plan. It is checked as `forge check` does it: with the foundation of today and
 * the tests of its kept steps locked.
 * @param {import('node:test').TestContext} t @param {string} dir a copy of the example @param {string} name @param {any} stored its `forge.spec.json`
 */
async function checkInSteps(t, dir, name, { spec, growth }) {
  const world = setup(t, { starters: true });
  const source = path.join(world.root, 'starters');
  fs.cpSync(fileURLToPath(new URL(`../../starters/${spec.stack}`, import.meta.url)), path.join(source, spec.stack), { recursive: true });
  const stack = /** @type {import('../../src/builder/stacks.js').Stack} */ (getStack(spec.stack, { dir: source }));
  const browser = await findProjectBrowser(dir, undefined, () => {});
  const base = { project: { id: 'x', dir, name, slug: name }, spec, stack, kept: keptFeatures(growth), locks: growth.locks, browser, lessons: [], credentials: [], doubtful: [] };
  world.engine.registerKind('check-example', async (ctx) => checkProject(ctx, /** @type {any} */ (base)));
  const done = await world.engine.runToCompletion(world.engine.createRun({ kind: 'check-example', title: name, input: {} }).id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  return /** @type {import('../../src/types.js').VerifyResult} */ (done.output);
}

for (const name of fs.readdirSync(EXAMPLES).filter((n) => fs.existsSync(path.join(EXAMPLES, n, 'forge.spec.json')))) {
  test(`the example ${name} passes the final checks of a build`, TIMEOUT, async (t) => {
    const projectDir = path.join(useTempDir(t), name);
    await copyDir(path.join(EXAMPLES, name), projectDir);
    const stored = JSON.parse(fs.readFileSync(path.join(projectDir, 'forge.spec.json'), 'utf8'));
    if (stored.growth) {
      const checked = await checkInSteps(t, projectDir, name, stored);
      assert.deepEqual(checked.failures, []);
      assert.ok(isGreen(checked), JSON.stringify(checked.checks.filter((check) => !check.ok))); // without a browser its pages are not tried
      assert.ok(checked.checks.some((check) => check.name === 'acceptance' && check.ok));
      return;
    }
    const { spec, plan } = stored;
    const env = /** @type {any} */ ({ projectDir, spec, plan, stack: getStack(spec.stack), signal: new AbortController().signal, log() {} });
    const result = await verifyProject(env);
    assert.deepEqual(result.failures, []);
    assert.equal(result.ok, true);
    assert.ok((result.testsPassed ?? 0) > 5);
  });
}

test('honest tests and a long page are not mistaken for bad ones', TIMEOUT, async (t) => {
  const world = setup(t);
  const app = APP.replace("if (url.pathname === '/')", "if (url.pathname === '/api/echo') { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => json(201, JSON.parse(b))); return; }\n    if (url.pathname === '/')");
  const appTest = APP_TEST.replace("  assert.equal((await fetch(base + '/nope'))", `  const made = await fetch(base + '/api/echo', { method: 'POST', body: JSON.stringify({ todo: 'Buy milk', skip: 3 }) });
  assert.deepEqual(await made.json(), { todo: 'Buy milk', skip: 3 });
  const login = { password: 'S3cureP4ssw0rd!2024', sessionToken: '550e8400-e29b-41d4-a716-446655440000' };
  const page = await (await fetch(base + '/')).text();
  const complete = /<h1>/.test(page) && /<button/.test(page) && /<title>/.test(page) && /lang=/.test(page) && login.password !== '';
  assert.ok(complete);
  assert.equal((await fetch(base + '/nope'))`);
  const page = INDEX.replace('</body>', `${Array.from({ length: 440 }, (_, i) => `<p>Paragraph ${i}</p>`).join('\n')}\n</body>`);
  world.llm.on({ purpose: CODE, match: /path: src\/app\.js/ }, () => fileAnswer('src/app.js', app));
  world.llm.on({ purpose: CODE, match: /path: test\/app\.test\.js/ }, () => fileAnswer('test/app.test.js', appTest));
  world.llm.on({ purpose: CODE, match: /path: public\/index\.html/ }, () => `public/index.html\n${F}html\n${page}\n${F}\nEND_OF_FILE`);
  script(world.llm);
  const { output, read } = await build(world);
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  assert.equal(world.llm.callsMatching({ purpose: CODE, match: /path: test\/app\.test\.js/ }).length, 1, 'the test is accepted at once');
  assert.equal(world.llm.callsMatching({ purpose: CODE, match: /path: public\/index\.html/ }).length, 2, 'a shorter page is asked for once');
  assert.match(read('FORGE_REPORT.md'), /## Notes[\s\S]*A value looks like a credential .* in test\/app\.test\.js, line \d+: S3cu••••/, 'told, not blocked');
});

test('a test whose only assertion is commented out does not hide a broken program', TIMEOUT, async (t) => {
  const world = setup(t);
  const broken = APP.replace('json(200, { count: counter.get() })', "json(500, { error: 'later' })");
  const empty = "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('GET /api/count works', async () => { /* assert.equal((await fetch('/api/count')).status, 200) */ });";
  world.llm.on({ purpose: CODE, match: /path: src\/app\.js/ }, () => fileAnswer('src/app.js', broken));
  world.llm.on({ purpose: CODE, match: /path: test\/app\.test\.js/ }, () => fileAnswer('test/app.test.js', empty));
  const honest = { purpose: 'build.test', match: /path: test\/src-app\.functions\.test\.js/ };
  world.llm.on(honest, () => fileAnswer('test/src-app.functions.test.js', APP_TEST));
  script(world.llm);
  const { output, checks, read } = await build(world, { limits: { maxRepairRounds: 1, maxReviewRounds: 0 } });
  assert.deepEqual([output.status, checks.files, checks.tests, checks['tests-notice']], ['unverified', true, true, false]);
  const report = read('FORGE_REPORT.md');
  assert.match(report, /No test fails when src\/app\.js is switched off: its functions are not really tested\./);
  assert.match(report, /test\/app\.test\.js: no assertion was seen while its tests ran/);
  assert.match(report, /src\/app\.js is still without tests .* New tests failed with the real code, so either they or src\/app\.js are wrong: "the API counts"/, 'the defect is named');
  assert.equal(world.llm.callsMatching(honest).length, 2, 'two rounds for a file');
  assert.equal(fs.existsSync(path.join(output.projectDir, 'test', 'src-app.functions.test.js')), false);
  assert.equal(world.llm.callsMatching({ purpose: 'build.repair', match: /path: src\/app\.js/ }).length, 0, 'no repairs of code that no test complains about');
});

const LONG_PAGE = INDEX.replace('</body>', `\n${Array.from({ length: 60 }, (_, i) => `<p>Paragraph ${i}</p>`).join('\n')}\n</body>`);
const CUT_AT = LONG_PAGE.indexOf('<p>Paragraph 50');
for (const [name, answers] of /** @type {Array<[string, string[]]>} */ ([
  ['starts the page again', [`public/index.html\n${F}html\n${LONG_PAGE}\n${F}\nEND_OF_FILE`]],
  ['begins with a sentence', [`Here is the rest of the page:\n\n${LONG_PAGE.slice(CUT_AT)}\n${F}\nEND_OF_FILE`, `${LONG_PAGE.slice(CUT_AT)}\n${F}\nEND_OF_FILE`]],
])) {
  test(`a page that was cut off is delivered whole when the continuation ${name}`, TIMEOUT, async (t) => {
    const world = setup(t);
    const page = { purpose: 'build.source', match: /path: public\/index\.html/ };
    world.llm.on(page, () => ({ text: `public/index.html\n${F}html\n${LONG_PAGE.slice(0, CUT_AT)}<p>Para`, finishReason: 'length' }), 1);
    for (const answer of answers) world.llm.on({ purpose: 'build.source.continue' }, () => answer, 1);
    script(world.llm);
    const { output, read } = await build(world);
    assert.equal(output.status, 'verified');
    assert.equal(read('public/index.html'), `${LONG_PAGE}\n`);
    assert.equal(world.llm.callsMatching(page).length, 1);
    const asked = world.llm.callsMatching({ purpose: 'build.source.continue' });
    assert.equal(asked.length, answers.length);
    if (asked.length > 1) assert.match(asked[1].messages.at(-1).content, /began with a sentence to the reader/);
  });
}

test('a key from the request that has no telling name keeps the project from being verified, and is written nowhere', TIMEOUT, async (t) => {
  const world = setup(t);
  const key = ['9f86d081', '884c7d65', '9a2feaa0', 'c55ad015'].join('');
  world.llm.on({ purpose: 'build.spec' }, () => JSON.stringify({ ...SPEC, assumptions: [`The weather service is called with ${key}.`] }));
  world.llm.on({ purpose: CODE, match: /path: src\/app\.js/ }, () => fileAnswer('src/app.js', `const APPID = '${key}';\n${APP.trim()}`));
  script(world.llm);
  const { output, read } = await build(world, { request: `${REQUEST} Use my weather key ${key}.`, limits: { maxRepairRounds: 1, maxReviewRounds: 0 } });
  assert.equal(output.status, 'unverified');
  assert.deepEqual(output.verify?.failures.map((f) => f.files), [['src/app.js']], 'only the file that the model can correct');
  for (const file of ['FORGE_REPORT.md', 'README.md', 'forge.spec.json']) assert.ok(!read(file).includes(key), file);
});

test('a key from the request in .env.example is found, taken out by the model, and the owner is told to set it by hand', TIMEOUT, async (t) => {
  for (const isTakenOut of [true, false]) {
    const world = setup(t);
    const key = ['k3J9x2Lm8Qp4', 'Zt7Vb1Nc6R'].join('');
    const example = { path: '.env.example', purpose: 'Shows which settings exist.', kind: 'config', exports: [], dependsOn: [], approxLines: 5, covers: ['F2'] };
    const answer = (/** @type {string} */ value) => () => `.env.example\n${F}\n# Copy to .env\nWEATHER_KEY=${value}\n${F}\nEND_OF_FILE`;
    world.llm.on({ purpose: 'build.plan' }, () => JSON.stringify({ ...PLAN, files: [...PLAN.files, example] }));
    if (isTakenOut) world.llm.on({ purpose: 'build.repair', match: /path: \.env\.example/ }, answer(''));
    world.llm.on({ match: /path: \.env\.example/ }, answer(key));
    script(world.llm);
    const { output, read, checks } = await build(world, { request: `${REQUEST} My key is ${key}.`, limits: { maxRepairRounds: 1, maxReviewRounds: 0 } });
    assert.deepEqual([output.status, checks.secrets], isTakenOut ? ['verified', true] : ['unverified', false]);
    assert.equal(read('.env.example').includes(key), !isTakenOut);
    const report = read('FORGE_REPORT.md');
    assert.match(report, /## What you still need to do[\s\S]*k3J9•••• \(22 characters\)[\s\S]*Put it into the settings file by hand/);
    if (!isTakenOut) assert.match(report, /hard-coded credential \(secret-from-the-request\) in \.env\.example, line 2: k3J9•••• .*put it into the settings file by hand/);
    assert.ok(!report.includes(key));
  }
});

test('an example in the request may stand in code and tests, and stays readable in the report', TIMEOUT, async (t) => {
  const world = setup(t);
  const example = 'SGVsbG8sIFdvcmxkIDIwMjYh';
  world.llm.on({ purpose: CODE, match: /path: test\/counter\.test\.js/ }, () => fileAnswer('test/counter.test.js', `${COUNTER_TEST.trim()}\n\ntest('the example', () => {\n  assert.equal(Buffer.from('${example}', 'base64').toString(), 'Hello, World 2026!');\n});`));
  script(world.llm);
  const { output, read } = await build(world, { request: `${REQUEST} It also decodes text: "Hello, World 2026!" gives ${example}.` });
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  const report = read('FORGE_REPORT.md');
  assert.match(report, new RegExp(`> .*gives ${example}\\.`));
  assert.match(report, /## Notes[\s\S]*A value looks like a credential \(value-from-the-request\) in test\/counter\.test\.js/);
  assert.doesNotMatch(report, /What you still need to do/);
});

test('a step that needs more requests than the quota of a window finishes, and repeats no request', TIMEOUT, async (t) => {
  const PER_WINDOW = 6;
  const clock = createFakeClock(Date.parse('2027-01-13T10:00:00Z'));
  const db = createTestDb(clock);
  const settings = createSettingsStore(db, clock);
  /** @type {string[]} */
  const requests = [];
  let left = PER_WINDOW;
  /** @type {Record<string, string>} */
  const files = { 'src/counter.js': COUNTER_GOOD, 'test/counter.test.js': COUNTER_TEST, 'test/app.test.js': APP_TEST, 'server.js': SERVER };
  /** A weak model: an unusable plan first, then a wrong app, six useless repairs, and a good rewrite. @param {any[]} messages */
  const answer = (messages) => {
    const all = messages.map((m) => m.content).join('\n');
    if (all.includes('"testStrategy"')) return messages.some((m) => m.role === 'assistant') ? JSON.stringify(PLAN) : 'The plan should be simple.';
    const file = /path: (\S+)/.exec(all)?.[1];
    if (file === 'src/app.js') {
      if (/from scratch/.test(all)) return fileAnswer(file, APP);
      if (/<failure>/.test(all)) return 'Sure, I will write that file now.';
      return fileAnswer(file, APP.replace('{ count: counter.get() }', '{ count: -1 }'));
    }
    if (file?.endsWith('.html')) return `${file}\n${F}html\n${INDEX}\n${F}\nEND_OF_FILE`;
    if (file) return fileAnswer(file, files[file]);
    return JSON.stringify(all.includes('independent code reviewer') ? { verdict: 'approve', issues: [] } : SPEC);
  };
  const llm = createLlmRouter({
    db, settings, clock, logger: createLogger({ scope: 'test', level: 'error' }),
    secrets: createSecretStore(db, path.join(useTempDir(t), 'key'), clock),
    sleepFn: async (ms) => clock.advance(ms),
    attempt: async (_provider, _secret, { messages }) => {
      if (left <= 0) throw new LlmRateLimitError('quota used up', { retryAfterMs: 3600_000 });
      left--;
      requests.push(JSON.stringify(messages));
      const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2, estimated: false };
      return { text: answer(messages), finishReason: 'stop', usage, routedVia: null, status: 200, latencyMs: 1 };
    },
  });
  llm.providers.save({ id: 'p', kind: 'openai', label: 'P', baseUrl: 'http://p.test/v1' });
  const route = [{ provider: 'p', model: 'weak' }];
  settings.set('llm.routes', { plan: route, code: route, review: route, fast: route, chat: route });
  const { engine, services } = setup(t, { llm });
  t.after(() => db.close());

  const { id } = engine.createRun({ kind: 'build', title: 'Counter', input: { request: REQUEST, mode: 'scratch' } });
  let windows = 1;
  let run = await engine.runToCompletion(id, { waitForTimers: false });
  for (; run.status === 'waiting_quota' && windows < 8; windows++) {
    services.db.run('UPDATE runs SET wake_at = 0 WHERE id = ?', [id]);
    clock.advance(3 * 3600_000);
    left = PER_WINDOW;
    run = await engine.runToCompletion(id, { waitForTimers: false });
  }
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
  assert.equal(/** @type {any} */ (run.output).status, 'verified');
  assert.equal(windows, Math.ceil(requests.length / PER_WINDOW), `${requests.length} requests`);
  assert.equal(new Set(requests).size, requests.length, 'no request was sent twice');
  assert.ok(requests.filter((r) => /path: src\/app\.js/.test(r)).length > PER_WINDOW, 'one file alone needs more than a window');
});
