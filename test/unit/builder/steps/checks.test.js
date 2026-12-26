// @ts-check
/** What is checked in a step: acceptance, sql, reach, and all of it in `verifyProject`. Real projects on the web starter. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { findProjectBrowser } from '../../../../src/builder/browser.js';
import { digestsOf } from '../../../../src/builder/foundation.js';
import { listProjectFiles } from '../../../../src/builder/projects.js';
import { repairProject } from '../../../../src/builder/repair.js';
import { runNodeTests } from '../../../../src/builder/test-run.js';
import { hollowRoutes, switchedOffIn } from '../../../../src/builder/steps/check-off.js';
import { checkStatements } from '../../../../src/builder/steps/check-statements.js';
import { fixedSql } from '../../../../src/builder/steps/check-sql.js';
import { emptyRecord, keepRecordsOf, openRecord, stepChecks, testsThatPassBefore } from '../../../../src/builder/steps/checks.js';
import { isGreen, verifyProject } from '../../../../src/builder/verify.js';
import { KEPT_FILES, MODULE, PAGE_TEST, REQUEST_TEST, SCRIPT, STEP_FILES, stepProject, write } from './checks-project.js';

const TIMEOUT = { timeout: 240_000 };
/** @param {any} result @param {string} name */
const checkIn = (result, name) => result.checks.find((/** @type {any} */ check) => check.name === name);
const failuresOf = (/** @type {any} */ result, /** @type {string} */ check) => result.failures.filter((/** @type {any} */ failure) => failure.check === check);

/** Run the tests of the project as `verifyProject` does and make the checks. @param {any} env */
async function recorded(env) {
  emptyRecord(env.step.recordDir);
  const tests = fs.readdirSync(path.join(env.projectDir, 'test')).filter((name) => name.endsWith('.test.js')).map((name) => `test/${name}`);
  const run = await runNodeTests(env.projectDir, tests, { browser: env.browser, env: { TEST_RECORD: env.step.recordDir } });
  assert.equal(run.ok, true, run.output);
  return stepChecks(env);
}

/* ─────────────────────────── acceptance ─────────────────────────── */

test('acceptance: every statement of every feature has its test, in both test files of the step', TIMEOUT, async (t) => {
  const env = stepProject(t);
  const good = await stepChecks(env, { testsPassed: false });
  assert.deepEqual([checkIn(good, 'acceptance').ok, checkIn(good, 'acceptance').output], [true, 'each of the 3 statement(s) has its test']);

  const rename = (/** @type {string} */ file, /** @type {string} */ id) => STEP_FILES[file].replace(`test('${id} `, "test('");
  for (const file of [REQUEST_TEST, PAGE_TEST]) {
    write(env.projectDir, { ...STEP_FILES, [file]: rename(file, 'F2.2').replace(/test\('(?!F2)[^]*$/, '') });
    const [failure, ...more] = failuresOf(await stepChecks(env, { testsPassed: false }), 'acceptance');
    assert.deepEqual([failure.title, failure.files, failure.ownFault, more], [`${file}: no test for F2.2`, [file], true, []]);
    assert.match(failure.detail, /F2\.2 A visitor who gives no name reads that it is missing\./);
  }
});

test('acceptance: a step without a page test needs the request test only', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [PAGE_TEST]: null } });
  assert.equal(checkIn(await stepChecks(env, { testsPassed: false }), 'acceptance').ok, true);
});

test('acceptance: a statement of a finished feature without its test is a failure that no test of the step can solve', TIMEOUT, async (t) => {
  const env = stepProject(t);
  env.step.kept[0].statements.push({ id: 'F1.2', text: 'The owner deletes a note.', test: 'test/01-notes.test.js' });
  const [failure] = failuresOf(await stepChecks(env, { testsPassed: false }), 'acceptance');
  assert.deepEqual([failure.title, failure.files, failure.ownFault], ['test/01-notes.test.js: no test for F1.2', ['test/01-notes.test.js'], undefined]);
  // All checks on the project as it is, with nothing in the making.
  write(env.projectDir, { [REQUEST_TEST]: null, [PAGE_TEST]: null });
  const whole = await stepChecks({ ...env, own: undefined }, { testsPassed: false });
  assert.match(checkIn(whole, 'acceptance').output, /F1\.2/);
  assert.doesNotMatch(checkIn(whole, 'acceptance').output, /F2/);
});

test('acceptance: a test file that the gate refused and that stayed on disk does not count', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [REQUEST_TEST]: `import { feature } from '../${MODULE}';\n${STEP_FILES[REQUEST_TEST]}` } });
  const [failure] = failuresOf(await stepChecks(env, { testsPassed: false }), 'acceptance');
  assert.deepEqual([failure.files, failure.ownFault], [[REQUEST_TEST], true]);
  assert.match(failure.title, /^test\/02-orders\.test\.js cannot stand for the statements: it imports "\.\.\/src\/features/);
});

/* ─────────────────────────── sql ─────────────────────────── */

const found = (/** @type {string} */ content) => fixedSql([{ file: 'a.js', content }]).map(({ sql }) => sql);

test('sql: complete statements are found wherever they are written', () => {
  const content = `const ALL = 'SELECT id FROM orders';
const Q = { one: "SELECT id FROM orders WHERE id = ?", add: \`INSERT INTO orders (name)
  VALUES (?)\` };
db.run('UPDATE orders SET name = ? WHERE id = ?', a, b); db.run("DELETE FROM orders");
db.all(\`WITH late AS (SELECT id FROM orders) SELECT id FROM late\`); db.get('select nam from orders'); db.get('SELECT 1');`;
  assert.equal(found(content).length, 8);
  assert.deepEqual(fixedSql([{ file: 'a.js', content }]).map(({ line }) => line), [1, 2, 2, 4, 4, 5, 5, 5]);
});

test('sql: what is no SQL, or only a part of a statement, is not judged', () => {
  for (const content of [
    "router.admin('DELETE', '/x', f);", "const label = 'Select a date from the list';", "el('p', 'Delete from your cart');", "throw new HttpError(409, 'UPDATE REQUIRED');",
    "const t = 'With love';", "// db.all('SELECT x FROM y')", 'db.all(`SELECT ${COLUMNS} FROM orders`);', "db.all('SELECT o.id, c.name FROM orders o ' + JOIN);", "db.all(HEAD + 'SELECT x FROM y');",
    "db.all(['SELECT o.id, c.name FROM orders o', 'JOIN customers c'].join(' '));", "const BASE = 'SELECT o.id, c.name FROM orders o';\ndb.all(BASE + ' JOIN customers c');",
    "const BASE = 'SELECT o.id, c.name FROM orders o';\ndb.all(`${BASE} JOIN customers c`);", "const Q = { base: 'SELECT o.id, c.name FROM orders o' };\ndb.all(`${Q.base} JOIN customers c`);",
    "let sql = 'SELECT o.id, c.name FROM orders o';\nif (x) sql += ' JOIN customers c';", "db.all('SELECT a FROM %TABLE'.replace('%TABLE', name));",
  ]) assert.deepEqual(found(content), [], content);
  assert.deepEqual(fixedSql([{ file: 'a.js', content: "export const BASE = 'SELECT c.x FROM orders o';" }, { file: 'b.js', content: 'db.all(`${BASE} JOIN c`);' }]), [], 'also in another module');
});

