// @ts-check
/** The repair loop and the review while one step is built. The projects and their checks are real, the models are functions. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { END_SENTINEL } from '../../../../src/agent/protocol.js';
import { findProjectBrowser } from '../../../../src/builder/browser.js';
import { repairProject } from '../../../../src/builder/repair.js';
import { askReviewer } from '../../../../src/builder/review-request.js';
import { reviewProject } from '../../../../src/builder/review.js';
import { isGreen, verifyProject } from '../../../../src/builder/verify.js';
import { KEPT_FILES, MODULE, REQUEST_TEST, SCRIPT, STEP_FILES, stepProject } from './checks-project.js';

const TIMEOUT = { timeout: 240_000 };

/**
 * A run whose finished steps are kept, so that it can be repeated like after a pause.
 * @param {Map<string, any>} [done]
 */
function run(done = new Map()) {
  return /** @type {any} */ ({
    done, progress() {},
    async step(/** @type {string} */ key, /** @type {() => Promise<any>} */ work) {
      if (!done.has(key)) done.set(key, JSON.parse(JSON.stringify(await work())));
      return structuredClone(done.get(key));
    },
  });
}

/**
 * @param {any} env @param {{ file?: (path: string, n: number, text: string) => string | undefined, json?: (purpose: string, text: string) => unknown }} answers
 *   `file`: the new version of a file, by default the right one; `n` counts the requests for it
 */
function withModels(env, { file = () => undefined, json = () => ({}) }) {
  /** @type {Array<{ purpose: string, path: string, text: string }>} */
  const asked = [];
  const textOf = (/** @type {any} */ { messages }) => messages.map((/** @type {any} */ message) => message.content).join('\n');
  env.llm = {
    async complete(/** @type {any} */ request) {
      const target = /** @type {string} */ (Object.keys(STEP_FILES).concat(Object.keys(KEPT_FILES)).find((name) => request.cacheSalt.startsWith(`${name}#`)));
      asked.push({ purpose: request.purpose, path: target, text: textOf(request) });
      const content = file(target, asked.filter((one) => one.path === target).length, textOf(request)) ?? STEP_FILES[target];
      return { text: `${target}\n\`\`\`\n${content}\n\`\`\`\n${END_SENTINEL}`, finishReason: 'stop', providerId: 'p', model: 'm' };
    },
    async completeJson(/** @type {any} */ request) {
      asked.push({ purpose: request.purpose, path: '', text: textOf(request) });
      return { value: json(request.purpose, textOf(request)) };
    },
  };
  return asked;
}
const targets = (/** @type {ReturnType<typeof withModels>} */ asked) => asked.map(({ purpose, path: file }) => (file === '' ? purpose : file));
const WRONG_MODULE = STEP_FILES[MODULE].replace('SELECT id, name FROM orders', 'SELECT id, label FROM orders');

test('a defect of the service is repaired in the feature module, with one request', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [MODULE]: WRONG_MODULE } });
  const asked = withModels(env, {});
  const out = await repairProject(run(), env, await verifyProject(env), { maxRounds: 6 });
  assert.deepEqual([isGreen(out.verify), out.rounds, targets(asked)], [true, 1, [MODULE]]);
  assert.match(asked[0].text, /no such column: label/);
  assert.match(asked[0].text, /orders\(id, name, created_at\)/, 'the real names are told');
});

test('a missing statement test is added to the test file, not sought in the code', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [REQUEST_TEST]: STEP_FILES[REQUEST_TEST].replace(/test\('F2\.2[^]*$/, '') } });
  const asked = withModels(env, {});
  const out = await repairProject(run(), env, await verifyProject(env), { maxRounds: 6 });
  assert.deepEqual([isGreen(out.verify), out.rounds, targets(asked)], [true, 1, [REQUEST_TEST]]);
  assert.match(asked[0].text, /no test for F2\.2/);
});

test('nothing changes: the test is judged once after two rounds, and after two more the loop ends', TIMEOUT, async (t) => {
  const wrong = STEP_FILES[MODULE].replace('id: lastInsertRowid', 'number: lastInsertRowid');
  const env = stepProject(t, { files: { [MODULE]: wrong } });
  const asked = withModels(env, {
    file: (_path, n) => `${wrong}// version ${n}\n`,
    json: () => ({ fault: 'implementation', reason: 'The specification wants the order to be found again.' }),
  });
  const first = await verifyProject(env);
  const ctx = run();
  const out = await repairProject(ctx, env, first, { maxRounds: 6 });
  assert.deepEqual([out.rounds, targets(asked)], [4, [MODULE, MODULE, 'build.adjudicate', MODULE, MODULE]]);
  assert.match(asked[3].text, /holds that the test is right: The specification wants the order to be found again\./);
  assert.doesNotMatch(asked[4].text, /holds that the test is right/);

  assert.deepEqual([1, 2, 3, 4].map((round) => ctx.done.get(`repair:${round}:target`)?.doubted), [null, null, REQUEST_TEST, null], 'what was decided is kept with the run');

  // The same run after a pause: nobody is asked again, and it comes to the same end.
  const before = asked.length;
  fs.rmSync(path.join(env.projectDir, SCRIPT));
  const again = await repairProject(run(ctx.done), env, first, { maxRounds: 6 });
  assert.deepEqual([again.rounds, asked.length, again.verify.failures], [out.rounds, before, out.verify.failures]);
});

test('a wrong test of the step is corrected after the verdict', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [REQUEST_TEST]: STEP_FILES[REQUEST_TEST].replace("json.name, 'Ann'", "json.name, 'ANN'") } });
  const asked = withModels(env, { json: () => ({ fault: 'test', reason: 'Nothing says that names are shown in capitals.', tests: ['F2.1 a visitor orders and can look the order up'] }) });
  const out = await repairProject(run(), env, await verifyProject(env), { maxRounds: 6 });
  assert.deepEqual([isGreen(out.verify), out.rounds, targets(asked)], [true, 3, [MODULE, MODULE, 'build.adjudicate', REQUEST_TEST]]);
  assert.deepEqual(out.incidents.filter((one) => one.kind === 'test rewritten').map((one) => one.file), [REQUEST_TEST]);
});

