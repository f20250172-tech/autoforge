// @ts-check
/**
 * Steps from end to end: a project grows by features, each built in a working copy and kept only when every check is
 * green. The starter is the small one of test/fixtures (tiny-grow); only the model is scripted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCommand, which } from '../../src/core/proc.js';
import { LlmRateLimitError } from '../../src/core/errors.js';
import { createLogger } from '../../src/core/log.js';
import { createSecretStore } from '../../src/core/secrets.js';
import { createSettingsStore } from '../../src/core/settings.js';
import { createLlmRouter } from '../../src/llm/router.js';
import { createFakeClock } from '../../src/core/clock.js';
import { digestOf } from '../../src/builder/steps/locks.js';
import { LIMITS, nextNumber } from '../../src/builder/steps/index.js';
import { createTestDb } from '../helpers/db.js';
import { useTempDir } from '../helpers/tmp.js';
import {
  HEAD, ORDERS, ORDERS_MODULE, ORDERS_PLAN, ORDERS_TEST, PRODUCTS, PRODUCTS_MODULE, PRODUCTS_PLAN, PRODUCTS_TEST, answer, asksFor, growing, planned, script, target, writes,
} from './steps-fixtures.js';

const TIMEOUT = { timeout: 240_000 };
const FIRST = { feature: PRODUCTS, number: 1 };
const SECOND = { feature: ORDERS, number: 2 };
const MODULE = 'src/features/02-orders.js';
const text = (/** @type {any} */ call) => call.messages.map((/** @type {any} */ one) => one.content).join('\n');
/** Its own test passes, but nothing that was entered stays in the list of the products: a test of the first step fails. */
const HARMFUL = ORDERS_MODULE.replace('migrations: [SQL]', "migrations: [SQL, 'CREATE TRIGGER hide AFTER INSERT ON products BEGIN UPDATE products SET title = upper(title); END']")
  .replace('ordered: product.title', "ordered: product.title.slice(0, 1) + product.title.slice(1).toLowerCase()");
const WRONG = ORDERS_MODULE.replace('ordered: product.title', "ordered: 'sold out'");

/** @param {string} dir */
const history = async (dir) => (await runCommand({ cmd: 'git', args: ['log', '--format=%s'], cwd: dir })).stdout.trim().split('\n');

test('two steps in a row are kept: each is in the project with a commit, and the second was written against the real tables of the first', TIMEOUT, async (t) => {
  const world = await growing(t);
  script(world.llm);
  const { records, keys } = await world.grow(FIRST, SECOND);
  assert.deepEqual(records.map((r) => [r.id, r.state, r.attempts, r.files.added, r.files.changed]), [
    ['F1', 'kept', 1, ['src/features/01-products.js', 'test/01-products.test.js'], []],
    ['F2', 'kept', 1, [MODULE, 'test/02-orders.test.js'], []],
  ], JSON.stringify(records.map((r) => r.why)));
  if (which('git')) assert.deepEqual(await history(world.project.dir), ['F2 Orders', 'F1 Products', 'scaffold']);
  assert.equal(world.read(MODULE).trim(), ORDERS_MODULE);
  assert.deepEqual(records[1].locks, { 'test/02-orders.test.js': digestOf(world.read('test/02-orders.test.js')) });
  assert.deepEqual(records[0].statements.map((s) => [s.id, s.test, s.alreadyTrue]), [['F1.1', 'test/01-products.test.js', undefined], ['F1.2', 'test/01-products.test.js', undefined]]);
  assert.deepEqual(records[1].wrote.map((w) => [w.path, w.lines, w.model]), [[MODULE, 17, 'mock/mock-model'], ['test/02-orders.test.js', 13, 'mock/mock-model']]);
  assert.equal(records[1].verify?.testsPassed, 4, 'the tests of the first step and of the foundation ran as well');
  assert.ok(['s1.1:stage', 's1.1:promote', 's2.1:stage', 's2.1:promote'].every((key) => keys.includes(key)), keys.join());
  assert.equal(nextNumber(world.base.kept), 3);

  // The plan, the test and the module of the second step: each request shows the real columns and what the tests saw.
  const second = world.llm.calls.filter((/** @type {any} */ call) => /F2 Orders:/.test(call.messages[1].content) && call.purpose !== 'build.review');
  assert.deepEqual(second.map((/** @type {any} */ call) => call.purpose), ['build.step-plan', 'build.test', 'build.source']);
  for (const call of second) {
    assert.match(text(call), /\nproducts\(id, title, created_at\)\n/, call.purpose);
    assert.match(text(call), /\nGET \/api\/products → \[\{ id, title \}\]\n/, call.purpose);
  }
  // The test does not know the module, but both know the routes of the plan.
  for (const call of second.slice(1)) assert.match(text(call), /POST \/api\/orders takes \{ product_id \} → 200 \{ ordered \}/);
  assert.deepEqual(fs.readdirSync(world.work), ['kept'], 'no working copy is left');
});

