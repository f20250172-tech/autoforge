// @ts-check
/** The plan of a step: what is refused, what is not, and what code corrects by itself. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { finishedFiles, normaliseStepPlan, plannedFiles, validateStepPlan, writeStepPlan } from '../../../../src/builder/steps/plan.js';
import { stepPlanMessages } from '../../../../src/builder/steps/prompts.js';
import { LIMITS } from '../../../../src/builder/steps/index.js';
import { LlmInvalidOutputError } from '../../../../src/core/errors.js';
import { createMockLlm } from '../../../../src/llm/mock.js';
import { useTempDir } from '../../../helpers/tmp.js';

const FEATURE = { id: 'F3', title: 'Orders', description: 'A visitor orders.', statements: ['A visitor on /b.html sees "x".', 'GET /api/b answers 404.'] };
/** @type {import('../../../../src/builder/steps/plan.js').StepFacts} */
const FACTS = {
  number: '03', feature: FEATURE, required: [], routes: [{ method: 'GET', pattern: '/api/a/:id' }], locks: { 'test/01-a.test.js': 'x' },
  existing: ['src/features/01-a.js', 'public/index.html', 'public/main.js', 'public/style.css', 'test/01-a.test.js'],
  foundation: { 'server.js': '', 'src/app.js': '', 'lib/service.js': '', 'public/lib/site.js': '', 'test/foundation/a.test.js': '', 'package.json': '' },
};
/** @param {string} name @param {Record<string, unknown>} [more] @returns {any} */
const file = (name, more = {}) => ({
  path: name, purpose: 'does what it says', kind: name.startsWith('test/') ? 'test' : name.startsWith('src/') ? 'source' : 'asset',
  exports: name.startsWith('src/') ? ['feature'] : [], dependsOn: [], approxLines: 50, checks: [], ...more,
});
const IDS = ['F3.1', 'F3.2'];
/** @returns {any} */
const good = () => ({
  overview: 'one page and its route', changes: [], routes: [{ method: 'GET', path: '/api/b', takes: [], answers: '200 { b }', refuses: ['404 There is no b.'] }],
  files: [
    file('src/features/03-b.js'), file('test/03-b.test.js', { checks: [...IDS], dependsOn: ['src/features/03-b.js'] }), file('public/b.html'),
    file('public/b.js', { dependsOn: ['public/b.html', 'src/features/03-b.js'] }),
    file('test/03-b.page.test.js', { checks: [...IDS], dependsOn: ['src/features/03-b.js', 'public/b.html', 'public/b.js'] }),
  ],
});
/** @param {(plan: any) => void} change @param {Partial<typeof FACTS>} [facts] */
const problems = (change, facts = {}) => {
  const plan = good();
  change(plan);
  return validateStepPlan(plan, { ...FACTS, ...facts }).join('\n');
};
const change = (/** @type {string} */ name) => ({ path: name, what: 'shows the orders as well' });

test('an honest plan passes, also with a change, a dependency on a finished file and a second module in src/', () => {
  assert.equal(problems(() => {}), '');
  assert.equal(problems((p) => {
    p.changes.push(change('public/main.js'));
    p.files[4].dependsOn.push('public/main.js');
    p.files[0].dependsOn = ['src/features/01-a.js'];
    p.files.push(file('src/prices.js', { exports: ['priceOf(b)'] }));
  }), '');
});

test('a step without anything to see needs no page and no page test', () => {
  assert.equal(problems((p) => { p.files.splice(2); }, { feature: { ...FEATURE, statements: ['GET /api/b answers 404.'] } }).replace(/.*checks "F3\.2".*/, ''), '');
});