test('a test of a finished step is never judged or written again, and the model cannot object to it', TIMEOUT, async (t) => {
  // The step breaks the feature before it, and only that: nobody can write a note any more.
  const breaking = STEP_FILES[MODULE].replace("routes({ router, db, now }) {", "routes({ router, db, now }) {\n    const run = db.run.bind(db);\n    db.run = (sql, ...values) => run(sql.replace('INTO notes', 'INTO nothing'), ...values);");
  assert.notEqual(breaking, STEP_FILES[MODULE]);
  const env = stepProject(t, { files: { [MODULE]: breaking } });
  const asked = withModels(env, { file: (_path, n) => (n < 4 ? `${breaking}// version ${n}\n` : undefined), json: () => { throw new Error('nobody may be asked about a locked test'); } });
  // Only the test of the finished step fails.
  const out = await repairProject(run(), env, await verifyProject(env), { maxRounds: 6 });
  assert.deepEqual([isGreen(out.verify), out.rounds, targets(asked)], [true, 4, [MODULE, MODULE, MODULE, MODULE]]);
  assert.equal(fs.readFileSync(path.join(env.projectDir, 'test/01-notes.test.js'), 'utf8'), KEPT_FILES['test/01-notes.test.js']);
});

test('a round after which more fails is undone', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [MODULE]: WRONG_MODULE } });
  const worse = STEP_FILES[MODULE].replaceAll("'/api/orders", "'/api/bookings").replace('router.post(', "db.run('DROP TABLE notes');\n    router.post(");
  withModels(env, { file: () => worse });
  const out = await repairProject(run(), env, await verifyProject(env), { maxRounds: 1 });
  assert.deepEqual([out.rounds, out.reverted, isGreen(out.verify)], [1, 1, false]);
  assert.equal(fs.readFileSync(path.join(env.projectDir, MODULE), 'utf8'), WRONG_MODULE);

  // One test more fails, but the SQL is right now: as much fails as before, so the round stays, whatever share of the tests passes.
  const other = STEP_FILES[MODULE].replaceAll("'/api/orders", "'/api/bookings");
  withModels(env, { file: () => other });
  const first = await verifyProject(env);
  const kept = await repairProject(run(), env, first, { maxRounds: 1 });
  assert.ok(kept.verify.score < first.score);
  assert.deepEqual([kept.reverted, fs.readFileSync(path.join(env.projectDir, MODULE), 'utf8').trim()], [0, other.trim()]);
});

test('with a browser: a page that does nothing is repaired in its script, not in the feature module', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [SCRIPT]: STEP_FILES[SCRIPT].replace('message.textContent = `Thank you', 'form.title = `Thank you') } });
  env.browser = await findProjectBrowser(env.projectDir);
  if (!env.browser) return t.skip('no browser on this computer');
  const asked = withModels(env, {});
  const out = await repairProject(run(), env, await verifyProject(env), { maxRounds: 6 });
  assert.deepEqual([out.verify.ok, out.rounds, targets(asked)], [true, 1, [SCRIPT]], JSON.stringify(out.verify.failures));
  assert.match(asked[0].text, /waited for "Thank you, Ann"/);
});