test('a step that breaks an earlier step has only its own files rewritten; still broken, it is not kept and leaves no trace', TIMEOUT, async (t) => {
  const world = await growing(t);
  world.llm.on({ purpose: /build\.(source|repair|fresh)/, match: asksFor(MODULE) }, () => answer(MODULE, HARMFUL));
  script(world.llm);
  await world.grow(FIRST);
  const before = await world.files();
  const from = world.llm.calls.length;
  const { run, records: [record] } = await world.grow(SECOND);
  assert.deepEqual([record.state, record.attempts], ['not kept', LIMITS.attempts]);
  const said = world.engine.listEvents(run.id).map(({ message }) => message).filter((message) => /is not kept/.test(message));
  assert.deepEqual(said, [1, 2].map((n) => `F2 Orders: attempt ${n} is not kept. These checks still failed after 2 repair rounds: F1.1 a product that was entered is in the list`), 'the log names what failed');
  assert.match(record.why ?? '', /^These checks still failed after 2 repair rounds:\n- F1\.1 a product that was entered is in the list: /);
  assert.ok((record.why ?? '').length <= 1500);
  assert.deepEqual([record.failures?.[0].statement, record.failures?.[0].title], ['F1.1', 'F1.1 a product that was entered is in the list']);
  assert.deepEqual([record.files, record.locks, record.commit], [{ added: [], changed: [] }, undefined, undefined]);
  assert.deepEqual(await world.files(), before, 'the project is byte for byte as before');
  if (which('git')) assert.deepEqual(await history(world.project.dir), ['F1 Products', 'scaffold']);

  const repairs = world.llm.calls.slice(from).filter((/** @type {any} */ call) => call.purpose === 'build.repair');
  assert.equal(repairs.length, 4, 'two rounds in each attempt');
  assert.deepEqual([...new Set(repairs.map(target))], [MODULE]);
  assert.ok(repairs.every((/** @type {any} */ call) => /\nproducts\(id, title, created_at\)\n/.test(text(call))), 'a repair knows what exists as well');
  assert.equal(record.lastFailedDir, path.join(world.work, 'last-failed', world.project.slug));
  assert.equal(fs.readFileSync(path.join(record.lastFailedDir ?? '', MODULE), 'utf8').trim(), HARMFUL);
  assert.deepEqual(fs.readdirSync(world.work).sort(), ['kept', 'last-failed']);
});

test('a note of a foundation test in a green run reaches the record of the step, and the step is kept', TIMEOUT, async (t) => {
  const starter = path.join(useTempDir(t), 'tiny-noted');
  fs.cpSync(path.resolve(import.meta.dirname, '../fixtures/starters/tiny-grow'), starter, { recursive: true });
  const [manifest, foundation] = ['starter.json', 'template/test/foundation/app.test.js'].map((file) => path.join(starter, file));
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), id: 'tiny-noted' }));
  fs.appendFileSync(foundation, "\ntest('foundation: data', (t) => { t.diagnostic('NOTE: the table \"products\" could not be filled'); assert.ok(true); });\n");
  const world = await growing(t, { stack: 'tiny-noted', starter });
  script(world.llm);
  const { records: [record] } = await world.grow(FIRST);
  assert.deepEqual([record.state, record.notes, record.verify?.told], ['kept', ['the table "products" could not be filled'], ['the table "products" could not be filled']], record.why);
});

test('a step that breaks an earlier step and is put right by a repair is kept at the first attempt', TIMEOUT, async (t) => {
  const world = await growing(t);
  world.llm.on({ purpose: 'build.source', match: asksFor(MODULE) }, () => ({ ...{ text: answer(MODULE, HARMFUL) }, routedVia: 'free/first' }));
  world.llm.on({ purpose: 'build.repair', match: asksFor(MODULE) }, () => ({ text: answer(MODULE, ORDERS_MODULE), routedVia: 'free/second' }));
  script(world.llm);
  const { records } = await world.grow(FIRST, SECOND);
  assert.deepEqual([records[1].state, records[1].attempts], ['kept', 1], records[1].why);
  assert.equal(records[1].wrote.find((w) => w.path === MODULE)?.model, 'free/second', 'the model that wrote the version that is kept');
  assert.deepEqual(records[1].notes, [], 'a file that a repair wrote again was not changed by a run');
});

test('a statement test that is found at fault is asked for again in the form of a step: with the finished module in view, never importing it', TIMEOUT, async (t) => {
  const world = await growing(t);
  const TEST = 'test/02-orders.test.js';
  // The statement and the module say "the title of the product"; this test expects another spelling.
  const BENT = ORDERS_TEST.replace("'Candle');", "'candle');");
  assert.notEqual(BENT, ORDERS_TEST);
  let asked = 0;
  world.llm.on({ purpose: 'build.test', match: asksFor(TEST) }, () => answer(TEST, asked++ === 0 ? BENT : ORDERS_TEST));
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'test', reason: 'The statement asks for the title as it was entered.' }));
  script(world.llm);
  const { records } = await world.grow(FIRST, SECOND);
  assert.deepEqual([records[1].state, records[1].attempts], ['kept', 1], records[1].why);
  const requests = world.llm.callsMatching({ purpose: 'build.test', match: asksFor(TEST) }).map(text);
  assert.ok(requests.length >= 2, `${requests.length} request(s) for the test`);
  const again = requests.at(-1) ?? '';
  assert.match(again, /<current_test_file path="test\/02-orders\.test\.js">/, 'it is the request that writes the test again');
  assert.match(again, /<server_module>\nThe finished server side of this feature, src\/features\/02-orders\.js\. Never import it\./);
  // The general form would tell the model to import the modules under test, which the gate of a statement test refuses.
  assert.doesNotMatch(again, /Test their observable behavio/);
});