for (const [name, spoil, expected] of /** @type {Array<[string, (plan: any) => void, RegExp]>} */ ([
  ['a second feature module', (p) => p.files.push(file('src/features/03-c.js')), /exactly one new file in src\/features/],
  ['another number', (p) => { p.files[0].path = 'src/features/04-b.js'; }, /with the name src\/features\/03-<name>\.js/],
  ['no feature module', (p) => p.files.shift(), /It has: none/],
  ['a module without the export feature', (p) => { p.files[0].exports = ['routes(router)']; }, /must contain "feature"/],
  ['a finished file as new', (p) => p.files.push(file('public/main.js')), /exists already, so it is no new file/],
  ['a finished file in another spelling', (p) => p.files.push(file('public/Main.js')), /exists already/],
  ['a file of the foundation', (p) => p.files.push(file('lib/service.js')), /finished foundation/],
  ['a new file in a folder of the foundation', (p) => p.files.push(file('public/lib/x.js')), /finished foundation/],
  ['a path that leaves the project', (p) => p.files.push(file('src/../../x.js')), /not a clean project-relative path/],
  ['a file at the top', (p) => p.files.push(file('notes.js')), /belong in src\/, public\/ or test\//],
  ['the same file twice', (p) => p.files.push(file('public/b.js')), /listed twice in "files"/],
  ['no test of the requests', (p) => p.files.splice(1, 1), /exactly one test of the requests/],
  ['two tests of the requests', (p) => p.files.push(file('test/03-c.test.js', { checks: IDS })), /exactly one test of the requests.*it has 2/],
  ['a page without a page test', (p) => p.files.pop(), /page\.test\.js; it has 0/],
  ['a changed page script without a page test', (p) => { p.files.splice(2); p.changes.push(change('public/main.js')); }, /writes or changes pages \(public\/main\.js\)/],
  ['a page test without a page', (p) => p.files.splice(2, 2), /no page or page script is written/],
  ['a page test that does not name its script', (p) => { p.files[4].dependsOn.pop(); }, /must name public\/b\.js in "dependsOn"/],
  ['a test with another name', (p) => p.files.push(file('test/more.test.js')), /the tests of this step are/],
  ['a statement without a test', (p) => { for (const f of p.files) f.checks = f.checks.filter((/** @type {string} */ id) => id !== 'F3.2'); }, /no test has F3\.2/],
  ['a statement of another feature', (p) => p.files[1].checks.push('F2.1'), /checks "F2\.1"/],
  ['the page of a statement that nobody writes', (p) => { p.files[2].path = 'public/c.html'; p.files[3].path = 'public/c.js'; }, /F3\.1 needs the page "public\/b\.html"/],
  ['a page without its script', (p) => { p.files.splice(3, 1); p.files[3].dependsOn.pop(); }, /"public\/b\.html" has no script/],
  ['an unknown dependency', (p) => { p.files[0].dependsOn = ['src/q.js']; }, /neither exists nor is planned/],
  ['a circle', (p) => { p.files[2].dependsOn = ['public/b.js']; }, /form a circle/],
  ['a change of a finished test', (p) => p.changes.push(change('test/01-a.test.js')), /finished test of an earlier step/],
  ['a change of the foundation', (p) => p.changes.push(change('src/app.js')), /cannot be changed/],
  ['a change of a file that is not there', (p) => p.changes.push(change('public/z.js')), /which does not exist/],
  ['a file that is new and changed', (p) => p.changes.push(change('public/b.js')), /can be only one of them/],
  ['one change twice', (p) => p.changes.push(change('public/main.js'), change('public/main.js')), /listed twice in "changes"/],
  ['a route that exists', (p) => { p.routes[0].path = '/api/a/:code'; }, /exists already: use it/],
  ['a route outside /api/', (p) => { p.routes[0].path = '/b'; }, /must begin with \/api\//],
  ['a route with a query', (p) => { p.routes[0].path = '/api/b?page=1'; }, /have no query/],
  ['a route twice', (p) => p.routes.push(p.routes[0]), /listed twice in "routes"/],
  ['an answer without a status', (p) => { p.routes[0].answers = '{ b }'; }, /must begin with the status/],
  ['an answer without its fields', (p) => { p.routes[0].answers = '200 the list'; }, /must name the fields/],
])) test(`refused: ${name}`, () => assert.match(problems(spoil), expected));

test('answers that have no fields are fine', () => {
  for (const answers of ['204', '201 { id }', '200 [{ id, name }]', '200 a CSV file', '303 to the page']) assert.equal(problems((p) => { p.routes[0].answers = answers; }), '', answers);
});

test('files that every project needs are asked for as long as they are missing', () => {
  const required = [{ path: 'public/style.css', purpose: 'styles of all pages' }];
  assert.match(problems(() => {}, { required }), /"public\/style\.css" \(styles of all pages\) does not exist yet/);
  assert.equal(problems((p) => p.files.push(file('public/style.css')), { required, existing: FACTS.existing.filter((name) => name !== 'public/style.css') }), '');
});

test(`lines of a file: ${LIMITS.lines} are allowed, one more is not`, () => {
  assert.equal(LIMITS.lines, 180);
  assert.equal(problems((p) => { p.files[0].approxLines = 180; }), '');
  assert.match(problems((p) => { p.files[0].approxLines = 181; }), /at most 180/);
});

const extra = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => file(`src/part${i}.js`));

test('new files: 7 are allowed (module, two tests, two pages with their scripts), 8 are not', () => {
  assert.equal(LIMITS.newFiles, 7);
  assert.equal(problems((p) => p.files.push(...extra(2))), '');
  assert.match(problems((p) => p.files.push(...extra(3))), /8 new files are planned, at most 7/);
});

test('the step that brings the main page may have 8 new files, never 9', () => {
  const required = [{ path: 'public/style.css', purpose: 'styles' }];
  const facts = { required, existing: FACTS.existing.filter((name) => name !== 'public/style.css') };
  assert.equal(problems((p) => p.files.push(file('public/style.css'), ...extra(2)), facts), '');
  assert.match(problems((p) => p.files.push(file('public/style.css'), ...extra(3)), facts), /9 new files are planned, at most 8/);
});

test('changed files: 3 are allowed, 4 are not', () => {
  const existing = [...FACTS.existing, 'src/m0.js', 'src/m1.js', 'src/m2.js', 'src/m3.js'];
  const changing = (/** @type {number} */ n) => (/** @type {any} */ p) => {
    p.files.splice(2);
    p.changes = Array.from({ length: n }, (_, i) => change(`src/m${i}.js`));
  };
  const facts = { existing, feature: { ...FEATURE, statements: ['It answers.', 'It refuses.'] } };
  assert.equal(problems(changing(3), facts), '');
  assert.match(problems(changing(4), facts), /4 files are changed, at most 3/);
});

test('all files of a step: 8 are allowed, 9 are not', () => {
  const existing = [...FACTS.existing, 'src/m0.js', 'src/m1.js', 'src/m2.js'];
  const with_ = (/** @type {number} */ added) => problems((p) => {
    p.files.push(...extra(added));
    p.changes = [0, 1, 2].map((i) => change(`src/m${i}.js`));
  }, { existing });
  assert.equal(with_(0), '');
  assert.match(with_(1), /touches 9 files, at most 8/);
});

test('code corrects what can only be meant in one way, and says what it did', () => {
  const plan = good();
  plan.files[0].exports = ['bById(db, id)'];
  plan.files[0].checks = ['F3.1'];
  plan.files[0].dependsOn = ['lib/service.js', 'public/b.html'];
  plan.files[1].checks = ['F3.2'];
  plan.files[2].dependsOn = ['public/b.js'];
  plan.files[3] = file('/public/b.js', { kind: 'source' });
  plan.files[4].dependsOn = [];
  plan.changes = [change('src/app.js')];
  plan.routes[0].path = 'api/b';
  const { plan: fixed, corrected } = normaliseStepPlan(plan, FACTS);
  assert.deepEqual(validateStepPlan(fixed, FACTS), []);
  assert.deepEqual(fixed.files.map((f) => f.checks), [[], IDS, [], [], IDS], 'both tests stand for every statement');
  assert.deepEqual(fixed.files[4].dependsOn, ['src/features/03-b.js', 'public/b.html', 'public/b.js']);
  assert.deepEqual([fixed.changes, fixed.routes[0].path, fixed.files[3].path, fixed.files[3].kind], [[], '/api/b', 'public/b.js', 'asset']);
  for (const what of [/"api\/b" begins with a slash/, /src\/app\.js is finished/, /exports "feature"/, /is no test of statements/, /depends on public\/b\.js/, /does not depend on/]) assert.match(corrected.join('\n'), what);
  assert.deepEqual(normaliseStepPlan(good(), FACTS).corrected, [], 'a plan without a slip stays as it is');
});

test('code does not correct what somebody has to decide', () => {
  const plan = good();
  plan.files.pop();
  assert.notDeepEqual(validateStepPlan(normaliseStepPlan(plan, FACTS).plan, FACTS), []);
});

/** @param {unknown[]} answers */
function asked(answers) {
  const llm = createMockLlm();
  for (const answer of answers) llm.on({ purpose: 'build.step-plan' }, () => JSON.stringify(answer), 1);
  /** @type {string[]} */
  const log = [];
  const ctx = /** @type {any} */ ({ services: { llm }, runId: 'r', log: (/** @type {string} */ _l, /** @type {string} */ m) => log.push(m) });
  const shown = { spec: /** @type {any} */ ({ title: 'Shop', summary: 'A shop.', features: [] }), stack: { conventions: 'RULES' }, kept: [], map: 'TABLES\na(id)', failed: 'F3.1 was red' };
  return { llm, log, plan: writeStepPlan(ctx, FACTS, shown) };
}
const bad = () => ({ ...good(), files: good().files.slice(0, 4) });

test('the third try for a plan still counts, each one is told what was wrong, and every one knows why the first attempt failed', async () => {
  assert.equal(LIMITS.planTries, 3);
  const { llm, plan, log } = asked([bad(), bad(), good(), good()]);
  assert.equal((await plan).files.length, 5);
  const requests = llm.calls.map((call) => call.messages[1].content);
  assert.equal(requests.length, 3);
  assert.doesNotMatch(requests[0], /<problems_in_your_previous_plan>/);
  for (const text of requests.slice(1)) assert.match(text, /<problems_in_your_previous_plan>\n- the step writes or changes pages/);
  for (const text of requests) assert.match(text, /<what_went_wrong>[\s\S]*F3\.1 was red/);
  assert.equal(new Set(llm.calls.map((call) => call.cacheSalt)).size, 3);
  assert.equal(log.filter((line) => /was refused/.test(line)).length, 2);
});

test('after three plans that cannot be used there is no fourth', async () => {
  const { llm, plan } = asked([bad(), bad(), bad(), good()]);
  await assert.rejects(plan, (err) => err instanceof LlmInvalidOutputError && /No valid plan after 3 tries.*page\.test\.js/.test(err.message));
  assert.equal(llm.calls.length, 3);
});

test('the request for a plan names the limits that the program checks', () => {
  const messages = (/** @type {any[]} */ required) => stepPlanMessages({
    facts: { ...FACTS, required }, spec: /** @type {any} */ ({ title: 'Shop', summary: 'A shop.', features: [], interfaces: ['GET /api/later'] }), stack: { conventions: 'RULES' }, kept: [], map: '', errors: [],
  })[1].content;
  assert.match(messages([]), /At most 7 new files and at most 3 changed files, together at most 8/);
  assert.match(messages([{ path: 'public/style.css', purpose: 'styles' }]), /<required_files>[\s\S]*public\/style\.css: styles[\s\S]*At most 8 new files/);
  assert.match(messages([]), /F3\.1 A visitor on[\s\S]*- GET \/api\/later/);
});

test('the files are written in this order: module, pages, page test before the script, changed files last; the module is told its routes', (t) => {
  const dir = useTempDir(t);
  fs.mkdirSync(path.join(dir, 'public'));
  fs.writeFileSync(path.join(dir, 'public', 'main.js'), 'export const shown = 1;\n');
  fs.writeFileSync(path.join(dir, 'public', 'index.html'), '<script type="module" src="/main.js"></script>');
  const plan = good();
  plan.changes = [change('public/main.js')];
  const files = plannedFiles(normaliseStepPlan({ ...plan, files: plan.files.reverse() }, FACTS).plan, FACTS, dir);
  assert.deepEqual(files.filter((f) => f.kind !== 'test').map((f) => f.path), ['src/features/03-b.js', 'public/b.html', 'public/b.js', 'public/main.js']);
  assert.match(files[0].purpose, /Its routes:\nGET \/api\/b → 200 \{ b \}\n {2}refuses: 404 There is no b\./);
  assert.deepEqual(files.at(-1), {
    path: 'public/main.js', kind: 'asset', purpose: 'Exists already. To change: shows the orders as well', change: 'shows the orders as well', exports: ['export const shown'],
    approxLines: 2, covers: ['F3'], dependsOn: ['public/index.html', 'src/features/03-b.js'], checks: undefined,
  });
});

test('finished files know their feature, and a finished test the files it is about', (t) => {
  const dir = useTempDir(t);
  /** @type {any} */
  const kept = [{ id: 'F1', number: 1, title: 'A', description: 'All of it.', statements: [], files: { added: ['src/features/01-a.js', 'test/01-a.test.js'], changed: [] } }];
  const files = finishedFiles(['src/features/01-a.js', 'test/01-a.test.js', 'public/style.css', 'NOTES.md'], kept, dir);
  assert.deepEqual(files.map((f) => [f.path, f.kind, f.dependsOn, f.covers]), [
    ['src/features/01-a.js', 'source', [], ['F1']], ['test/01-a.test.js', 'test', ['src/features/01-a.js'], ['F1']], ['public/style.css', 'asset', [], []],
  ]);
});
