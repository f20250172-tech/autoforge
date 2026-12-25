// @ts-check
/**
 * What a build may claim, and what it leaves behind when something goes wrong half-way. Only the model is scripted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeClock } from '../../src/core/clock.js';
import { LlmUnavailableError } from '../../src/core/errors.js';
import { createLogger } from '../../src/core/log.js';
import { createSecretStore } from '../../src/core/secrets.js';
import { createSettingsStore } from '../../src/core/settings.js';
import { createLlmRouter } from '../../src/llm/router.js';
import { createTestDb } from '../helpers/db.js';
import { useTempDir } from '../helpers/tmp.js';
import { APP, APP_TEST, F, INDEX, PLAN, SPEC, fileAnswer, script, setup } from './build-fixtures.js';

const TIMEOUT = { timeout: 180_000 };
const REQUEST = 'Build a click counter web app with a JSON API.';
const APP_FILE = { purpose: 'build.source', match: /path: src\/app\.js/ };
const APP_TEST_FILE = { purpose: 'build.test', match: /path: test\/app\.test\.js/ };

/**
 * @param {ReturnType<typeof setup>} world @param {Record<string, unknown>} [input]
 * @returns {{ id: string, finish: () => Promise<any> }}
 */
function start({ engine }, input = {}) {
  const { id } = engine.createRun({ kind: 'build', title: 'Counter', input: { request: REQUEST, mode: 'scratch', ...input } });
  return {
    id,
    async finish() {
      const run = await engine.runToCompletion(id);
      assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
      const output = /** @type {import('../../src/types.js').BuildOutput} */ (run.output);
      const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(output.projectDir, rel), 'utf8');
      return { output, read, checks: Object.fromEntries((output.verify?.checks ?? []).map((c) => [c.name, c.ok])) };
    },
  };
}

/** @param {any} world @param {string} file */
const reviewerObjectsTo = (world, file) =>
  world.llm.on({ purpose: 'build.review' }, () => JSON.stringify({
    verdict: 'changes_needed',
    issues: [{ severity: 'high', file, title: 'counter is lost', detail: 'the counter should be stored', suggestion: 'store it in a file' }],
  }));

test('a planned test that is never written keeps the project from being verified', TIMEOUT, async (t) => {
  const world = setup(t);
  world.llm.on({ purpose: /build\.(test|repair)/, match: /path: test\/app\.test\.js/ }, () => 'Sorry, I cannot write that file.');
  script(world.llm);
  const { output, checks, read } = await start(world, { limits: { maxRepairRounds: 2 } }).finish();
  assert.equal(output.status, 'unverified');
  assert.deepEqual([checks.files, checks.tests], [false, true]);
  assert.match(read('FORGE_REPORT.md'), /\*\*Not verified\*\*[\s\S]*test\/app\.test\.js was planned but does not exist/);
  assert.match(read('README.md'), /This project is not verified/);
});

test('a stub and a test without assertions keep the project from being verified', TIMEOUT, async (t) => {
  const world = setup(t);
  const stub = APP.replace('json(200, { count: counter.get() })', "json(500, { error: 'later' })").replace('export function', '// TODO: implement the counter API\nexport function');
  world.llm.on({ purpose: /build\./, match: /path: test\/app\.test\.js/ }, () => fileAnswer('test/app.test.js', "import test from 'node:test';\ntest('GET /api/count works', () => { /* checked by hand */ });"));
  world.llm.on({ purpose: /build\.(source|repair)/, match: /path: src\/app\.js/ }, () => fileAnswer('src/app.js', stub));
  script(world.llm);
  const { output, read } = await start(world, { limits: { maxRepairRounds: 1, maxReviewRounds: 0 } }).finish();
  assert.equal(output.status, 'unverified');
  const report = read('FORGE_REPORT.md');
  assert.match(report, /src\/app\.js is not complete: line \d+ looks like a placeholder/);
  assert.match(report, /test\/app\.test\.js: no assertion was seen while its tests ran/);
  assert.match(report, /tests-notice \| skipped \(it is measured once every other check passes\)/);
});

