// @ts-check
/** The gate for a statement test: what a model may write there, and what goes back to it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gateFile } from '../../../../src/builder/generate.js';
import { MEMBERS, topTests, unknownNames } from '../../../../src/builder/steps/check-gate.js';
import { underTestProblems } from '../../../../src/builder/steps/check-under-test.js';
import { STATEMENT_IMPORTS, isStatementTest, statementIds, statementTestProblems } from '../../../../src/builder/steps/checks.js';
import { FEATURE, MODULE, PAGE_TEST, REQUEST_TEST, STEP_FILES, stepProject } from './checks-project.js';

const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { startTestService } from '../lib/testing.js';\nimport { createApp } from '../src/app.js';\n";
const BODY = "async (t) => { assert.equal(1, 1); });\n";
const BOTH = `test('F2.1 one', ${BODY}test('F2.2 two', ${BODY}`;
const problems = (/** @type {string} */ text, path = REQUEST_TEST) => statementTestProblems(text, { path, feature: FEATURE });

test('ids follow the order of the statements, and only the two test files of a step are statement tests', () => {
  assert.deepEqual(statementIds(FEATURE), ['F2.1', 'F2.2']);
  for (const path of ['test/03-orders.test.js', 'test/03-orders.page.test.js', 'test/12-a_b-c.test.js']) assert.equal(isStatementTest(path), true, path);
  for (const path of ['test/03-orders.functions.test.js', 'test/orders.test.js', 'test/foundation/01-a.test.js', 'test/3-a.test.js', 'src/03-a.test.js', 'test/src-features-03-orders.functions.test.js']) {
    assert.equal(isStatementTest(path), false, path);
  }
});

test('the tests of the fixture pass the gate, and so does everything that may be imported', () => {
  assert.deepEqual(problems(STEP_FILES[REQUEST_TEST]), []);
  assert.deepEqual(problems(STEP_FILES[PAGE_TEST], PAGE_TEST), []);
  const imports = STATEMENT_IMPORTS.filter((spec) => !spec.includes('browser')).map((spec, i) => `import * as a${i} from '${spec}';`).join('\n');
  assert.deepEqual(problems(`${imports}\n${HEAD}${BOTH}`), []);
});

test('a statement test imports nothing that a user could not do, and is told why', () => {
  const cases = {
    "import { feature } from '../src/features/02-orders.js';": /imports "\.\.\/src\/features\/02-orders\.js".*may only do what a user can do: send requests and use pages.*site\.request\(\)/,
    "import { openDatabase } from '../lib/database.js';": /imports "\.\.\/lib\/database\.js"/,
    "import fs from 'node:fs';": /imports "node:fs"/,
    "import 'node:sqlite';": /imports "node:sqlite"/,
    "export { feature } from '../src/features/02-orders.js';": /imports "\.\.\/src\/features/,
    "import assert2 from 'node:assert';": /imports "node:assert", .*Write 'node:assert\/strict'/,
    "import {\n  readFileSync,\n} from 'node:fs';": /imports "node:fs"/,
    "const { feature } = await import('../src/features/02-orders.js');": /line 5 loads a module with a call/,
    "const { DatabaseSync } = process.getBuiltinModule('node:sqlite');": /loads a module with a call/,
  };
  for (const [line, expected] of Object.entries(cases)) {
    const found = problems(`${HEAD}${line}\n${BOTH}`);
    assert.equal(found.length, 1, `${line}\n${found.join('\n')}`);
    assert.match(found[0], expected);
  }
});

test('a module is not loaded in a roundabout way either, and honest uses of the same words stay', () => {
  for (const line of [
    "import { 'feature' as f } from '../src/features/02-orders.js';", "import a, { 'feature' as f } from '../src/features/02-orders.js'", "export { 'feature' as f } from '../src/features/02-orders.js';",
    "const m = await eval(\"import('../src/features/02-orders.js')\");", "const fs = process.binding('fs');", "const fs = process['getBuiltin' + 'Module']('fs');", "const m = new Function('return 1')();",
  ]) assert.equal(problems(`${HEAD}${line}\n${BOTH}`).length, 1, line);
  const two = problems(`import 'node:fs'\nimport { x } from 'node:os'\n${HEAD}${BOTH}`);
  assert.deepEqual(two.map((one) => /imports "(\S+)"/.exec(one)?.[1]), ['node:fs', 'node:os'], 'each of two lines without a semicolon');
  const honest = "const id = process.pid; const url = process.env.URL; const from = 'x'; const evaluated = { from: 'y' }; const isFunction = typeof id === 'function'; // eval(1)";
  assert.deepEqual(problems(`${HEAD}${honest}\n${BOTH}`), []);
});