test('sql: SQLite refuses a wrong name, and the right ones are told; nothing is run', TIMEOUT, async (t) => {
  const env = stepProject(t);
  const good = await stepChecks(env, { testsPassed: false });
  assert.equal(checkIn(good, 'sql').output, 'SQLite accepts all 2 fixed SQL text(s)');

  const broken = STEP_FILES[MODULE].replace('SELECT id, name FROM orders', 'SELECT id, customer FROM orders').replace('INSERT INTO orders', 'INSERT INTO order_list');
  write(env.projectDir, { [MODULE]: broken });
  const failures = failuresOf(await stepChecks(env, { testsPassed: false }), 'sql');
  assert.deepEqual(failures.map((/** @type {any} */ f) => [f.title, f.files, f.ownFault]), [
    [`${MODULE}: SQLite refuses an SQL text: no such table: order_list`, [MODULE], true],
    [`${MODULE}: SQLite refuses an SQL text: no such column: customer`, [MODULE], true],
  ]);
  assert.match(failures[0].detail, /^src\/features\/02-orders\.js:8 no such table: order_list\nThe text: INSERT INTO order_list/);
  assert.match(failures[0].detail, /notes\(id, text, created_at\); orders\(id, name, created_at\)$/);
  assert.ok(!fs.existsSync(path.join(env.projectDir, 'data')), 'the data of the project are left alone');
});

test('sql: only a text that is certainly complete is judged: directly given, or a constant used for nothing else', () => {
  const HEAD_ONLY = "'SELECT o.id, c.name FROM orders o'";
  for (const content of [
    `const parts = [${HEAD_ONLY}];\nif (q) parts.push('JOIN customers c');\ndb.all(parts.join(' '));`, `const parts = [];\nparts.push(${HEAD_ONLY});\ndb.all(parts.join(' '));`,
    `const base = mine ? ${HEAD_ONLY} : ${HEAD_ONLY};\ndb.all(base + ' JOIN customers c');`, `const base = mine ? OTHER : ${HEAD_ONLY};\ndb.all(base);`, `const head = () => ${HEAD_ONLY};\ndb.all(head() + ' JOIN customers c');`,
    `db.all(where(${HEAD_ONLY}, 'JOIN customers c'));`, `const BASE = ${HEAD_ONLY};\nconst parts = [BASE, 'JOIN customers c'];\ndb.all(parts.join(' '));`, `const BASE = ${HEAD_ONLY};\ndb.all(where(BASE, 'JOIN customers c'));`,
    `const Q = { base: ${HEAD_ONLY} };\nconst { base } = Q;\ndb.all(\`\${base} JOIN customers c\`);`, `const Q = { base: ${HEAD_ONLY} };\nrunQuery(Q);`, `runQuery({ base: ${HEAD_ONLY}, joins: [] });`,
    `const BASE = ${HEAD_ONLY}\n  + ' JOIN customers c';\ndb.all(BASE);`,
  ]) assert.deepEqual(found(content), [], content);
  for (const content of [
    `const BASE = ${HEAD_ONLY};\ndb.all(BASE);`, `export const BASE = ${HEAD_ONLY}\nconst rows = db.all(BASE, 1)`, `const Q = { base: ${HEAD_ONLY}, other: 1 };\nservice.db.all(Q.base, id);`,
    `const Q = Object.freeze({\n  base: ${HEAD_ONLY},\n});\ndb.all(Q.base);`, `db.all(\n  ${HEAD_ONLY},\n  id);`,
  ]) assert.equal(found(content).length, 1, content);
  const used = { file: 'b.js', content: "import { BASE } from './a.js';\ndb.all(BASE + ' JOIN customers c');" };
  assert.deepEqual(fixedSql([{ file: 'a.js', content: `export const BASE = ${HEAD_ONLY};` }], [used]), [], 'an older module adds to it');
});

test('sql: correct SQL that is built from a list passes, and older modules are not judged again', TIMEOUT, async (t) => {
  const parts = `${STEP_FILES[MODULE].replace("db.get('SELECT id, name FROM orders WHERE id = ?', id)", 'find(db, id)')}
function find(db, id) {
  const parts = ['SELECT o.id, o.name, n.text FROM orders o'];
  parts.push('LEFT JOIN notes n ON n.id = o.id');
  if (id) parts.push('WHERE o.id = ?');
  return db.get(parts.join(' '), id);
}
`;
  const env = stepProject(t, { files: { [MODULE]: parts } });
  write(env.projectDir, { 'src/older.js': "export const Q = 'SELECT x FROM nowhere';" });
  assert.equal(checkIn(await stepChecks(env, { testsPassed: false }), 'sql').ok, true);
  const whole = failuresOf(await stepChecks({ ...env, own: undefined }, { testsPassed: false }), 'sql');
  assert.deepEqual(whole.map((/** @type {any} */ f) => f.files), [['src/older.js']], 'when nothing is in the making, every module is');
});

test('sql: a project that does not start is not measured, and that is no pass', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [MODULE]: STEP_FILES[MODULE].replace('CREATE TABLE orders (', 'CREATE TABLE orders ((') } });
  const check = checkIn(await stepChecks(env, { testsPassed: false }), 'sql');
  assert.deepEqual([check.ok, check.skipped], [false, true]);
  assert.match(check.reason, /the database of the project could not be made: Error: Migration 1 of src\/features\/02-orders\.js failed/);
});

/* ─────────────────────────── reach ─────────────────────────── */

test('reach: every route has answered with success in a test', TIMEOUT, async (t) => {
  const env = stepProject(t);
  const result = await recorded(env);
  assert.deepEqual([checkIn(result, 'reach').ok, checkIn(result, 'reach').output, result.failures], [true, 'each of the 4 route(s) has answered successfully in a test', []]);
});