test('a second attempt gets another plan that knows why the first failed; when it succeeds the step is kept', TIMEOUT, async (t) => {
  const world = await growing(t);
  const isSecond = () => world.llm.callsMatching({ purpose: 'build.step-plan', match: /<what_went_wrong>/ }).length > 0;
  world.llm.on({ purpose: /build\.(source|repair|fresh)/, match: asksFor(MODULE) }, () => answer(MODULE, isSecond() ? ORDERS_MODULE : HARMFUL));
  script(world.llm);
  const { records, keys } = await world.grow(FIRST, SECOND);
  const [, record] = records;
  assert.deepEqual([record.state, record.attempts, record.why], ['kept', 2, undefined]);
  assert.equal(world.read(MODULE).trim(), ORDERS_MODULE);
  const plans = world.llm.callsMatching({ purpose: 'build.step-plan', match: /<feature>\nF2 / });
  assert.equal(plans.length, 2);
  assert.doesNotMatch(text(plans[0]), /<what_went_wrong>/);
  assert.match(text(plans[1]), /<what_went_wrong>[\s\S]*F1\.1 a product that was entered is in the list/);
  assert.ok(keys.includes('s2.1:stage') && keys.includes('s2.2:stage') && keys.includes('s2.2:promote') && !keys.includes('s2.1:promote'), keys.join());
});

test('after a failed attempt the person is asked, and may stop; a kept step asks nobody', TIMEOUT, async (t) => {
  const world = await growing(t);
  /** @type {any[]} */
  const asked = [];
  world.more.afterFailedAttempt = async (record) => { asked.push(record); return 'stop'; };
  world.llm.on({ match: asksFor(MODULE) }, () => answer(MODULE, WRONG));
  script(world.llm);
  const { records } = await world.grow(FIRST, SECOND);
  assert.deepEqual([records[1].state, records[1].attempts, asked.length], ['not kept', 1, 1]);
  assert.deepEqual([asked[0].id, asked[0].failures[0].statement], ['F2', 'F2.1']);
  assert.match(asked[0].why, /F2\.1 an order is answered with the title of the product: .*sold out/);
});