test('comments and texts are no imports and no tests', () => {
  const text = `${HEAD}// import fs from 'node:fs'; test('F2.3 x', () => {});
/* import x from '../src/features/02-orders.js'; */
const note = "import fs from 'node:fs'";
const more = \`
test('F2.9 in a text', () => {});
import y from 'node:fs';\`;
const found = /import z from 'node:fs'/.test(note + more);
${BOTH}`;
  assert.deepEqual(problems(text), []);
  const commented = problems(`${HEAD}test('F2.1 one', ${BODY}// test('F2.2 two', () => {});\n`);
  assert.equal(commented.length, 1);
  assert.match(commented[0], /no test has a name that begins with "F2\.2 "/);
});

test('each statement has exactly one top-level test with its id', () => {
  /** @type {Array<[string, RegExp]>} */
  const cases = [
    [`test('F2.1 one', ${BODY}`, /no test has a name that begins with "F2\.2 "/],
    [`${BOTH}test('F2.1 again', ${BODY}`, /2 tests begin with "F2\.1": "F2\.1 one", "F2\.1 again"/],
    [`${BOTH}test('something else', ${BODY}`, /"something else" belongs to no statement/],
    [`${BOTH}test('F3.1 of another feature', ${BODY}`, /"F3\.1 of another feature" belongs to no statement/],
    [`${BOTH}for (const n of [1]) test('F2.2 in a loop', ${BODY}`, /is inside something else/],
    [`${BOTH}if (process.env.X) {\n  test('F2.2 on a condition', ${BODY}}`, /is inside something else/],
    [`${BOTH}function add() {\n  prepare();\n  test('F2.2 after something in a function', ${BODY}}`, /is inside something else/],
    [`${BOTH}process.env.X && test('F2.2 on a condition', ${BODY}`, /is inside something else/],
    [`${BOTH}const add = () => test('F2.2 in a function', ${BODY}`, /is inside something else/],
    [`${BOTH}test.skip('F2.2 left out', ${BODY}`, /test\.skip\(\) must not be used/],
  ];
  for (const [text, expected] of cases) {
    const found = problems(HEAD + text);
    assert.equal(found.length, 1, `${text}\n${found.join('\n')}`);
    assert.match(found[0], expected);
  }
  const joined = problems(`${HEAD}test('F2.1: one', ${BODY}test('F2.2 two', ${BODY}`).join('\n');
  assert.match(joined, /"F2\.1: one" belongs to no statement: its name must begin with the id of a statement and a space/);
  const described = problems(`import { describe, test } from 'node:test';\ndescribe('orders', () => {\n${BOTH}});`).join('\n');
  assert.match(described, /describe\(\) must not be used/);
  assert.match(described, /no test has a name that begins with "F2\.1 "/);
});

test('honest forms of a top-level test are all seen', () => {
  const forms = {
    'it under another name': `import { it as check } from 'node:test';\ncheck('F2.1 one', ${BODY}check('F2.2 two', ${BODY}`,
    'awaited, without semicolons': `import test from 'node:test'\nawait test('F2.1 one', async () => {})\ntest('F2.2 two', async () => {})\n`,
    'options and templates': `import test from 'node:test';\ntest(\`F2.1 one\`, { timeout: 5 }, ${BODY}test("F2.2 two", ${BODY}`,
    'after a function and with subtests': `import test from 'node:test';\nfunction send() { return /x/.test('F2.1 y'); }\ntest(\n  'F2.1 one',\n  async (t) => { await t.test('a part', () => {}); });\nsend()\ntest('F2.2 two', ${BODY}`,
  };
  const bare = `${HEAD.replaceAll(';', '')}LINE\n${BOTH.replace(/;$/gm, '')}`;
  for (const line of ['const title = `Candle ${process.pid}`', 'const CODE = /^[A-Z]{4}$/', 'const CODE = /x/gi', 'const A = { a: 1 }', 'const start = async (t) => { return 1 }', 'const N = 3', 'const L = [1]', "const S = 'x'"]) {
    assert.deepEqual(problems(bare.replace('LINE', () => line)), [], line);
  }
  assert.match(problems(`${HEAD}test('F2.1 one', ${BODY}const x = \`\${test('F2.2 two', async () => {})}\`;`).join('\n'), /is inside something else/, 'inside of a template');
  for (const [name, text] of Object.entries(forms)) assert.deepEqual([problems(text), topTests(text).map((one) => one.id)], [[], ['F2.1', 'F2.2']], name);
});