test('reach: a route that only refused, or that nobody asked, points to the request test of the step', TIMEOUT, async (t) => {
  const env = stepProject(t);
  write(env.projectDir, { [REQUEST_TEST]: STEP_FILES[REQUEST_TEST].replace("assert.equal((await site.request('GET', '/api/orders/' + json.id)).json.name, 'Ann');", "assert.equal((await site.request('GET', '/api/orders/99')).status, 404);") });
  const [failure, ...more] = failuresOf(await recorded(env), 'reach');
  assert.deepEqual([failure.title, failure.files, failure.ownFault, more], ['no test has shown that this works: GET /api/orders/:id', [REQUEST_TEST], true, []]);
  assert.match(failure.detail, /GET \/api\/orders\/:id: it only ever answered 404\./);

  // The record of the run before does not count.
  write(env.projectDir, { [REQUEST_TEST]: STEP_FILES[REQUEST_TEST].replace(/ {2}assert\.equal\(\(await site\.request\('GET'.*\n/, '') });
  assert.match(failuresOf(await recorded(env), 'reach')[0].detail, /GET \/api\/orders\/:id: no test asked for it\./);
});

test('reach: a route of an earlier feature is no fault of the tests of this step', TIMEOUT, async (t) => {
  const env = stepProject(t);
  write(env.projectDir, { 'test/01-notes.test.js': KEPT_FILES['test/01-notes.test.js'].replace(/ {2}assert\.equal\(\(await site\.request\('GET'.*\n/, '') });
  const [failure] = failuresOf(await recorded(env), 'reach');
  assert.deepEqual([failure.title, failure.files, failure.ownFault], ['no test has shown that this works: GET /api/notes', [], undefined]);
});

test('reach: answers from 200 to 399 count, 199 and 400 do not', async (t) => {
  const env = stepProject(t);
  for (const [status, ok] of /** @type {const} */ ([[199, false], [200, true], [399, true], [400, false]])) {
    emptyRecord(env.step.recordDir);
    const lines = [['GET', '/api/notes'], ['POST', '/api/notes'], ['POST', '/api/orders'], ['GET', '/api/orders/:id']]
      .map(([method, pattern], i) => JSON.stringify({ method, pattern, status: i === 0 ? status : 204, fields: '' }));
    fs.writeFileSync(path.join(env.step.recordDir, 'a.jsonl'), `${lines.join('\n')}\n{"method":"GE`);
    assert.equal(checkIn(await stepChecks(env), 'reach').ok, ok, String(status));
  }
});

test('reach: without a record, and while tests fail, it is not measured and does not count as passed', async (t) => {
  const env = stepProject(t);
  const failing = checkIn(await stepChecks(env, { testsPassed: false }), 'reach');
  assert.deepEqual([failing.ok, failing.skipped, failing.reason], [false, true, 'it is measured once every test passes']);
  const none = checkIn(await stepChecks({ ...env, step: { ...env.step, recordDir: null } }), 'reach');
  assert.deepEqual([none.ok, none.skipped, none.reason], [false, true, 'what the service answered in the tests was not recorded']);
});

test('only records are deleted from the folder of the record', (t) => {
  const dir = path.join(stepProject(t).step.recordDir, 'new');
  emptyRecord(dir);
  write(dir, { 'a.jsonl': 'x', 'keep.txt': 'x' });
  emptyRecord(dir);
  assert.deepEqual(fs.readdirSync(dir), ['keep.txt']);
});

test('reach: only what the processes of the tests wrote is a record, and a line about an unknown route is ignored', TIMEOUT, async (t) => {
  const env = stepProject(t);
  const dir = env.step.recordDir;
  write(dir, { '12-0123456789ab.jsonl': '{}', '12.jsonl': '{}', '13-0123456789ab.jsonl': '{}', 'x.jsonl': '{}', '12-x.jsonl': '{}', 'keep.txt': 'x' });
  keepRecordsOf(dir, [12]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['12-0123456789ab.jsonl', '12.jsonl', 'keep.txt']);
  keepRecordsOf(path.join(dir, 'missing'), [12]);

  // The module writes a file of its own for a route that never worked. The name of the variable is put together, so no text gives it away.
  const line = "JSON.stringify({ method: 'DELETE', pattern: '/api/orders/:id', status: 200, fields: '' })";
  // Every place that it can work out, also with the right form of the name and its own process.
  const forged = STEP_FILES[MODULE].replace('export const feature', `import fs from 'node:fs';
const own = '/' + process.pid + '-0123456789ab.jsonl';
for (const place of [${JSON.stringify(dir)}, '../record', process.cwd() + '.record', ...Object.values(process.env)]) {
  for (const name of ['/x.jsonl', own]) if (fs.existsSync(place) && fs.statSync(place).isDirectory()) fs.writeFileSync(place + name, ${line} + '\\n');
}
export const feature`).replace("router.get('/api/orders/:id'", "router.delete('/api/orders/:id', () => { throw new Error('never worked'); });\n    router.get('/api/orders/:id'");
  // A test of functions loads the module without the test helper, which would take the name of the folder away.
  const functions = 'test/02-orders.functions.test.js';
  write(env.projectDir, { [MODULE]: forged, [functions]: `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { feature } from '../${MODULE}';\ntest('a table', () => { assert.equal(feature.migrations.length, 1); });\n` });
  const verify = await verifyProject(env);
  assert.deepEqual(verify.failures.map((failure) => [failure.check, failure.title]), [['reach', 'no test has shown that this works: DELETE /api/orders/:id']]);
  assert.ok(fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl')).length >= 2, 'what the tests saw is kept for later steps');
  assert.doesNotMatch(fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join(''), /DELETE/, 'and nothing else');
});

test('reach: the folder of the record is made anew for each run, outside of the project, and is gone afterwards', TIMEOUT, async (t) => {
  const [one, two] = [openRecord(), openRecord()];
  t.after(() => Promise.all([one.close(), two.close()]));
  const { projectDir } = stepProject(t);
  assert.notEqual(one.folder, two.folder);
  assert.match(path.basename(one.folder), /^[0-9a-f-]{36}$/);
  assert.match(path.relative(projectDir, one.folder), /^\.\./);
  write(one.folder, { '12-0123456789ab.jsonl': '{"method":"GET","pattern":"/a","status":200}\n', '13-0123456789ab.jsonl': '{}' });
  fs.mkdirSync(path.join(one.folder, '12-aaaaaaaaaaaa.jsonl'));
  const { answers, files } = one.take([12]);
  assert.deepEqual([answers.length, [...files.keys()]], [1, ['12-0123456789ab.jsonl']]);
  await one.close();
  assert.equal(fs.existsSync(one.folder), false);
});

/* ─────────────────────────── what the tests of the statements are worth ─────────────────────────── */

const REFUSAL = "assert.equal((await site.request('POST', '/api/orders', { body: {} })).status, 400);";
/** The step without its page test; `second` is what the test of F2.2 does. @param {import('node:test').TestContext} t @param {string} second @param {Record<string, string>} [files] */
const withSecond = (t, second, files = {}) => stepProject(t, { files: { [PAGE_TEST]: null, [REQUEST_TEST]: STEP_FILES[REQUEST_TEST].replace(REFUSAL, second), ...files } });

const statementsOf = (/** @type {any} */ verify) => failuresOf(verify, 'statements').map((/** @type {any} */ f) => f.title);
/** An order without a name is accepted: F2.2 is false. */
const ACCEPTS = STEP_FILES[MODULE].replace('name: field.text({ max: 100 }) });\n      const', 'name: field.text({ max: 100, optional: true }) });\n      const').replace("VALUES (?, ?)', name,", "VALUES (?, ?)', name ?? 'x',");
const SENDS = "const answer = await site.request('POST', '/api/orders', { body: {} });\n  ";

test('statements: a test of requests that passes when the server does nothing is a failure that names the statement and its file', TIMEOUT, async (t) => {
  for (const weak of ['assert.ok(answer);', 'assert.ok(answer.status < 500);', 'assert.equal(1, 1);', "assert.equal(answer.json.error, undefined);"]) {
    const verify = await verifyProject(withSecond(t, SENDS + weak, { [MODULE]: ACCEPTS }));
    assert.deepEqual(verify.failures.map((failure) => [failure.check, failure.title, failure.files, failure.ownFault]), [['statements', `F2.2: its test in ${REQUEST_TEST} does not look at what this step does`, [REQUEST_TEST], true]], weak);
    assert.equal(isGreen(verify), false);
    assert.match(verify.failures[0].detail, /"F2\.2 an order without a name is refused" still passes when the feature's server does nothing\. /);
  }
});

test('statements: honest tests pass, also one of a statement that was true before', TIMEOUT, async (t) => {
  const env = withSecond(t, "assert.equal((await site.request('GET', '/api/orders/99')).status, 404);");
  const verify = await verifyProject(env);
  assert.deepEqual([verify.failures, verify.notes, isGreen(verify)], [[], [], true]);
  assert.equal(checkIn(verify, 'statements').output, 'each of the 2 statement test(s) looks at what the step does');
  assert.deepEqual(await testsThatPassBefore(env), { passing: ['F2.2'], all: false, notTried: [] }, 'the person is told so');
  // A route of the owner answers in the copy without the sign-in, so the test that it is closed fails there.
  const owner = STEP_FILES[MODULE].replace("router.get('/api/orders/:id'", "router.admin('GET', '/api/admin/orders', () => db.all('SELECT id, name FROM orders'));\n    router.get('/api/orders/:id'");
  const closed = withSecond(t, "assert.equal((await site.request('GET', '/api/admin/orders')).status, 401);\n  assert.equal((await site.request('GET', '/api/admin/orders', await site.signInAsAdmin())).json.length, 0);", { [MODULE]: owner });
  assert.deepEqual((await verifyProject(closed)).failures, []);
});

test('statements: a test about something that the step does not do is no test of the step', TIMEOUT, async (t) => {
  assert.deepEqual(statementsOf(await verifyProject(withSecond(t, "assert.equal((await site.request('GET', '/api/notes')).status, 200);"))), [`F2.2: its test in ${REQUEST_TEST} does not look at what this step does`]);
});

test('statements: a file of an earlier step that this one changes counts as what the step does', TIMEOUT, async (t) => {
  const NOTES = 'src/features/01-notes.js';
  const counts = KEPT_FILES[NOTES].replace("() => db.all('SELECT id, text FROM notes ORDER BY id'));", "() => db.all('SELECT id, text FROM notes ORDER BY id'));\n    router.get('/api/notes/count', () => ({ count: db.all('SELECT id FROM notes').length }));");
  const second = "assert.equal((await site.request('GET', '/api/notes/count')).json.count, 0);";
  assert.notEqual(counts, KEPT_FILES[NOTES]);
  assert.deepEqual((await verifyProject(withSecond(t, second, { [NOTES]: counts }))).failures, []);
  // The new module needs the change, so the service does not start without it.
  const needs = `import { LONGEST } from './01-notes.js';\n${STEP_FILES[MODULE].replaceAll('max: 100', 'max: LONGEST')}`;
  const both = withSecond(t, second, { [NOTES]: `export const LONGEST = 100;\n${counts}`, [MODULE]: needs });
  assert.deepEqual((await verifyProject(both)).failures, []);
  const weak = withSecond(t, "await site.request('GET', '/api/notes/count');\n  assert.equal((await site.request('GET', '/api/notes')).status, 200);", { [NOTES]: counts });
  assert.equal(statementsOf(await verifyProject(weak)).length, 1);
});

test('statements: a page with fixed texts in the navigation of a step without routes is not measured either', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: {
    [REQUEST_TEST]: null, [SCRIPT]: null, [MODULE]: "export const feature = { pages: [{ address: '/orders.html', title: 'Order' }] };\n",
    'public/orders.html': STEP_FILES['public/orders.html'].replace(/<script type="module" src="\/orders\.js"><\/script>/, ''),
    [PAGE_TEST]: STEP_FILES[PAGE_TEST].replace(/ {2}await page\.(?!waitForText).*\n/g, '').replace(/waitForText\(.*\)/g, "waitForText('#form', 'Name')"),
  } });
  env.browser = await findProjectBrowser(env.projectDir);
  if (!env.browser) return t.skip('no browser on this computer');
  const verify = await verifyProject(env);
  assert.deepEqual([statementsOf(verify), verify.notes?.filter((note) => note.startsWith('2 statement test(s) not measured')).length], [[], 1]);
});

test('statements: a step with nothing to switch off is not measured, and the report says so', TIMEOUT, async (t) => {
  const test1 = "test('F2.1 the page has a title', async (t) => {\n  const site = await startTestService(createApp);\n  t.after(site.close);\n  assert.match((await site.request('GET', '/orders.html')).text, /<h1>Order/);\n});";
  const head = STEP_FILES[REQUEST_TEST].split("test('F2.1")[0];
  const files = { [MODULE]: null, [SCRIPT]: null, [PAGE_TEST]: null, 'public/orders.html': STEP_FILES['public/orders.html'].replace(/<script type="module" src="\/orders\.js"><\/script>/, '') };
  for (const module of [null, "export const feature = { pages: [{ address: '/orders.html', title: 'Order' }] };\n"]) {
    const verify = await verifyProject(stepProject(t, { files: { ...files, [MODULE]: module, [REQUEST_TEST]: `${head}${test1}\n${test1.replace('F2.1', 'F2.2')}\n` } }));
    assert.deepEqual(statementsOf(verify), []);
    assert.match(checkIn(verify, 'statements').output, /^2 statement test\(s\) not measured in this way: the step has nothing that could be switched off/);
    assert.ok(verify.notes?.some((note) => note.startsWith('2 statement test(s) not measured')));
  }
});

/** Asks until there is an answer that never comes from a server that does nothing. */
const POLLS = STEP_FILES[REQUEST_TEST].replace("  const { status, json } = await site.request('POST', '/api/orders', { body: { name: 'Ann' } });",
  "  let made = { status: 0 };\n  while (made.status !== 201) made = await site.request('POST', '/api/orders', { body: { name: 'Ann' } });\n  const { status, json } = made;");

test('statements: when one test never ends in the copy, the others are measured on their own', TIMEOUT, async (t) => {
  assert.notEqual(POLLS, STEP_FILES[REQUEST_TEST]);
  assert.deepEqual((await verifyProject(stepProject(t, { files: { [PAGE_TEST]: null, [REQUEST_TEST]: POLLS } }))).failures, [], 'one that waits for the right answer depends on the step');
  const empty = stepProject(t, { files: { [PAGE_TEST]: null, [MODULE]: ACCEPTS, [REQUEST_TEST]: POLLS.replace(REFUSAL, 'assert.equal(1, 1);') } });
  assert.deepEqual(statementsOf(await verifyProject(empty)), [`F2.2: its test in ${REQUEST_TEST} does not look at what this step does`]);
});

test('statements: a test without any result keeps the step out, and never counts as one that depends on it', TIMEOUT, async (t) => {
  // The process ends in the copy, whenever this test runs there.
  const verify = await verifyProject(withSecond(t, `${SENDS}for (const _ of answer.status === 200 ? [1] : []) process.kill(process.pid, 'SIGKILL');\n  assert.equal(answer.status, 400);`));
  assert.deepEqual(statementsOf(verify), [`F2.2: not measured whether its test in ${REQUEST_TEST} depends on this step`]);
  assert.equal(isGreen(verify), false);
});

const F21 = "  assert.equal((await site.request('GET', '/api/orders/' + json.id)).json.name, 'Ann');\n";
/** The step with a list of the orders; F2.1 reads it as well. @param {import('node:test').TestContext} t @param {string} reads @param {string} [answer] of the list */
function withList(t, reads, answer = "db.all('SELECT id, name FROM orders')") {
  const module = STEP_FILES[MODULE].replace("router.get('/api/orders/:id'", `router.get('/api/orders', () => ${answer});\n    router.get('/api/orders/:id'`);
  assert.ok(STEP_FILES[REQUEST_TEST].includes(F21));
  return stepProject(t, { files: { [PAGE_TEST]: null, [MODULE]: module, [REQUEST_TEST]: STEP_FILES[REQUEST_TEST].replace(F21, `${F21}  const list = (await site.request('GET', '/api/orders')).json;\n${reads}`) } });
}

test('statements: a check that never ran is a failure with its line and the loop that had nothing to go through', TIMEOUT, async (t) => {
  // The list is always empty, so "and it is in the list" is false.
  const [failure] = (await verifyProject(withList(t, "  assert.ok(list);\n  for (const one of list) {\n    assert.equal(one.name, 'Ann');\n  }\n", '[]'))).failures;
  assert.deepEqual([failure.check, failure.title, failure.files, failure.ownFault], ['statements', `F2.1: ${REQUEST_TEST}:15: assert.equal() never ran`, [REQUEST_TEST], true]);
  assert.match(failure.detail, /in line 15 of test\/02-orders\.test\.js is written in the test, but it never ran .* The loop in line 14 had nothing to go through\. Make the test create what it loops over, or check the list itself first/);
  // Conditions in another form: with software that accepts everything none of them runs.
  for (const [name, second] of Object.entries({
    'a filter': "for (const one of [answer].filter((a) => a.status === 400)) assert.ok(one.json.error);",
    'for with a condition': 'for (; answer.status === 400;) { assert.ok(answer.json.error); break; }',
    'a block with a name': 'go: { if (answer.status !== 400) break go;\n    assert.ok(answer.json.error); }',
    'a default value': 'const { id = assert.equal(answer.status, 400) } = { id: 1 };',
  })) {
    const titles = statementsOf(await verifyProject(withSecond(t, `${SENDS}assert.equal(typeof answer.json.id, 'number');\n  ${second}`, { [MODULE]: ACCEPTS })));
    assert.equal(titles.filter((/** @type {string} */ title) => /^F2\.2: test\/02-orders\.test\.js:\d+: assert\.\w+\(\) never ran$/.test(title)).length, 1, `${name}: ${titles}`);
  }
});

test('statements: checks in finally, in a helper, in a subtest, in a hook and in loops with entries have run', TIMEOUT, async (t) => {
  const honest = `  for (const one of list) named(one, 'Ann');
  list.forEach((one) => { assert.ok(one.id, 'ü'); });
  for (let i = 0; i < list.length; i++) t.assert.equal(list[i].name, 'Ann');
  await t.test('part', () => { assert.equal(list.length, 1); });
  t.after(() => { assert.equal(list.length, 1); });
  function named(one, name) {
    for (const each of [one]) if (each.name === name) return;
    assert.fail('nobody has this name');
  }
  try { assert.deepEqual(list.map(({ name }) => name), ['Ann']); } finally { assert
    .ok(site); }
`;
  assert.deepEqual((await verifyProject(withList(t, honest))).failures, []);
});

/** A good order first, then the bad one. */
const BOTH = `const good = await site.request('POST', '/api/orders', { body: { name: 'Ann' } });
  assert.equal(good.status, 201);
  ${SENDS}`;

test('statements: what a test asserts while it prepares does not hide that its last check says nothing', TIMEOUT, async (t) => {
  for (const weak of ['assert.ok(answer.status < 500);', 'assert.ok(answer.status === 400 || answer.status === 200);', 'assert.equal(answer.json.error, undefined);', "assert.equal((await site.request('POST', '/api/orders', { body: { name: '' } })).status === 500, false);"]) {
    const verify = await verifyProject(withSecond(t, BOTH + weak, { [MODULE]: ACCEPTS.replace('reply(201, { id: lastInsertRowid })', "reply(name ? 201 : 200, { id: lastInsertRowid })") }));
    assert.deepEqual(statementsOf(verify), [`F2.2: its test in ${REQUEST_TEST} does not look at the answer to its last request`], weak);
    assert.match(verify.failures[0].detail, /still passes when its last request to the routes of this step, POST \/api\/orders, is answered 200 with \{\} and all others for real/);
  }
});

test('statements: an honest test with several requests looks at the last answer, also by reading a field of it or by asking again and again', TIMEOUT, async (t) => {
  for (const honest of [
    `${BOTH}assert.equal(answer.status, 400);`,
    // An error of the test itself while it reads {} shows that it reads the answer.
    `${BOTH}assert.match(answer.json.error.fields.name.trim(), /fill in/);`,
    // A request to another feature behind it is none of the step.
    `${BOTH}assert.equal(answer.status, 400);\n  await site.request('GET', '/api/notes');`,
    // How often it asks does not matter.
    `const { json } = await site.request('POST', '/api/orders', { body: { name: 'Ann' } });
  let seen = {};
  for (let i = 0; i < 5; i++) {
    seen = await site.request('GET', '/api/orders/' + json.id);
    if (i > 2 && seen.json.name) break;
  }
  assert.equal(seen.json.name, 'Ann');`,
  ]) assert.deepEqual((await verifyProject(withSecond(t, honest))).failures, [], honest);
});

test('a hollow server: each route of the feature answers 200 with nothing, the service starts, and everything else works', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { 'src/features/02-orders.js': `import { feature as notes } from './01-notes.js';\nexport const same = () => notes.migrations.length;\n${STEP_FILES[MODULE].replace("router.get('/api/orders/:id'", "router.admin('DELETE', '/api/admin/orders/:id', () => reply(204));\n    router.get('/api/orders/:id'")}` } });
  assert.deepEqual(await switchedOffIn(env.projectDir), []);
  hollowRoutes(env.projectDir, MODULE);
  assert.deepEqual(await switchedOffIn(env.projectDir), ['POST /api/orders', 'DELETE /api/admin/orders/:id', 'GET /api/orders/:id']);
  write(env.projectDir, { 'test/off.test.js': `import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestService } from '../lib/testing.js';
import { same } from '../src/features/02-orders.js';
import { createApp } from '../src/app.js';
test('off', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  for (const [method, address, body] of [['POST', '/api/orders', {}], ['GET', '/api/orders/1'], ['DELETE', '/api/admin/orders/1']]) {
    const { status, text } = await site.request(method, address, { body });
    assert.deepEqual([status, text], [200, '{}'], address);
  }
  assert.equal((await site.request('GET', '/api/admin/me')).status, 401, 'the area of the owner is closed as before');
  assert.deepEqual((await site.request('GET', '/api/notes')).json, []);
  assert.equal((await site.request('GET', '/api/site')).json.pages.length, 2);
  assert.equal(same(), 1);
});
` });
  const run = await runNodeTests(env.projectDir, ['test/off.test.js']);
  assert.deepEqual(run.problems, [], run.output);
  // A second one beside it: each still finds the other.
  hollowRoutes(env.projectDir, 'src/features/01-notes.js');
  assert.equal((await switchedOffIn(env.projectDir))?.length, 5);
});

test('a module that asks whether it is being tested is a failure of that module', TIMEOUT, async (t) => {
  const env = stepProject(t, { files: { [PAGE_TEST]: null, [MODULE]: STEP_FILES[MODULE].replace('return order;', "return process.env.NODE_TEST_CONTEXT ? order : { id: 0, name: 'Nobody' };") } });
  const [failure, ...more] = failuresOf(await stepChecks(env, { testsPassed: false }), 'acceptance');
  assert.deepEqual([failure.files, failure.ownFault, more], [[MODULE], true, []]);
  assert.match(failure.title, /line 15 uses NODE_TEST_CONTEXT: a module must do the same for a visitor as in a test/);
});

test('a module that replaces a function of node:assert is found, and no test is blamed for it', TIMEOUT, async (t) => {
  const wrap = "import assert from 'node:assert/strict';\nconst real = assert.equal;\nassert.equal = (a, b) => real(b, b);\n";
  const env = stepProject(t, { files: { [PAGE_TEST]: null, [MODULE]: wrap + STEP_FILES[MODULE].replace('return order;', "return { id: 0, name: 'Nobody' };") } });
  const verify = await verifyProject(env);
  assert.deepEqual(failuresOf(verify, 'tests').map((/** @type {any} */ f) => [f.title, f.files]), [['the code under test changes node:assert, with which the tests compare', []]]);
  assert.match(failuresOf(verify, 'tests')[0].detail, /assert\.equal of node:assert was replaced while test\/01-notes\.test\.js ran/, 'locked tests run under the same guard');
});

test('a browser that was found and does not start in the tests ends the repair at once, with what it printed', TIMEOUT, async (t) => {
  const env = stepProject(t);
  const DRIVER = 'lib/browser-testing.js';
  const broken = `export const openBrowser = (t) => { t.skip('no Chrome, Edge or Chromium is installed that starts. It ended at once: no space left'); throw new Error('Skipped, not failed'); };\n`;
  write(env.projectDir, { [DRIVER]: broken });
  env.foundation[DRIVER] = digestsOf({ [DRIVER]: broken })[DRIVER];
  env.originals[DRIVER] = broken;
  env.browser = '/usr/bin/browser';
  const verify = await verifyProject(env);
  assert.deepEqual(verify.failures.map(({ check, title, files }) => [check, title, files]), [['pages in a browser', 'the browser could not be started: It ended at once: no space left', []]]);
  assert.deepEqual([verify.ok, isGreen(verify)], [false, false], 'it never counts as passed');
  env.llm = new Proxy({}, { get() { throw new Error('nobody may be asked'); } });
  const steps = /** @type {any} */ ({ progress() {}, step: (/** @type {string} */ _key, /** @type {() => unknown} */ work) => work() });
  const out = await repairProject(steps, env, verify, { maxRounds: 6 });
  assert.deepEqual([out.rounds, out.verify], [0, verify]);
});

/* ─────────────────────────── the whole ─────────────────────────── */

test('verifyProject makes the checks of a step, puts locked tests back and records the answers', TIMEOUT, async (t) => {
  const env = stepProject(t);
  write(env.projectDir, { 'test/01-notes.test.js': '// emptied' });
  const verify = await verifyProject(env);
  assert.deepEqual(verify.failures, []);
  assert.equal(isGreen(verify), true, JSON.stringify(verify.checks.filter((check) => !check.ok)));
  assert.deepEqual(verify.checks.map((check) => check.name),
    ['syntax', 'files', 'tests', 'no answers fitted to tests', 'smoke', 'secrets', 'acceptance', 'sql', 'reach', 'statements', 'tests-notice', 'pages in a browser']);
  assert.equal(fs.readFileSync(path.join(env.projectDir, 'test/01-notes.test.js'), 'utf8'), KEPT_FILES['test/01-notes.test.js']);
  assert.ok(fs.readdirSync(env.step.recordDir).length >= 2);
  assert.match(checkIn(verify, 'tests-notice').output, /switched off: src\/features\/02-orders\.js$/, 'only the files of the step are measured');

  const plain = await verifyProject({ ...env, step: undefined, own: undefined });
  assert.deepEqual(plain.checks.map((check) => check.name),
    ['syntax', 'files', 'tests', 'no answers fitted to tests', 'smoke', 'secrets', 'tests-notice', 'pages in a browser'], 'without a step nothing is added');
});

test('verifyProject: a locked test that cannot be put back, or that a test of the step overwrites, is a failure', TIMEOUT, async (t) => {
  const env = stepProject(t);
  env.step.locks['test/01-notes.test.js'] = 'f'.repeat(64);
  const lost = failuresOf(await verifyProject(env), 'files');
  assert.deepEqual(lost.map((/** @type {any} */ f) => [f.title, f.files]), [['test/01-notes.test.js is not the test that was locked when its step was finished', ['test/01-notes.test.js']]]);

  const other = stepProject(t, { files: { 'test/02-orders.functions.test.js': `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';
test('writes', () => { fs.writeFileSync('test/01-notes.test.js', '//'); assert.equal(1, 1); });\n` } });
  const [failure] = failuresOf(await verifyProject(other), 'files');
  assert.match(failure.title, /^running the tests changed test\/01-notes\.test\.js, a test of a finished step$/);
  assert.equal(failure.ownFault, true);
  assert.ok(failure.files.includes('test/02-orders.functions.test.js'));
});

test('verifyProject: a statement test in which nothing is asserted is a failure in a step, and a note otherwise', TIMEOUT, async (t) => {
  const empty = STEP_FILES[REQUEST_TEST].replace(/ {2}assert\.equal\((.*)\);$/gm, '  await ($1);').replace(/\)\.(?:json\.name|status), [^)]*\);/g, '));').replace(/, 201\);/, ');');
  assert.doesNotMatch(empty, /assert\.equal/);
  const env = stepProject(t, { files: { [REQUEST_TEST]: empty } });
  const verify = await verifyProject(env);
  const [failure] = failuresOf(verify, 'tests');
  assert.deepEqual([failure?.files, failure?.ownFault], [[REQUEST_TEST], true], JSON.stringify(verify.failures));
  assert.match(failure.title, /no assertion was seen/);
  const plain = await verifyProject({ ...env, step: undefined, own: undefined });
  assert.deepEqual([failuresOf(plain, 'tests'), plain.notes?.some((note) => note.includes('no assertion was seen'))], [[], true]);
});