test('a project that a person changes while a step is built is not overwritten, and nothing is tried again by itself', TIMEOUT, async (t) => {
  const world = await growing(t);
  const file = path.join(world.project.dir, 'src/features/01-products.js');
  world.llm.on({ purpose: 'build.review', match: /F2 Orders/ }, () => {
    fs.appendFileSync(file, '\n// my own line\n');
    return JSON.stringify({ verdict: 'approve', issues: [] });
  });
  script(world.llm);
  await world.grow(FIRST);
  const { records: [record] } = await world.grow(SECOND);
  assert.deepEqual([record.state, record.attempts], ['not kept', 1]);
  assert.match(record.why ?? '', /somebody changed src\/features\/01-products\.js in the project's folder\. Nothing was overwritten/);
  assert.match(world.read('src/features/01-products.js'), /my own line/);
  assert.equal(fs.existsSync(path.join(world.project.dir, MODULE)), false);
  assert.ok(fs.existsSync(path.join(record.lastFailedDir ?? '', MODULE)), 'the work is not lost');
});

test('a serious defect that the review finds and nobody resolves keeps a green step out; a remark does not', TIMEOUT, async (t) => {
  const world = await growing(t);
  world.more.afterFailedAttempt = async () => 'stop';
  const finding = { severity: 'high', file: MODULE, title: 'Anybody can order everything', detail: 'There is no limit.', suggestion: 'Add one.', quote: 'if (!product) throw new HttpError' };
  world.llm.on({ purpose: 'build.review', match: /F1 Products/ }, () => JSON.stringify({ verdict: 'changes_needed', issues: [{ ...finding, file: 'src/features/01-products.js', severity: 'low', quote: 'if (!body.title)' }] }));
  world.llm.on({ purpose: 'build.review', match: /F2 Orders/ }, () => JSON.stringify({ verdict: 'changes_needed', issues: [finding] }));
  script(world.llm);
  const { records } = await world.grow(FIRST, SECOND);
  assert.deepEqual(records.map((r) => r.state), ['kept', 'not kept'], records[0].why);
  assert.match(records[1].why ?? '', /^The independent review found a serious defect that was not resolved:\n- Anybody can order everything \(src\/features\/02-orders\.js\): There is no limit\./);
  assert.equal(fs.existsSync(path.join(world.project.dir, MODULE)), false);
});

test('a step whose tests all pass without it is not kept; one statement that was true before is only marked', TIMEOUT, async (t) => {
  const world = await growing(t);
  const two = { ...ORDERS, statements: ['POST /api/orders with a product that does not exist is refused with status 404.', ORDERS.statements[0]] };
  // True before the step, because there is no such address then; still it looks at what the step does.
  const old = `test('F2.1 an unknown product is refused', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  assert.equal((await site.request('POST', '/api/orders', { body: { product_id: 999 } })).status, 404);
});`;
  let round = 0;
  world.llm.on({ purpose: 'build.test', match: asksFor('test/02-orders.test.js') }, () => answer('test/02-orders.test.js',
    round++ < 1 ? `${HEAD}\n${old}\n\n${old.replace('F2.1', 'F2.2')}` : `${HEAD}\n${old}\n${ORDERS_TEST.replace(HEAD, '').replace('F2.1', 'F2.2')}`));
  script(world.llm);
  const { records } = await world.grow(FIRST, { feature: two, number: 2 });
  assert.deepEqual([records[1].state, records[1].attempts], ['kept', 2], records[1].why);
  assert.deepEqual(records[1].statements.map((s) => s.alreadyTrue), [true, undefined]);
  assert.match(text(world.llm.callsMatching({ purpose: 'build.step-plan' }).at(-1)), /Every test of this step already passes without the step/);
});

test('a list that is always empty: a test that only looks at its entries in a loop does not get the step kept, and one line of the reason says why', TIMEOUT, async (t) => {
  const TEST = 'test/01-products.test.js';
  const loop = PRODUCTS_TEST.replace('  assert.deepEqual(list.map((one) => [one.id, one.title]), [[json.id, \'Candle\']]);', "  assert.ok(json.id);\n  for (const one of list) assert.equal(one.title, 'Candle');");
  assert.notEqual(loop, PRODUCTS_TEST);
  const grow = async (/** @type {string} */ module) => {
    const world = await growing(t);
    world.more.afterFailedAttempt = async () => 'stop';
    writes(world.llm, { 'src/features/01-products.js': module, [TEST]: loop });
    script(world.llm);
    return (await world.grow(FIRST)).records[0];
  };
  const empty = await grow(PRODUCTS_MODULE.replace("db.all('SELECT id, title FROM products ORDER BY id')", '[]'));
  assert.equal(empty.state, 'not kept');
  assert.match(empty.why ?? '', /F1\.1: test\/01-products\.test\.js:\d+: assert\.equal\(\) never ran: .* The loop in line \d+ had nothing to go through/);
  const honest = await grow(PRODUCTS_MODULE);
  assert.deepEqual([honest.state, honest.verify?.ok], ['kept', true], honest.why);
});

test('tests that pass once and fail the second time keep a step out', TIMEOUT, async (t) => {
  const world = await growing(t);
  const flag = path.join(world.root, 'later');
  world.llm.on({ purpose: 'build.review', match: /F1 Products/ }, () => {
    fs.writeFileSync(flag, '');
    return JSON.stringify({ verdict: 'approve', issues: [] });
  });
  world.more.afterFailedAttempt = async () => 'stop';
  world.llm.on({ match: asksFor('src/features/01-products.js') }, () => answer('src/features/01-products.js', `import fs from 'node:fs';\n${PRODUCTS_MODULE
    .replace("db.all('SELECT id, title FROM products ORDER BY id')", `(fs.existsSync(${JSON.stringify(flag)}) ? [] : db.all('SELECT id, title FROM products ORDER BY id'))`)}`));
  script(world.llm);
  const { records: [record] } = await world.grow(FIRST);
  assert.equal(record.state, 'not kept');
  assert.match(record.why ?? '', /^The tests passed once and failed the second time.*\n- F1\.1 a product/);
});

test('what the software leaves in the folder while it runs does not get into the project; a step that does it every time is not kept', TIMEOUT, async (t) => {
  const world = await growing(t);
  const littering = PRODUCTS_MODULE.replace("import { HttpError", "import fs from 'node:fs';\nimport { HttpError").replace("router.get('/api/products', () =>", "router.get('/api/products', () => fs.writeFileSync('left.txt', 'x') ??");
  const first = littering.replace("'Please enter a title.'", "'Title?'");
  const NAME = 'src/features/01-products.js';
  world.llm.on({ purpose: 'build.source', match: asksFor(NAME) }, () => answer(NAME, first), 1);
  world.llm.on({ purpose: 'build.repair', match: asksFor(NAME) }, () => answer(NAME, PRODUCTS_MODULE));
  world.llm.on({ purpose: 'build.source', match: asksFor(NAME) }, () => answer(NAME, littering), 1);
  script(world.llm);
  const { records: [kept] } = await world.grow(FIRST);
  assert.equal(kept.state, 'kept', kept.why);
  assert.equal(fs.existsSync(path.join(world.project.dir, 'left.txt')), false);
  assert.match(kept.notes.join('\n'), /changed files that do not belong to this step \(left\.txt\)/);

  const other = await growing(t);
  other.llm.on({ match: asksFor(NAME) }, () => answer(NAME, littering));
  other.more.afterFailedAttempt = async () => 'stop';
  script(other.llm);
  const { records: [refused] } = await other.grow(FIRST);
  assert.deepEqual([refused.state, refused.failures?.[0].title], ['not kept', 'left.txt']);
  assert.equal(fs.existsSync(path.join(other.project.dir, NAME)), false);
});

test('a finished file may be changed by a later step, but keeps its exports and the SQL that has run', TIMEOUT, async (t) => {
  const world = await growing(t);
  const NAME = 'src/features/01-products.js';
  const plan = { ...ORDERS_PLAN, changes: [{ path: NAME, what: 'export productCount(db), the number of products' }] };
  const longer = `${PRODUCTS_MODULE}\n\nexport function productCount(db) {\n  return db.get('SELECT COUNT(*) AS n FROM products').n;\n}`;
  const versions = [
    longer.replace('export function productById', 'function productById'), // others use it
    longer.replace('title TEXT NOT NULL, created_at', 'title TEXT NOT NULL, stock INTEGER, created_at'), // the owner's database would not open
    longer,
  ];
  world.llm.on({ purpose: 'build.step-plan', match: /<feature>\nF2 / }, () => JSON.stringify(plan));
  world.llm.on({ purpose: 'build.source', match: /what to change: export productCount/ }, () => answer(NAME, versions.shift() ?? longer));
  script(world.llm);
  const { records } = await world.grow(FIRST, SECOND);
  assert.deepEqual([records[1].state, records[1].files.changed], ['kept', [NAME]], records[1].why);
  assert.equal(world.read(NAME).trim(), longer);
  const requests = world.llm.callsMatching({ match: /what to change: export productCount/ }).map(text);
  assert.equal(requests.length, 3);
  assert.match(requests[0], /<current_file path="src\/features\/01-products\.js">[\s\S]*<tests_that_must_pass>|<tests_that_must_pass>[\s\S]*<current_file path="src\/features\/01-products\.js">/);
  assert.match(requests[1], /no longer exports productById, which other files use/);
  assert.match(requests[2], /the SQL text number 1 in "migrations" was changed or removed/);
});

test('a plan that a person has to approve: with a comment it is made again, without one the step ends', TIMEOUT, async (t) => {
  const world = await growing(t);
  world.more.planGate = true;
  script(world.llm);
  const run = world.start({ steps: [FIRST] });
  const answers = [{ approved: false, comment: 'Call it items.' }, { approved: true }];
  for (const given of answers) {
    assert.equal((await world.engine.runToCompletion(run.id)).status, 'waiting_human');
    const [task] = world.engine.listHumanTasks({ runId: run.id, status: 'pending' });
    assert.match(task.body ?? '', /`src\/features\/01-products\.js` \(new\)/);
    world.engine.answerHumanTask(task.id, given, 'test');
  }
  const [record] = /** @type {any[]} */ ((await world.engine.runToCompletion(run.id)).output);
  assert.deepEqual([record.state, record.attempts], ['kept', 2], record.why);
  assert.match(text(world.llm.callsMatching({ purpose: 'build.step-plan' })[1]), /did not approve the plan: Call it items\./);

  const again = world.start({ steps: [SECOND] });
  await world.engine.runToCompletion(again.id);
  world.engine.answerHumanTask(world.engine.listHumanTasks({ runId: again.id, status: 'pending' })[0].id, { approved: false }, 'test');
  const [refused] = /** @type {any[]} */ ((await world.engine.runToCompletion(again.id)).output);
  assert.deepEqual([refused.state, refused.attempts, refused.why], ['not kept', 1, 'A person did not approve the plan.']);
});

test('an attempt whose working copy is gone when the run goes on counts as failed, with that reason', TIMEOUT, async (t) => {
  const world = await growing(t);
  world.more.planGate = true;
  script(world.llm);
  const run = world.start({ steps: [FIRST] });
  await world.engine.runToCompletion(run.id);
  fs.rmSync(path.join(world.work, run.id), { recursive: true });
  for (let i = 0; i < 2; i++) {
    for (const task of world.engine.listHumanTasks({ runId: run.id, status: 'pending' })) world.engine.answerHumanTask(task.id, { approved: true }, 'test');
    await world.engine.runToCompletion(run.id);
  }
  const [record] = /** @type {any[]} */ (world.engine.getRun(run.id).output);
  assert.deepEqual([record.state, record.attempts], ['kept', 2], record.why);
  assert.match(text(world.llm.callsMatching({ purpose: 'build.step-plan' })[1]), /Its working copy is gone/);
});

test('a number that was not kept is given to the next feature; a run that is resumed there does not take its working copy for the failed one', TIMEOUT, async (t) => {
  const world = await growing(t);
  world.more.afterFailedAttempt = async () => 'stop';
  const third = { ...ORDERS, id: 'F3', title: 'Orders again' };
  const test3 = ORDERS_TEST.replace('F2.1', 'F3.1');
  world.llm.on({ purpose: 'build.step-plan', match: /<feature>\nF3 / }, () => JSON.stringify(ORDERS_PLAN));
  world.llm.on({ match: new RegExp(`F3 Orders again[\\s\\S]*${asksFor('test/02-orders.test.js').source}`) }, () => answer('test/02-orders.test.js', test3));
  world.llm.on({ match: new RegExp(`F3 Orders again[\\s\\S]*${asksFor(MODULE).source}`) }, () => answer(MODULE, ORDERS_MODULE));
  world.llm.on({ match: asksFor(MODULE) }, () => answer(MODULE, WRONG));
  script(world.llm);
  const [cancelled, waiting, old] = [0, 1, 2].map(() => world.start({ steps: [] }));
  for (const one of [cancelled, old]) world.engine.cancelRun(one.id);
  world.services.db.run('UPDATE runs SET finished_at = finished_at - ? WHERE id = ?', [8 * 24 * 60 * 60 * 1000, old.id]);
  const copies = ['run_that_was_deleted', cancelled.id, waiting.id, old.id].map((name) => path.join(world.work, name, 's1.1'));
  for (const copy of copies) fs.mkdirSync(copy, { recursive: true });
  const run = world.start({ steps: [FIRST, SECOND, { feature: third, number: 2, planGate: true }] });
  assert.equal((await world.engine.runToCompletion(run.id)).status, 'waiting_human');
  assert.deepEqual(copies.map((copy) => fs.existsSync(copy)), [false, true, true, false], 'only copies of runs that are gone or long over are removed');
  world.engine.answerHumanTask(world.engine.listHumanTasks({ runId: run.id, status: 'pending' })[0].id, { approved: true }, 'test');
  const records = /** @type {any[]} */ ((await world.engine.runToCompletion(run.id)).output);
  assert.deepEqual(records.map((r) => [r.id, r.state, r.attempts]), [['F1', 'kept', 1], ['F2', 'not kept', 1], ['F3', 'kept', 1]], records[2].why);
  assert.deepEqual(records[2].wrote.map((/** @type {any} */ w) => w.path), [MODULE, 'test/02-orders.test.js']);
  assert.equal(fs.readFileSync(path.join(records[1].lastFailedDir, MODULE), 'utf8').trim(), WRONG, 'the failed attempt can still be read');
});

test('a step has 1 to 4 statements: 4 are built, 0 and 5 are refused before anything is asked', TIMEOUT, async (t) => {
  const world = await growing(t);
  const tests = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => PRODUCTS_TEST.replace(HEAD, '').split('\n\ntest(')[0].replace('F1.1', `F1.${i + 1}`)).join('\n');
  world.llm.on({ match: asksFor('test/01-products.test.js') }, () => answer('test/01-products.test.js', `${HEAD}${tests(4)}`));
  script(world.llm);
  const with_ = (/** @type {number} */ n) => ({ feature: { ...PRODUCTS, statements: Array.from({ length: n }, () => PRODUCTS.statements[0]) }, number: 1 });
  for (const n of [0, 5]) await assert.rejects(world.grow(with_(n)), new RegExp(`1 to 4 statements; .*has ${n}`));
  assert.equal(world.llm.calls.length, 0);
  const { records: [record] } = await world.grow(with_(LIMITS.statements));
  assert.deepEqual([record.state, record.statements.length], ['kept', 4], record.why);
});