test('the repair loop writes a missing test, and repairs the defect that it reveals', TIMEOUT, async (t) => {
  const world = setup(t);
  const broken = APP.replace('json(200, { count: counter.get() })', '(json(500, { error: "boom" }))');
  world.llm.on(APP_TEST_FILE, () => 'Sorry, I cannot write that file.');
  world.llm.on(APP_FILE, () => fileAnswer('src/app.js', broken));
  world.llm.on({ purpose: 'build.repair', match: /path: test\/app\.test\.js/ }, () => fileAnswer('test/app.test.js', APP_TEST));
  world.llm.on({ purpose: 'build.repair', match: /path: src\/app\.js/ }, () => fileAnswer('src/app.js', APP));
  script(world.llm);
  const { output } = await start(world).finish();
  assert.equal(output.status, 'verified');
  assert.equal(output.verify?.testsPassed, 3);
});

test('a file that is cut off is asked for again when the continuation is only an apology', TIMEOUT, async (t) => {
  const world = setup(t);
  const page = { purpose: 'build.source', match: /path: public\/index\.html/ };
  const cut = INDEX.slice(0, INDEX.indexOf('<button')).replace('<body>', '<body>\n');
  world.llm.on(page, () => ({ text: `public/index.html\n${F}html\n${cut}\n`, finishReason: 'length' }), 1);
  world.llm.on({ purpose: 'build.source.continue' }, () => 'I am sorry, I cannot see the previous file. Please send it again.');
  script(world.llm);
  const { output, read } = await start(world).finish();
  assert.equal(output.status, 'verified');
  assert.equal(read('public/index.html'), `${INDEX}\n`);
  assert.match(world.llm.callsMatching(page)[1].messages[1].content, /cut off before the file ended/);
});

for (const withGit of [true, false]) {
  test(`an interrupted review fix starts again from the working project (${withGit ? 'with' : 'without'} git)`, TIMEOUT, async (t) => {
    const world = setup(t);
    if (!withGit) {
      const before = process.env.PATH;
      process.env.PATH = path.join(world.root, 'nowhere');
      t.after(() => {
        process.env.PATH = before;
      });
    }
    reviewerObjectsTo(world, 'src/app.js');
    let calls = 0;
    world.llm.on({ purpose: 'build.review-fix' }, () => {
      if (++calls === 2) throw new LlmUnavailableError('quota used up', { retryAt: Date.now() + 400 });
      return fileAnswer('src/app.js', APP.replace('export function createApp', 'export function createApp('));
    });
    script(world.llm);
    const run = start(world);
    assert.equal((await world.engine.runToCompletion(run.id, { waitForTimers: false })).status, 'waiting_quota');
    await new Promise((r) => setTimeout(r, 450));
    const { output, read } = await run.finish();
    assert.equal(output.status, 'verified');
    assert.equal(read('src/app.js').trim(), APP.trim());
  });
}

test('an interrupted repair starts again from the state before it, and a rejected fix is undone without git', TIMEOUT, async (t) => {
  const world = setup(t);
  const before = process.env.PATH;
  process.env.PATH = path.join(world.root, 'nowhere');
  t.after(() => {
    process.env.PATH = before;
  });
  const marked = `// TODO: store the counter\n${APP.trim()}`;
  world.llm.on(APP_FILE, () => fileAnswer('src/app.js', marked));
  let calls = 0;
  world.llm.on({ purpose: 'build.repair' }, () => {
    if (++calls === 2) throw new LlmUnavailableError('quota used up', { retryAt: Date.now() + 400 });
    return fileAnswer('src/app.js', 'export function createApp( {');
  });
  script(world.llm);
  const run = start(world, { limits: { maxRepairRounds: 1, maxReviewRounds: 0 } });
  assert.equal((await world.engine.runToCompletion(run.id, { waitForTimers: false })).status, 'waiting_quota');
  await new Promise((r) => setTimeout(r, 450));
  const { output, checks, read } = await run.finish();
  assert.equal(output.status, 'unverified');
  assert.deepEqual([checks.syntax, checks.files, checks.tests, checks.smoke], [true, false, true, true], 'no worse than before');
  assert.equal(read('src/app.js').trim(), marked);
});