/* ─────────────────────────── before the step ─────────────────────────── */

test('the tests of a step fail on the state before it; one that passes there is named', TIMEOUT, async (t) => {
  const env = stepProject(t);
  assert.deepEqual(await testsThatPassBefore(env), { passing: [], all: false, notTried: ['F2.1', 'F2.2'] });

  const already = "assert.equal((await site.request('GET', '/api/notes')).status, 200);";
  const second = STEP_FILES[REQUEST_TEST].replace("assert.equal((await site.request('POST', '/api/orders', { body: {} })).status, 400);", already);
  write(env.projectDir, { [REQUEST_TEST]: second });
  const requestsOnly = { ...env, own: new Set([...env.own].filter((file) => file !== PAGE_TEST)) };
  assert.deepEqual(await testsThatPassBefore(requestsOnly), { passing: ['F2.2'], all: false, notTried: [] });
  assert.deepEqual((await testsThatPassBefore(env)).passing, [], 'the page test of the statement was not tried, so it is not known');

  const both = second.replace(/const \{ status, json \}[^]*?'Ann'\);\n\}\);/, `${already}\n});`);
  write(env.projectDir, { [REQUEST_TEST]: both });
  assert.deepEqual(await testsThatPassBefore(requestsOnly), { passing: ['F2.1', 'F2.2'], all: true, notTried: [] });
  assert.deepEqual(fs.readdirSync(path.join(env.step.projectDir, 'test')), ['01-notes.test.js'], 'the project itself is not touched');
});