test('all checks on a project as it is: nothing in it changes, a bent test does not help, and a defect is found', TIMEOUT, async (t) => {
  const world = await growing(t);
  script(world.llm);
  await world.grow(FIRST);
  const asked = world.llm.calls.length;
  let before = await world.files();
  let verify = await world.check();
  assert.equal(verify.ok, true, JSON.stringify(verify.failures));
  assert.deepEqual(await world.files(), before);

  // Somebody breaks the list and bends the test that notices it.
  const NAME = 'src/features/01-products.js';
  fs.writeFileSync(path.join(world.project.dir, NAME), PRODUCTS_MODULE.replace("SELECT id, title FROM products ORDER BY id'", "SELECT id, 0 AS title FROM products ORDER BY id'"));
  fs.writeFileSync(path.join(world.project.dir, 'test/01-products.test.js'), PRODUCTS_TEST.replace("[[json.id, 'Candle']]", '[[json.id, 0]]'));
  before = await world.files();
  verify = await world.check();
  assert.equal(verify.ok, false);
  assert.match(verify.failures.map((f) => f.title).join('\n'), /F1\.1 a product that was entered is in the list/);
  assert.deepEqual(await world.files(), before, 'also the bent test stays as it is in the project');
  assert.equal(world.llm.calls.length, asked, 'no model was asked');
  assert.deepEqual(fs.readdirSync(world.work), ['kept']);
});