test('a later pause does not repeat an undo and lose the repairs made since', TIMEOUT, async (t) => {
  const world = setup(t);
  const marked = `// TODO: store the counter\n${APP.trim()}`;
  world.llm.on(APP_FILE, () => fileAnswer('src/app.js', marked));
  // Round 1 breaks the file and is undone, round 2 repairs it, then the reviewer's quota runs out.
  world.llm.on({ purpose: 'build.repair' }, () => fileAnswer('src/app.js', 'export function createApp( {'), 2);
  world.llm.on({ purpose: 'build.repair' }, () => fileAnswer('src/app.js', APP));
  reviewerObjectsTo(world, 'src/app.js');
  world.llm.fail({ purpose: 'build.review-fix' }, new LlmUnavailableError('quota used up', { retryAt: Date.now() + 1 }), 1);
  world.llm.on({ purpose: 'build.review-fix' }, () => 'Sorry.');
  script(world.llm);
  const { output, read } = await start(world).finish();
  assert.equal(output.status, 'verified');
  assert.equal(read('src/app.js').trim(), APP.trim());
});

test('the README names the final outcome, also when a person rejects the release', TIMEOUT, async (t) => {
  const world = setup(t);
  script(world.llm);
  const run = start(world, { gates: { release: true }, limits: { maxReviewRounds: 0 } });
  await world.engine.runToCompletion(run.id);
  world.engine.answerHumanTask(world.engine.listHumanTasks({ runId: run.id })[0].id, { approved: false, comment: 'no' }, 'test');
  const { output, read } = await run.finish();
  assert.equal(output.status, 'unverified');
  assert.match(read('README.md'), /not verified/);
  assert.doesNotMatch(read('README.md'), /Built and verified/);
  assert.match(read('FORGE_REPORT.md'), /every check passed, but a person did not approve the release/);
});

test('a hard-coded credential keeps the project from being verified and is reported masked', TIMEOUT, async (t) => {
  const world = setup(t);
  const key = ['sk', 'proj', 'Ab3dEf6hIj9kLmN2pQr5tUv8xYz1Cd4Fg7Hj0KlM'].join('-');
  world.llm.on({ purpose: /build\.(source|repair)/, match: /path: src\/app\.js/ }, () => fileAnswer('src/app.js', `const OPENAI_API_KEY = '${key}';\n${APP.trim()}`));
  script(world.llm);
  const { output, checks, read } = await start(world, { request: `${REQUEST} My key is ${key}.`, limits: { maxRepairRounds: 1, maxReviewRounds: 0 } }).finish();
  assert.equal(output.status, 'unverified');
  assert.equal(checks.secrets, false);
  const report = read('FORGE_REPORT.md');
  assert.match(report, /hard-coded credential \(openai-key\) in src\/app\.js, line 1: sk-p••••/);
  assert.ok(!report.includes(key), 'neither the finding nor the quoted request shows it');
});

test('retry and new builds ask the model again instead of repeating cached failures', TIMEOUT, async (t) => {
  const clock = createFakeClock(Date.parse('2027-01-13T10:00:00Z'));
  const db = createTestDb(clock);
  const settings = createSettingsStore(db, clock);
  let planCalls = 0;
  const llm = createLlmRouter({
    db, settings, clock, logger: createLogger({ scope: 'test', level: 'error' }),
    secrets: createSecretStore(db, path.join(useTempDir(t), 'key'), clock),
    sleepFn: async (ms) => clock.advance(ms),
    attempt: async (_provider, _secret, { messages }) => {
      const isPlan = messages.some((m) => m.content.includes('"testStrategy"'));
      if (isPlan) planCalls++;
      // Valid JSON, but a plan without the required files: only the mechanical plan check notices.
      const text = JSON.stringify(isPlan ? { ...PLAN, files: PLAN.files.slice(0, 2) } : SPEC);
      const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2, estimated: false };
      return { text, finishReason: 'stop', usage, routedVia: null, status: 200, latencyMs: 1 };
    },
  });
  llm.providers.save({ id: 'p', kind: 'openai', label: 'P', baseUrl: 'http://p.test/v1' });
  const route = [{ provider: 'p', model: 'weak' }];
  settings.set('llm.routes', { plan: route, code: route, review: route, fast: route, chat: route });
  const { engine } = setup(t, { llm });
  t.after(() => db.close());

  const build = () => engine.createRun({ kind: 'build', title: 'Counter', input: { request: REQUEST, mode: 'scratch' } });
  const first = build();
  assert.equal((await engine.runToCompletion(first.id)).status, 'failed');
  assert.equal(planCalls, 3);
  engine.retryRun(first.id);
  assert.equal((await engine.runToCompletion(first.id)).status, 'failed');
  assert.equal(planCalls, 6, 'retry asks again');
  await engine.runToCompletion(build().id);
  assert.equal(planCalls, 9, 'a new build with the same request asks again');
});