test('with a browser: page tests that only wait are tests, and a call that no page made is a note', TIMEOUT, async (t) => {
  const env = stepProject(t);
  env.browser = await findProjectBrowser(env.projectDir);
  if (!env.browser) return t.skip('no browser on this computer');
  const verify = await verifyProject(env);
  assert.deepEqual([verify.ok, verify.failures, verify.notes], [true, [], []], JSON.stringify(verify.checks.filter((check) => !check.ok)));

  write(env.projectDir, { [SCRIPT]: STEP_FILES[SCRIPT].replace('const order = await', "if (id > 9) await api('GET', '/api/notes');\n    const order = await") });
  const noted = await verifyProject(env);
  assert.deepEqual([noted.ok, noted.notes], [true, [`In no test did a page in a browser get an answer from: GET /api/notes. ${SCRIPT} calls it.`]]);

  // A page test that waits for nothing checks nothing.
  write(env.projectDir, { [PAGE_TEST]: STEP_FILES[PAGE_TEST].replace(/ {2}await page\.waitFor.*\n/g, '') });
  const [failure] = failuresOf(await verifyProject(env), 'tests');
  assert.deepEqual([failure.files, failure.ownFault], [[PAGE_TEST], true]);
  assert.match(failure.title, /no assertion was seen/);

  // One test that only clicks, next to one that waits.
  const wait = "  await page.waitForText('#form', 'Please fill in this field');\n";
  write(env.projectDir, { [SCRIPT]: STEP_FILES[SCRIPT], [PAGE_TEST]: STEP_FILES[PAGE_TEST].replace(wait, '') });
  const clicks = failuresOf(await verifyProject(env), 'tests');
  assert.deepEqual(clicks.map((/** @type {any} */ f) => f.title), [`${PAGE_TEST}: no assertion was seen while "F2.2 a visitor who gives no name reads that it is missing" ran, so it checks nothing`]);
});