test('a file of the step that no test notices gets tests, and these belong to the step', TIMEOUT, async (t) => {
  const helper = 'src/discount.js';
  const env = stepProject(t, { files: { [helper]: 'export function discount(cents) {\n  return Math.round(cents * 0.9);\n}\n' } });
  const first = await verifyProject(env);
  assert.deepEqual(first.failures.map((one) => one.files), [[helper]]);
  const name = 'test/src-discount.functions.test.js';
  env.llm = { complete: async () => ({ finishReason: 'stop', providerId: 'p', model: 'm',
    text: `${name}\n\`\`\`\nimport test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { discount } from '../src/discount.js';\ntest('ten percent', () => { assert.equal(discount(1000), 900); });\n\`\`\`\n${END_SENTINEL}` }) };
  const out = await repairProject(run(), env, first, { maxRounds: 6 });
  assert.deepEqual([isGreen(out.verify), env.own.has(name)], [true, true], JSON.stringify(out.verify));
});

/* ─────────────────────────── the review ─────────────────────────── */

const CLEAN = /** @type {any} */ ({ ok: true, checks: [{ name: 'tests', ok: true, skipped: false, output: '' }], failures: [], score: 1 });

test('the reviewer sees the files of the step in full, the others by name, the statements, and is asked about each test', async (t) => {
  const env = stepProject(t);
  const asked = withModels(env, { json: () => ({ verdict: 'approve', issues: [] }) });
  env.plan.files.push({ path: 'src/features/01-notes.js', kind: 'source', purpose: 'p', exports: [], dependsOn: [], covers: [] });
  const review = await askReviewer(env, CLEAN, 1);
  assert.deepEqual([asked.length, review.abstained, review.unseen], [1, false, []]);
  const { text } = asked[0];
  for (const file of Object.keys(STEP_FILES)) assert.ok(text.includes(`--- ${file} ---\n${STEP_FILES[file].trimEnd()}`), file);
  assert.ok(!text.includes(KEPT_FILES['src/features/01-notes.js'].slice(0, 200)));
  assert.match(text, /do not report that something in them is missing or wrong: public\/index\.html, public\/main\.js, public\/style\.css, src\/features\/01-notes\.js, test\/01-notes\.test\.js\./);
  assert.doesNotMatch(text, /lib\/service\.js, /, 'the foundation is described by its rules');
  assert.match(text, /- F2\.1 A visitor who sends the form with a name is thanked\./);
  assert.match(text, /about test\/02-orders\.test\.js and test\/02-orders\.page\.test\.js: .*[^]*would it fail if its statement were untrue\?/);

  await askReviewer({ ...env, own: undefined, step: undefined }, CLEAN, 1);
  assert.doesNotMatch(asked[1].text, /were untrue|Under review is only/);
  assert.match(asked[1].text, /--- src\/features\/01-notes\.js ---/);
});

test('statement tests that do not fit into one request are reviewed in parts, never left out in silence', async (t) => {
  const long = `${STEP_FILES[REQUEST_TEST]}// ${'x'.repeat(40_000)}\n`;
  const env = stepProject(t, { files: { [REQUEST_TEST]: long } });
  const asked = withModels(env, { json: () => ({ verdict: 'approve', issues: [] }) });
  const review = await askReviewer(env, CLEAN, 1);
  assert.deepEqual(review.unseen, []);
  const part = asked.find(({ text }) => text.includes(`--- ${REQUEST_TEST} ---`));
  assert.match(part?.text ?? '', /One question more, about test\/02-orders\.test\.js: /);
});

test('a finding that a test proves nothing is fixed like any other, and a file of an earlier step is not touched', TIMEOUT, async (t) => {
  const weak = STEP_FILES[REQUEST_TEST].replace("json.name, 'Ann'", "json.name.length > 0, true");
  const env = stepProject(t, { files: { [REQUEST_TEST]: weak } });
  const quote = "test('F2.1 a visitor orders and can look the order up', async (t) => {";
  const issue = { severity: 'high', title: 'F2.1 passes for every name', detail: 'Any name would do.', suggestion: 'Compare the name.' };
  const asked = withModels(env, {
    json: (purpose) => (purpose === 'build.review' ? { verdict: 'changes_needed', issues: [
      { ...issue, file: REQUEST_TEST, quote }, { ...issue, file: 'src/features/01-notes.js', quote: "router.get('/api/notes', () => db.all('SELECT id, text FROM notes ORDER BY id'));", title: 'No limit' }] }
      : { findings: [{ number: 1, resolved: true, reason: 'The name is compared now.' }] }),
  });
  env.plan.files.push({ path: 'src/features/01-notes.js', kind: 'source', purpose: 'p', exports: [], dependsOn: [], covers: [] });
  const review = await reviewProject(run(), env, await verifyProject(env), { maxRounds: 1 });
  assert.deepEqual(asked.filter((one) => one.path !== '').map((one) => one.path), [REQUEST_TEST]);
  assert.deepEqual(review.issues.map((one) => [one.file, one.confirmed]), [[REQUEST_TEST, true], ['src/features/01-notes.js', false]]);
  assert.deepEqual(review.fixed, [REQUEST_TEST], JSON.stringify(review.issues));
  assert.match(fs.readFileSync(path.join(env.projectDir, REQUEST_TEST), 'utf8'), /json\.name, 'Ann'/);
});