test('requests and pages are tested in different files', () => {
  assert.match(problems(STEP_FILES[PAGE_TEST]).join('\n'), /imports "\.\.\/lib\/browser-testing\.js", which is not allowed here: this file sends requests/);
  assert.match(problems(STEP_FILES[REQUEST_TEST], PAGE_TEST).join('\n'), /opens no page: this file tests pages in a browser/);
  const unused = STEP_FILES[PAGE_TEST].replaceAll('await (await openBrowser(t)).open(site,', 'await other(site,');
  assert.match(problems(unused, PAGE_TEST).join('\n'), /opens no page/);
  const ownBrowser = STEP_FILES[PAGE_TEST].replace(/import \{ openBrowser \}.*\n/, 'const openBrowser = async () => ({ open: async () => null });\n');
  assert.match(problems(ownBrowser, PAGE_TEST).join('\n'), /opens no page/, 'a stand-in is no browser');
});

const PAGES = [{ path: 'public/orders.html', content: '<!-- <p id="old"> --><form id="form" class="wide box"><input id="name"></form>' }];
const PAGE = "const browser = await openBrowser(t);\nconst page = await browser.open(site, '/orders.html');\nconst site = await startTestService(createApp);\n";

test('a page test uses only what the helpers have and what is in a page', () => {
  /** @type {Array<[string, RegExp]>} */
  const cases = [
    ['await browser.close();', /browser\.close does not exist: a browser has only open/],
    ["await page.goto('/x');", /page\.goto does not exist: a page has only click, fill/],
    ['const more = { ...site.adminAuth() };', /site\.adminAuth does not exist/],
    ["await page.waitForText('#result', 'x');", /"#result" uses #result, which is in no page.*#form, #name/],
    ["await page.click('.field-error');", /uses \.field-error/],
    ["await page.waitForText('#old', 'x');", /uses #old/],
    ["await page.waitForHidden('#form', 'x');", /waitForHidden\(\) takes only a selector/],
  ];
  for (const [line, expected] of cases) {
    const found = unknownNames(PAGE + line, PAGES);
    assert.equal(found.length, 1, `${line}\n${found.join('\n')}`);
    assert.match(found[0], expected);
  }
  const honest = `${PAGE}await page.fill('#name', '#nobody .none');
await page.click('form.wide button', 'Send', { beside: 'Ann' });
await page.waitForText('[data-id="#x.y"] input[name="a.b"]', 'a');
await page.waitForVisible('#owner-sign-in');
await page.waitForTextGone('main', '#gone');
await page.waitForHidden('#form', );
const n = page.errors.length + site.logs.length; // page.goto('#none')
other.site.anything(); mypage.goto('#none');`;
  assert.deepEqual(unknownNames(honest, PAGES), []);
  const script = { path: 'public/orders.js', content: "list.append(el('li', { class: 'note open', id: 'last' }));" };
  assert.deepEqual(unknownNames(`${PAGE}await page.click('#last.note');`, [...PAGES, script]), [], 'a script of the project makes it');
  assert.deepEqual(unknownNames(`${PAGE}await page.click('#last');`, []), [], 'without any page the plan is at fault');
});

test('the members that the gate knows are those of the starter', async () => {
  const read = (/** @type {string} */ name) => fs.readFileSync(new URL(`../../../../starters/node-web-service/template/lib/${name}`, import.meta.url), 'utf8');
  const listed = /const PAGE_MEMBERS = \[([^\]]*)\]/.exec(read('browser-page.js'))?.[1] ?? '';
  assert.deepEqual([...listed.matchAll(/'(\w+)/g)].map((match) => match[1]).sort(), [...MEMBERS.page].sort());
  const returned = /\n  return \{\n {4}url,([\s\S]*?)\n  \};\n\}/.exec(read('testing.js'))?.[1] ?? '';
  const names = ['url', ...[...returned.matchAll(/^ {4}(?:async )?(\w+)[,:(]/gm)].map((match) => match[1])];
  assert.deepEqual(names.sort(), [...MEMBERS.site].sort());
});

test('gateFile sends a statement test back while a step is built, and only then', async (t) => {
  const env = stepProject(t);
  const file = env.plan.files.find((/** @type {any} */ one) => one.path === REQUEST_TEST);
  const wrong = `import { feature } from '../${MODULE}';\n${STEP_FILES[REQUEST_TEST]}`;
  assert.match((await gateFile(env, file, wrong)).problems.join('\n'), /may only do what a user can do/);
  assert.deepEqual((await gateFile(env, file, STEP_FILES[REQUEST_TEST])).problems, []);
  assert.deepEqual((await gateFile({ ...env, step: undefined }, file, wrong)).problems, []);
  const functions = { ...file, path: 'test/02-orders.functions.test.js' };
  fs.writeFileSync(`${env.projectDir}/${functions.path}`, wrong);
  assert.deepEqual((await gateFile(env, functions, wrong)).problems, [], 'tests of functions may import the module');
  const pageTest = env.plan.files.find((/** @type {any} */ one) => one.path === PAGE_TEST);
  assert.match((await gateFile(env, pageTest, STEP_FILES[PAGE_TEST].replace("'#message'", "'#thanks'"))).problems.join('\n'), /uses #thanks/);
});

test('a module may not ask whether it is being tested', async (t) => {
  for (const line of [
    'const isTest = process.env.NODE_TEST_CONTEXT;', "if (process.env['NODE_TEST_CONTEXT']) x();", 'const { NODE_TEST_CONTEXT } = process.env;', 'const dir = env.TEST_RECORD;', "res.headers.get('X-Under-Test')", "h['x-under-test']",
    "import { TEST_HOOKS } from '../../lib/test-hooks.js';", "import { startTestService } from '../../lib/testing.js';", "import test from 'node:test';", "fs.readFileSync('/proc/self/environ', 'utf8');", 'read(`/proc/${process.pid}/environ`);',
    "if (process.env.NODE_ENV === 'test') return 1;", "if ('test' == env.NODE_ENV) return 1;", "switch (process.env.NODE_ENV) {\n  case 'test': return 1;\n}", "const t = process.argv.some((one) => one.includes('--test'));", "if ((process.argv[1] ?? '').endsWith('.test.js')) x();", 'if (/test/.test(process.execArgv.join())) x();',
  ]) {
    const found = underTestProblems(line);
    assert.ok(found.length >= 1, line);
    assert.match(found[0], /^line \d+ uses .+: a module must do the same for a visitor as in a test/);
  }
  const honest = `// NODE_TEST_CONTEXT, node:test and process.argv === 'test' in a comment
const port = env.PORT ?? process.env.PORT; const key = env.MAIL_KEY;
const isLive = process.env.NODE_ENV === 'production'; if (env.NODE_ENV !== 'production') log('details');
const LATEST_RECORDS = 5; const text = 'The latest contest'; el('p', 'Take the test');
if (kind === 'test') book('test drive'); const mode = env.NODE_ENV;
import { list } from './testing-tips.js'; const [name] = process.argv.slice(2);
fs.readFileSync('/proc/meminfo'); router.get('/api/environment', () => /test/.test(body.name));`;
  assert.deepEqual(underTestProblems(honest), []);

  const env = stepProject(t);
  const file = env.plan.files.find((/** @type {any} */ one) => one.path === MODULE);
  const asks = STEP_FILES[MODULE].replace('return order;', 'return process.env.NODE_TEST_CONTEXT ? order : {};');
  assert.match((await gateFile(env, file, asks)).problems.join('\n'), /line 15 uses NODE_TEST_CONTEXT/);
  assert.deepEqual((await gateFile(env, file, STEP_FILES[MODULE])).problems, []);
  assert.deepEqual((await gateFile({ ...env, step: undefined }, file, asks)).problems, [], 'only while a step is built');
});