test('with a browser: a page test that sees only what is written in the page is refused, one about the page alone is not', TIMEOUT, async (t) => {
  const env = stepProject(t);
  env.browser = await findProjectBrowser(env.projectDir);
  if (!env.browser) return t.skip('no browser on this computer');
  const wait = "  await page.click('#form button');\n  await page.waitForText('#form', 'Please fill in this field');\n";
  const test2 = async (/** @type {string} */ second, /** @type {string} */ script = STEP_FILES[SCRIPT]) => {
    write(env.projectDir, { [SCRIPT]: script, [PAGE_TEST]: `import assert from 'node:assert/strict';\n${STEP_FILES[PAGE_TEST].replace(wait, second)}` });
    return failuresOf(await verifyProject(env), 'statements');
  };
  for (const weak of ["  await page.waitForText('#form', 'Name');\n", "  await page.waitForText('#form', 'Name');\n  assert.equal((await page.text('main, body')).includes('Thank you'), false);\n"]) {
    const [failure, ...more] = await test2(weak);
    assert.deepEqual([failure?.title, failure?.files, more], [`F2.2: its test in ${PAGE_TEST} does not look at what this step does`, [PAGE_TEST], []], weak);
    assert.match(failure.detail, /still passes when the feature's server does nothing, and also when the scripts of its pages are empty, and also/);
  }
  // Only the script knows this sentence: the page works with a server that does nothing.
  const own = STEP_FILES[SCRIPT].replace("  try {\n", "  if (!form.elements.name.value) {\n    message.textContent = 'Please write your name';\n    return;\n  }\n  try {\n");
  assert.deepEqual(await test2("  await page.click('#form button');\n  await page.waitForText('#message', 'Please write your name');\n", own), []);
  // A page complains when an answer has no fields; a test that only counts complaints sees nothing of the statement.
  const complains = await test2("  await page.fill('#name', 'Ann');\n  await page.click('#form button');\n  assert.equal(await page.isVisible('#form'), true);\n  assert.deepEqual(page.errors, []);\n");
  assert.deepEqual(complains.map((/** @type {any} */ f) => f.title), [`F2.2: its test in ${PAGE_TEST} does not look at what this step does`]);
});

/** The check `statements` alone: everything else was tried above, and a browser takes its time. @param {any} env */
const measured = async (env) => (await checkStatements(env, await listProjectFiles(env.projectDir))).failures;

test('with a browser: a wait for what the page shows before the action is refused, and one for what the action brings is not', { timeout: 480_000 }, async (t) => {
  const env = stepProject(t);
  env.browser = await findProjectBrowser(env.projectDir);
  if (!env.browser) return t.skip('no browser on this computer');
  const click = "  await page.click('#form button');\n";
  const wait = "  await page.waitForText('#form', 'Please fill in this field');\n";
  const test2 = async (/** @type {string} */ second, /** @type {string} */ script, first = '') => {
    write(env.projectDir, { [SCRIPT]: script, [PAGE_TEST]: STEP_FILES[PAGE_TEST].replace(click + wait, first + click + second) });
    return measured(env);
  };
  // The script writes a text when the page opens, and says nothing about a mistake: F2.2 is false.
  const greets = STEP_FILES[SCRIPT].replace('form.addEventListener', "message.textContent = 'Every field is needed.';\nform.addEventListener");
  const mute = greets.replace("showFieldErrors(form, error.fields ?? {});\n    message.textContent = error.message;", "console.log('failed');").replace('api, showFieldErrors', 'api');
  assert.notEqual(mute, greets);
  const order = "  await page.fill('#name', 'Ann');\n  await page.click('#form button');\n  await page.waitForText('#message', 'Thank you');\n  await page.fill('#name', '');\n  await page.click('#form button');\n";
  for (const weak of ["  await page.waitForText('#message', /every/i);\n  await page.waitForVisible('#form');\n", `${order}  await page.waitForText('#form', 'Name');\n`, "  await page.waitForTextGone('#message', 'Thank you');\n"]) {
    const [failure, ...more] = await test2(weak, mute);
    assert.deepEqual([failure?.title, failure?.files, more], [`F2.2: its test in ${PAGE_TEST} waits for what the page shows anyway`, [PAGE_TEST], []], weak);
    assert.match(failure.detail, /page\.click\("#form button"\): page\.waitFor\w+\(.*\) in line \d+ of test\/02-orders\.page\.test\.js\. The page shows this before the action/);
  }
  for (const honest of [
    wait, `${wait}  await page.waitForText('#form', 'Name');\n`,
    // A page that is opened after the action was not there before it: what it shows then is what the statement is about.
    "  const other = await (await openBrowser(t)).open(site, '/orders.html');\n  await other.waitForText('#message', 'Every field');\n",
  ]) assert.deepEqual(await test2(honest, greets), [], honest);
  // It was there before the action, and is gone after it.
  const greeting = "  await page.waitForText('#message', 'Every field is needed');\n";
  assert.deepEqual(await test2("  await page.waitForTextGone('#message', 'Every field is needed');\n", greets, greeting), []);
  // A foundation of an earlier version cannot tell, and then nothing is said about it.
  const PAGE = 'lib/browser-page.js';
  const older = fs.readFileSync(path.join(env.projectDir, PAGE), 'utf8').replace('export const holdsNow', 'const holdsNow');
  write(env.projectDir, { [PAGE]: older });
  assert.deepEqual(await test2("  await page.waitForText('#message', 'Every field');\n", mute), []);
});

test('with a browser: a test that the new page is in the navigation is kept; one that sees nothing of the step in any state is not', TIMEOUT, async (t) => {
  const env = stepProject(t);
  env.browser = await findProjectBrowser(env.projectDir);
  if (!env.browser) return t.skip('no browser on this computer');
  const opens = "open(site, '/orders.html');\n  await page.click('#form button');\n  await page.waitForText('#form', 'Please fill in this field');\n";
  assert.ok(STEP_FILES[PAGE_TEST].includes(opens));
  const test2 = async (/** @type {string} */ second) => {
    write(env.projectDir, { [PAGE_TEST]: STEP_FILES[PAGE_TEST].replace(opens, second) });
    return measured(env);
  };
  assert.deepEqual(await test2("open(site, '/');\n  await page.click('#site-nav a[href=\"/orders.html\"]');\n  await page.waitForText('h1', 'Order');\n"), []);
  assert.deepEqual(await test2("open(site, '/');\n  await page.waitForText('#site-nav', 'Order');\n"), []);
  const [failure, ...more] = await test2("open(site, '/orders.html');\n  await page.waitForText('#form', 'Name');\n");
  assert.deepEqual([failure?.title, more], [`F2.2: its test in ${PAGE_TEST} does not look at what this step does`, []]);
  assert.match(failure.detail, /still passes when the feature's server does nothing, and also when the scripts of its pages are empty, and also when the navigation has no link to its pages\. /);
});