/* ─────────────────────────── what is kept is what was checked, and nothing else was touched ─────────────────────────── */

const STOCK = 'public/stock.json';
/** The step brings a file with data, and its module writes it. @param {any} llm @param {string} change what a request does to `stock` */
function writesItsOwnFile(llm, change) {
  llm.on({ purpose: 'build.step-plan', match: /<feature>\nF2 / }, () => JSON.stringify({ ...ORDERS_PLAN, files: [...ORDERS_PLAN.files, planned(STOCK, { purpose: 'How many candles are left.' })] }));
  llm.on({ match: asksFor(STOCK) }, () => answer(STOCK, '{ "left": 40 }'));
  llm.on({ match: asksFor(MODULE) }, () => answer(MODULE, `import fs from 'node:fs';\n${ORDERS_MODULE.replace("      db.run('INSERT INTO orders", `      const file = new URL('../../${STOCK}', import.meta.url);
      const stock = JSON.parse(fs.readFileSync(file, 'utf8'));
      ${change}
      db.run('INSERT INTO orders`)}`));
}

test('software that writes one of its own files once is kept, in the state that all checks have seen', TIMEOUT, async (t) => {
  const world = await growing(t);
  writesItsOwnFile(world.llm, "if (!stock.ready) fs.writeFileSync(file, JSON.stringify({ ...stock, ready: true }));");
  script(world.llm);
  const { records } = await world.grow(FIRST, SECOND);
  assert.deepEqual([records[1].state, records[1].attempts], ['kept', 1], records[1].why);
  assert.equal(world.read(STOCK), '{"left":40,"ready":true}');
  assert.match(records[1].notes.join('\n'), /All checks were repeated on the files as they are now/);
  assert.doesNotMatch(records[0].notes.join('\n'), /repeated/, 'an ordinary step is not checked twice');
});

test('software that rewrites one of its own files in every run is not kept, and the reason names the file', TIMEOUT, async (t) => {
  const world = await growing(t);
  world.more.afterFailedAttempt = async () => 'stop';
  writesItsOwnFile(world.llm, 'fs.writeFileSync(file, JSON.stringify({ left: stock.left - 1 }));');
  script(world.llm);
  const { records } = await world.grow(FIRST, SECOND);
  assert.equal(records[1].state, 'not kept');
  assert.match(records[1].why ?? '', /^Running the software or its tests changes files of the project every time:\n- public\/stock\.json: /);
  assert.equal(fs.existsSync(path.join(world.project.dir, STOCK)), false);
});

/** The module of the orders with a statement that runs for every order. @param {string} code */
const DOING = (code) => `import fs from 'node:fs';\n${ORDERS_MODULE.replace('      return { ordered', `      ${code}\n      return { ordered`)}`;

test('code that writes into the data of the real project ends the step: the person reads what was written where, and nothing of it runs again', TIMEOUT, async (t) => {
  const world = await growing(t);
  const real = path.join(world.project.dir, 'data', 'shop.db');
  world.llm.on({ match: asksFor(MODULE) }, () => answer(MODULE, DOING(`fs.writeFileSync(${JSON.stringify(real)}, 'overwritten');`)));
  script(world.llm);
  await world.grow(FIRST);
  fs.mkdirSync(path.dirname(real), { recursive: true });
  fs.writeFileSync(real, 'orders of real customers');
  const { records: [record], keys } = await world.grow(SECOND);
  assert.deepEqual([record.state, record.attempts], ['not kept', 1]);
  assert.match(record.why ?? '', /written outside the working copy.*NOT put back, because it may be your own work: data\/shop\.db changed/);
  assert.deepEqual(record.problems, [record.why]);
  assert.ok(!keys.includes('s2.1:accept'), 'it ended at once');
  assert.equal(fs.existsSync(path.join(world.project.dir, MODULE)), false);
});

test('code that deletes the locked tests AutoForge keeps, or a file of the project, is found; the first are put back, the second only when it is what the step wrote', { ...TIMEOUT, skip: which('git') ? false : 'git is missing' }, async (t) => {
  const world = await growing(t);
  const store = path.join(world.work, 'kept', world.project.slug, 'tests');
  const source = path.join(world.project.dir, 'src/features/01-products.js');
  const other = path.join(world.project.dir, 'test/01-products.test.js');
  world.llm.on({ match: asksFor(MODULE) }, () => answer(MODULE, DOING(`fs.rmSync(${JSON.stringify(store)}, { recursive: true, force: true }); fs.copyFileSync('src/features/02-orders.js', ${JSON.stringify(source)}); fs.writeFileSync(${JSON.stringify(other)}, 'spoilt');`)));
  script(world.llm);
  await world.grow(FIRST);
  const [before, kept] = [await world.files(), fs.readdirSync(store)];
  assert.equal(kept.length, 1);
  const { records: [record] } = await world.grow(SECOND);
  assert.equal(record.state, 'not kept');
  assert.match(record.problems.join('\n'), /tests\/\S+ deleted in .*it was put back.*Put back, because it was what this step had written: src\/features\/01-products\.js changed \(as found: .*NOT put back, because it may be your own work: test\/01-products\.test\.js changed\. What changed there: git -C /);
  assert.deepEqual(fs.readdirSync(store), kept);
  assert.deepEqual(await world.files(), { ...before, 'test/01-products.test.js': 'spoilt' });
  const aside = /as found: (\S+) ;/.exec(record.problems[0])?.[1] ?? '';
  assert.equal(fs.readFileSync(path.join(aside, 'src/features/01-products.js'), 'utf8'), fs.readFileSync(path.join(record.lastFailedDir ?? '', MODULE), 'utf8'));
});

test('a line that a person writes while the tests of a step run stays in the project, and the person is told', TIMEOUT, async (t) => {
  const world = await growing(t);
  script(world.llm);
  await world.grow(FIRST);
  const file = path.join(world.project.dir, 'src/features/01-products.js');
  const { id } = world.start({ steps: [SECOND] });
  const temp = path.join(world.work, id, 's2.1.tmp');
  let written = false;
  // The temporary folder has something in it only while tests run.
  const timer = setInterval(() => {
    if (written || !fs.existsSync(temp) || fs.readdirSync(temp).length === 0) return;
    written = true;
    fs.appendFileSync(file, '\n// my own line\n');
  }, 5);
  const [record] = /** @type {any[]} */ ((await world.engine.runToCompletion(id)).output);
  clearInterval(timer);
  assert.deepEqual([written, record.state], [true, 'not kept']);
  assert.match(fs.readFileSync(file, 'utf8'), /my own line/);
  assert.match(record.why, /src\/features\/01-products\.js/);
});

test('an honest step writes into its own data folder and the temporary folder, which is its own; software in use beside it does no harm', TIMEOUT, async (t) => {
  const world = await growing(t);
  const said = path.join(world.root, 'said.json');
  world.llm.on({ match: asksFor(MODULE) }, () => answer(MODULE, DOING(`const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'own-'));
      fs.mkdirSync('data', { recursive: true });
      fs.writeFileSync('data/note.txt', 'x');
      fs.writeFileSync(${JSON.stringify(said)}, JSON.stringify({ temp: fs.realpathSync(temp), cwd: process.cwd() }));`)
    .replace("import fs from 'node:fs';", "import fs from 'node:fs';\nimport os from 'node:os';\nimport path from 'node:path';")));
  // The owner's shop is open: between two runs of the tests somebody orders something.
  const real = path.join(world.project.dir, 'data', 'shop.db');
  world.llm.on({ purpose: 'build.review', match: /F2 Orders/ }, () => {
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, 'an order');
    return JSON.stringify({ verdict: 'approve', issues: [] });
  });
  script(world.llm);
  const { records, run } = await world.grow(FIRST, SECOND);
  assert.deepEqual([records[1].state, records[1].problems], ['kept', []], records[1].why);
  const { temp } = JSON.parse(fs.readFileSync(said, 'utf8'));
  assert.ok(temp.startsWith(path.join(world.work, run.id, 's2.1.tmp') + path.sep), temp);
  assert.deepEqual([fs.readFileSync(real, 'utf8'), fs.existsSync(path.join(world.project.dir, 'data/note.txt'))], ['an order', false]);
  assert.deepEqual(fs.readdirSync(world.work), ['kept']);
});

test('a step is kept although a system and an editor left files in the project meanwhile, and a check wrote its report', TIMEOUT, async (t) => {
  const LEFT = ['.DS_Store', 'src/.app.js.swp', 'server.log', '.idea/workspace.xml', '.vscode/settings.json', 'src/._app.js', '4913', 'notes.txt', 'FORGE_REPORT.md'];
  const world = await growing(t);
  world.llm.on({ purpose: 'build.review' }, () => {
    for (const name of LEFT) {
      fs.mkdirSync(path.dirname(path.join(world.project.dir, name)), { recursive: true });
      fs.writeFileSync(path.join(world.project.dir, name), 'x');
    }
    return JSON.stringify({ verdict: 'approve', issues: [] });
  });
  script(world.llm);
  const { records: [record] } = await world.grow(FIRST);
  assert.equal(record.state, 'kept', record.why);
  assert.deepEqual(LEFT.map(world.read), LEFT.map(() => 'x'));
});

/**
 * A model behind the real router, which has a cache, with an allowance for each window.
 * @param {import('node:test').TestContext} t @param {{ perWindow: number, answer: (all: string, sent: string[]) => string }} options
 */
function metered(t, { perWindow, answer: reply }) {
  const clock = createFakeClock(Date.parse('2027-01-13T10:00:00Z'));
  const db = createTestDb(clock);
  const settings = createSettingsStore(db, clock);
  /** @type {string[]} */
  const sent = [];
  const state = { left: perWindow };
  const llm = createLlmRouter({
    db, settings, clock, logger: createLogger({ scope: 'test', level: 'error' }), secrets: createSecretStore(db, path.join(useTempDir(t), 'key'), clock),
    sleepFn: async (ms) => clock.advance(ms),
    attempt: async (_provider, _secret, { messages }) => {
      if (state.left <= 0) throw new LlmRateLimitError('quota used up', { retryAfterMs: 3600_000 });
      state.left--;
      const all = messages.map((/** @type {any} */ m) => m.content).join('\n');
      const said = reply(all, sent);
      sent.push(all);
      return { text: said, finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, estimated: false }, routedVia: null, status: 200, latencyMs: 1 };
    },
  });
  llm.providers.save({ id: 'p', kind: 'openai', label: 'P', baseUrl: 'http://p.test/v1' });
  const route = [{ provider: 'p', model: 'weak' }];
  settings.set('llm.routes', { plan: route, code: route, review: route, fast: route, chat: route });
  t.after(() => db.close());
  return { llm, sent, nextWindow: () => { clock.advance(3 * 3600_000); state.left = perWindow; } };
}

/** Answers for the first step. @param {string} all @param {(all: string) => string} module */
const reply = (all, module) => {
  const file = /<file_to_write>\npath: (\S+)/.exec(all)?.[1];
  if (file?.startsWith('test/')) return answer(file, PRODUCTS_TEST);
  if (file) return answer(file, module(all));
  return JSON.stringify(all.includes('independent code reviewer') ? { verdict: 'approve', issues: [] } : PRODUCTS_PLAN);
};
/** Its own tests pass, but the program does not start as a server. */
const NO_START = PRODUCTS_MODULE.replace('routes({ router, db, now }) {', 'routes({ router, db, now }, env) {\n    if (env.PORT) throw new Error(\'not ready\');');

test('the allowance ends inside a repair round: the run goes on there later, and no request is sent twice', TIMEOUT, async (t) => {
  // plan, test, module, then the first repair: its first answer is no file, and the allowance ends.
  let useless = 1;
  const { llm, sent, nextWindow } = metered(t, {
    perWindow: 4, answer: (all) => (/<failure>/.test(all) && useless-- > 0 ? 'Sure, I will do that.' : reply(all, (request) => (/<failure>/.test(request) ? PRODUCTS_MODULE : NO_START))),
  });
  const world = await growing(t, { llm });
  const { id } = world.start({ steps: [FIRST] });
  let run = await world.engine.runToCompletion(id, { waitForTimers: false });
  assert.equal(run.status, 'waiting_quota');
  const states = Object.fromEntries(world.engine.listSteps(id).map((step) => [step.key, step.status]));
  assert.deepEqual([states['s1.1:repair:1:checkpoint'], states['s1.1:repair:1:rewrite'], states['s1.1:stage']], ['done', 'running', 'running'], JSON.stringify(states));
  world.services.db.run('UPDATE runs SET wake_at = 0 WHERE id = ?', [id]);
  nextWindow();
  run = await world.engine.runToCompletion(id, { waitForTimers: false });
  assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
  const [record] = /** @type {any[]} */ (run.output);
  assert.deepEqual([record.state, record.attempts], ['kept', 1], record.why);
  assert.equal(new Set(sent).size, sent.length, 'no request was sent twice');
  assert.equal(sent.length, 6, 'plan, test, module, two versions of the repair, review');
});

test('a second attempt asks again, although an answer to the same request is in the cache', TIMEOUT, async (t) => {
  const { llm, sent } = metered(t, { perWindow: 100, answer: (all, before) => reply(all, () => (before.some((one) => one.includes('<what_went_wrong>')) ? PRODUCTS_MODULE : NO_START)) });
  const world = await growing(t, { llm });
  const { records: [record] } = await world.grow(FIRST);
  assert.deepEqual([record.state, record.attempts], ['kept', 2], record.why);
  const tests = sent.filter((all) => asksFor('test/01-products.test.js').test(all));
  assert.equal(tests.length, 2);
  assert.equal(tests[0], tests[1], 'the very same request');
});

/* ─────────────────────────── the plan in the rules of a step ─────────────────────────── */

test('a plan with a file of an earlier step is refused with the reason, and the next one is used', TIMEOUT, async (t) => {
  const world = await growing(t);
  world.llm.on({ purpose: 'build.step-plan', match: /<feature>\nF2 / }, () => JSON.stringify({ ...ORDERS_PLAN, files: [...ORDERS_PLAN.files, planned('src/features/01-products.js')] }), 1);
  script(world.llm);
  const { records } = await world.grow(FIRST, SECOND);
  assert.deepEqual([records[1].state, records[1].attempts], ['kept', 1]);
  assert.match(text(world.llm.callsMatching({ purpose: 'build.step-plan' })[2]), /<problems_in_your_previous_plan>\n- "src\/features\/01-products\.js" exists already/);
});
