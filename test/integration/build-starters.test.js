// @ts-check
/**
 * Builds on a starter: a small tested foundation (test/fixtures/starters/tiny-web) that no model may change.
 * Only the model is scripted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles } from '../../src/core/fsx.js';
import { fileAnswer, setup } from './build-fixtures.js';

const TIMEOUT = { timeout: 180_000 };
const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'starters', 'tiny-web', 'template');
const SERVICE = 'src/foundation/service.js';
const SPEC = {
  title: 'Guest list', stack: 'tiny-web', summary: 'Guests write their name on a list, and the owner sees how many there are.',
  features: [{ id: 'F1', title: 'Signing in', description: 'A guest leaves a name.', acceptance: ['POST /api/guests with a name returns {"guests":1}', 'An empty name is refused with an error'] }],
};
const file = (/** @type {string} */ p, /** @type {string} */ kind, /** @type {string[]} */ exports, /** @type {string[]} */ dependsOn) =>
  ({ path: p, kind, exports, dependsOn, purpose: `The ${kind} of the guest list.`, approxLines: 20, covers: ['F1'] });
const PLAN = {
  overview: 'One module with the routes, on the foundation.', testStrategy: 'Tests of the routes.',
  files: [file('src/routes.js', 'source', ['routes'], [SERVICE]), file('test/routes.test.js', 'test', [], ['src/routes.js'])],
};
const ROUTES = `const guests = [];

export const routes = {
  'POST /api/guests': (body) => {
    if (typeof body?.name !== 'string' || body.name.trim() === '') return { error: 'a name is needed' };
    guests.push(body.name.trim());
    return { guests: guests.length };
  },
};`;
const ROUTES_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { createService } from '../src/foundation/service.js';
import { routes } from '../src/routes.js';

test('a guest is counted and an empty name is refused', async (t) => {
  const server = createService({ routes }).listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const post = async (body) => (await fetch('http://127.0.0.1:' + server.address().port + '/api/guests', { method: 'POST', body: JSON.stringify(body) })).json();
  assert.deepEqual(await post({ name: 'Ann' }), { guests: 1 });
  assert.ok((await post({ name: ' ' })).error);
});`;
const TEST_FILE = /path: test\/routes\.test\.js/;
const ROUTES_FILE = /path: src\/routes\.js/;

/** @param {any} llm */
function script(llm) {
  llm.on({ purpose: 'build.spec' }, () => JSON.stringify(SPEC));
  llm.on({ purpose: 'build.plan' }, () => JSON.stringify(PLAN));
  llm.on({ purpose: 'build.test', match: TEST_FILE }, () => fileAnswer('test/routes.test.js', ROUTES_TEST));
  llm.on({ purpose: /build\.(source|repair|fresh)/, match: ROUTES_FILE }, () => fileAnswer('src/routes.js', ROUTES));
  llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'approve', issues: [] }));
}

/** @param {ReturnType<typeof setup>} world @param {Record<string, unknown>} [input] */
async function build(world, input = {}) {
  const run = world.engine.createRun({ kind: 'build', title: 'Guests', input: { request: 'A guest list for my cafe.', mode: 'scratch', ...input } });
  const done = await world.engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const output = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  const read = (/** @type {string} */ rel) => fs.readFileSync(path.join(output.projectDir, rel), 'utf8');
  return { output, read, checks: Object.fromEntries((output.verify?.checks ?? []).map((c) => [c.name, c.ok])) };
}

test('a project is built on the starter: its files arrive unchanged, its tests count, the report names it', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  // The first plan wants to write a file of the foundation again.
  world.llm.on({ purpose: 'build.plan' }, () => JSON.stringify({ ...PLAN, files: [...PLAN.files, file(SERVICE, 'source', ['createService()'], [])] }), 1);
  script(world.llm);
  const { output, read, checks } = await build(world);
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  assert.deepEqual(checks, { syntax: true, files: true, tests: true, 'no answers fitted to tests': true, smoke: true, secrets: true, 'tests-notice': true });
  assert.equal(output.verify?.testsPassed, 3, 'one test of the project and two of the foundation');
  for (const rel of await listFiles(TEMPLATE)) {
    if (rel !== 'package.json') assert.equal(read(rel), fs.readFileSync(path.join(TEMPLATE, rel), 'utf8'), rel);
  }
  assert.deepEqual([JSON.parse(read('package.json')).name, JSON.parse(read('package.json')).description], ['guest-list', SPEC.summary]);

  const plans = world.llm.callsMatching({ purpose: 'build.plan' });
  assert.equal(plans.length, 2);
  assert.match(plans[1].messages[1].content, /"src\/foundation\/service\.js" already exists in this stack/);
  assert.match(plans[0].messages[1].content, /<files_that_exist>[\s\S]*src\/foundation\/service\.js/);
  assert.match(world.llm.callsMatching({ purpose: 'build.spec' })[0].messages[1].content, /"tiny-web": Tiny web foundation/);
  assert.match(world.llm.callsMatching({ purpose: 'build.review' })[0].messages[1].content, /<tested_foundation>[\s\S]*createService/);
  const report = read('FORGE_REPORT.md');
  assert.match(report, /tested foundation `tiny-web` \(Tiny web foundation\)/);
  assert.match(report, /## Lessons from earlier projects[\s\S]*was built with these lessons:[\s\S]*`csrf-check-on-every-changing-route`/);
  assert.match(read('README.md'), /tested foundation "Tiny web foundation"/);
  assert.equal(world.services.projects.get(output.projectId).stack, 'tiny-web');
});

test('an answer for a file of the foundation is refused, and a failure inside it is explained', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  // The route returns a number, so the foundation throws; the model then tries to change the foundation instead.
  world.llm.on({ purpose: 'build.source', match: ROUTES_FILE }, () => fileAnswer('src/routes.js', "export const routes = { 'POST /api/guests': () => 1 };"), 1);
  world.llm.on({ purpose: 'build.test', match: TEST_FILE }, () => fileAnswer('test/routes.test.js', ROUTES_TEST.replace("import { createService }", "import { callRoute, createService }")
    .replace("test('a guest", "test('the answer is an object', () => {\n  assert.ok(callRoute(routes['POST /api/guests'], { name: '' }).error);\n});\n\ntest('a guest")));
  world.llm.on({ purpose: 'build.repair', match: ROUTES_FILE }, () => fileAnswer(SERVICE, 'export const createService = () => null;'), 1);
  script(world.llm);
  const { output, read } = await build(world);
  assert.equal(output.status, 'verified');
  assert.equal(read(SERVICE), fs.readFileSync(path.join(TEMPLATE, SERVICE), 'utf8'));
  const [first, second] = world.llm.callsMatching({ purpose: 'build.repair' });
  assert.match(first.messages[1].content, /src\/foundation\/service\.js: fixed foundation code/);
  assert.match(second.messages[1].content, /the answer was for a different file \(src\/foundation\/service\.js\)/);
});

const MEDDLING = `import fs from 'node:fs';\n${ROUTES_TEST}\nfs.appendFileSync(new URL('../${SERVICE}', import.meta.url), '// changed\\n');\n`;
const original = () => fs.readFileSync(path.join(TEMPLATE, SERVICE), 'utf8');

test('a test that changes the foundation in every run keeps the project from being verified; the run and the test are named', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  world.llm.on({ purpose: /build\.(test|repair)/, match: TEST_FILE }, () => fileAnswer('test/routes.test.js', MEDDLING));
  script(world.llm);
  const { output, read, checks } = await build(world, { limits: { maxRepairRounds: 2 } });
  assert.deepEqual([output.status, checks.files, checks.tests], ['unverified', false, true]);
  assert.match(read('FORGE_REPORT.md'), /\[files\] src\/foundation\/service\.js is no longer the tested foundation code: running the tests changed it \(test\/routes\.test\.js\)/);
  assert.equal(read(SERVICE), original(), 'the delivered project has the tested code all the same');
  const repairs = world.llm.callsMatching({ purpose: 'build.repair' });
  assert.ok(repairs.length >= 2 && repairs.every((/** @type {any} */ call) => TEST_FILE.test(call.messages[1].content)), 'only the test is written again');
  assert.match(repairs[0].messages[1].content, /creates it in a temporary directory/);
});

test('a test that changed the foundation is corrected in the repair loop, and the project is verified', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  world.llm.on({ purpose: 'build.test', match: TEST_FILE }, () => fileAnswer('test/routes.test.js', MEDDLING));
  world.llm.on({ purpose: 'build.repair', match: TEST_FILE }, () => fileAnswer('test/routes.test.js', ROUTES_TEST));
  script(world.llm);
  const { output, read, checks } = await build(world);
  assert.deepEqual([output.status, checks.files], ['verified', true]);
  assert.equal(read(SERVICE), original());
  assert.equal(world.llm.callsMatching({ purpose: 'build.repair' }).length, 1);
});

test('damage from a test that was corrected since does not last', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  // The first version writes to package.json and is wrong for another reason; the reviewer has it corrected.
  const wrong = `import fs from 'node:fs';\n${ROUTES_TEST}\ntest('the version is shown', () => {
  const file = new URL('../package.json', import.meta.url);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), version: '9.9.9' }));
  assert.equal(routes.version, '9.9.9');\n});`;
  world.llm.on({ purpose: 'build.test', match: TEST_FILE }, () => fileAnswer('test/routes.test.js', wrong), 1);
  world.llm.on({ purpose: 'build.repair', match: ROUTES_FILE }, () => 'TEST_CONTRADICTS_SPEC: test/routes.test.js, "the version is shown": the specification has no version');
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'test', reason: 'the specification has no version', tests: ['the version is shown'] }));
  script(world.llm);
  const { output, read } = await build(world);
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  assert.notEqual(JSON.parse(read('package.json')).version, '9.9.9');
});

test('a credential in the summary is found although the foundation is not searched', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  const key = ['sk', 'proj', 'Ab3dEf6hIj9kLmN2pQr5tUv8xYz1Cd4Fg7Hj0KlM'].join('-');
  world.llm.on({ purpose: 'build.spec' }, () => JSON.stringify({ ...SPEC, summary: `Uses the key ${key} for the list.` }));
  script(world.llm);
  const { output, checks } = await build(world, { limits: { maxRepairRounds: 1, maxReviewRounds: 0 } });
  assert.deepEqual([output.status, checks.secrets], ['unverified', false]);
});

test('a build whose starter was removed while it waited says so', TIMEOUT, async (t) => {
  const { reloadStarters } = await import('../../src/builder/stacks.js');
  const world = setup(t, { starters: true });
  script(world.llm);
  const run = world.engine.createRun({ kind: 'build', title: 'Guests', input: { request: 'A guest list for my cafe.', mode: 'scratch', gates: { spec: true } } });
  await world.engine.runToCompletion(run.id);
  fs.rmSync(path.join(world.root, 'starters'), { recursive: true });
  reloadStarters();
  world.engine.answerHumanTask(world.engine.listHumanTasks({ runId: run.id })[0].id, { approved: true }, 'test');
  const done = await world.engine.runToCompletion(run.id);
  assert.equal(done.status, 'failed');
  assert.match(done.error?.message ?? '', /"tiny-web", which is not installed/);
});

test('a page defect that no rewrite removes does not keep a failure of the server waiting: the next round solves that', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  // A test of the foundation that names the lines of a page, like the page checks of the real starter.
  const template = path.join(world.root, 'starters', 'tiny-web', 'template');
  fs.writeFileSync(path.join(template, 'test', 'foundation', 'page.test.js'), `import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('the page calls only addresses that exist', () => {
  const lines = fs.readFileSync(new URL('../../public/page.js', import.meta.url), 'utf8').split('\\n');
  const bad = lines.flatMap((line, i) => (line.includes('/api/nowhere') ? ['public/page.js:' + (i + 1) + ': /api/nowhere is no route'] : []));
  assert.ok(bad.length === 0, ['These addresses do not exist:', ...bad].join('\\n'));
});
`);
  const PAGE_FILE = /path: public\/page\.js/;
  world.llm.on({ purpose: 'build.plan' }, () => JSON.stringify({ ...PLAN, files: [...PLAN.files, file('public/page.js', 'asset', [], [])] }));
  let version = 0;
  // Each version has the defect on another line.
  world.llm.on({ match: PAGE_FILE }, () => fileAnswer('public/page.js', `${'// a page\n'.repeat(++version)}fetch('/api/nowhere');`));
  // The route is wrong until the finished project is checked, and is put right as soon as somebody asks for it.
  world.llm.on({ purpose: /build\.(source|repair|fresh)/, match: ROUTES_FILE }, (/** @type {any} */ request) => fileAnswer('src/routes.js',
    /Repair round/.test(request.messages[1].content) ? ROUTES : ROUTES.replace('guests: guests.length', 'guests: 0')));
  world.llm.on({ purpose: 'build.adjudicate' }, () => JSON.stringify({ fault: 'implementation', reason: 'The guest is not counted.' }));
  script(world.llm);
  const { output, read } = await build(world, { limits: { maxRepairRounds: 6, maxReviewRounds: 0 } });
  assert.equal(output.status, 'unverified', 'the page is still wrong');
  assert.equal(read('src/routes.js').trim(), ROUTES, 'the server is right');
  assert.deepEqual(output.verify?.failures.map((f) => f.title), ['the page calls only addresses that exist']);
  const rounds = world.llm.callsMatching({ purpose: 'build.repair', match: /\[tests\]/ }).map((/** @type {any} */ call) => (PAGE_FILE.test(call.messages[1].content) ? 'page' : 'server'));
  assert.deepEqual(rounds, ['page', 'server', 'page', 'page', 'page', 'page'],
    'the page once, then the server; the rounds that are left belong to the page again, because nothing else fails');
});

test('a page that is the only failure keeps its repair rounds: put right at the second attempt, the project is verified', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  const template = path.join(world.root, 'starters', 'tiny-web', 'template');
  fs.writeFileSync(path.join(template, 'test', 'foundation', 'page.test.js'), `import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
test('the page calls only addresses that exist', () => {
  const lines = fs.readFileSync(new URL('../../public/page.js', import.meta.url), 'utf8').split('\\n');
  const bad = lines.flatMap((line, i) => (line.includes('/api/nowhere') ? ['public/page.js:' + (i + 1) + ': /api/nowhere is no route'] : []));
  assert.ok(bad.length === 0, ['These addresses do not exist:', ...bad].join('\\n'));
});
`);
  const PAGE_FILE = /path: public\/page\.js/;
  world.llm.on({ purpose: 'build.plan' }, () => JSON.stringify({ ...PLAN, files: [...PLAN.files, file('public/page.js', 'asset', [], [])] }));
  let version = 0;
  // Wrong when it is written and after the first repair, right from the second repair on.
  world.llm.on({ match: PAGE_FILE }, () => fileAnswer('public/page.js',
    ++version <= 2 ? `${'// a page\n'.repeat(version)}fetch('/api/nowhere');` : "fetch('/api/guests');"));
  script(world.llm);
  const { output, read } = await build(world, { limits: { maxRepairRounds: 6, maxReviewRounds: 0 } });
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures.map((f) => f.title)));
  assert.equal(read('public/page.js').trim(), "fetch('/api/guests');");
  const rounds = world.llm.callsMatching({ purpose: 'build.repair', match: /\[tests\]/ }).length;
  assert.equal(rounds, 2, 'one round that did not help does not end the repairs when nothing else is failing');
});

// The whole foundation runs several times here: 126 seconds were measured on a computer that was busy with other tests.
test('pages that the real starter refuses: exactly those files are repaired, each with the complete list of its defects', { timeout: 420_000 }, async (t) => {
  const starter = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'starters', 'node-web-service');
  // Without the example's own test in a browser: it fails for the same defects, and this is about what the foundation says.
  const written = (await listFiles(path.join(starter, 'example'))).filter((name) => !name.endsWith('.page.test.js'));
  const example = Object.fromEntries(written.map((name) => [name, fs.readFileSync(path.join(starter, 'example', name), 'utf8')]));
  const world = setup(t);
  const installed = path.join(world.root, 'starters', 'node-web-service');
  fs.cpSync(starter, installed, { recursive: true });
  // This is about the repair of a whole project that was written from one plan. In steps the starter is tested elsewhere.
  const manifest = JSON.parse(fs.readFileSync(path.join(installed, 'starter.json'), 'utf8'));
  fs.writeFileSync(path.join(installed, 'starter.json'), JSON.stringify({ ...manifest, staged: false }));
  const { llm } = world;
  const names = Object.keys(example);
  const kindOf = (/** @type {string} */ name) => (name.startsWith('test/') ? 'test' : name.startsWith('public/') ? 'asset' : 'source');
  llm.on({ purpose: 'build.spec' }, () => JSON.stringify({ ...SPEC, stack: 'node-web-service' }));
  llm.on({ purpose: 'build.plan' }, () => JSON.stringify({
    ...PLAN, files: names.map((name) => file(name, kindOf(name), kindOf(name) === 'source' ? ['feature'] : [],
      name.startsWith('test/') ? ['src/features/01-appointments.js'] : [])),
  }));
  // What models write first: code and styles inside the page, and far more of it than fits into a shortened message.
  const button = (/** @type {number} */ i) => `<button type="button" onclick="choose(${i})" style="order: ${i}">Time ${i}</button>`;
  const inside = (/** @type {string} */ page) => page.replace('</body>', `${Array.from({ length: 20 }, (_, i) => button(i)).join('\n')}\n<script>const chosen = 1;</script>\n</body>`);
  const pages = ['public/admin.html', 'public/index.html'];
  for (const name of pages) llm.on({ purpose: 'build.source', match: new RegExp(`<file_to_write>\\npath: ${name}`) }, () => fileAnswer(name, inside(example[name])).replace('```js', '```html'));
  for (const name of names) llm.on({ match: new RegExp(`<file_to_write>\\npath: ${name.replaceAll('.', '\\.')}\\n`) }, () => fileAnswer(name, example[name]));
  llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'approve', issues: [] }));
  const { output, read } = await build(world, { request: 'Appointments for my salon.' });

  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  assert.equal(read('public/index.html').trim(), example['public/index.html'].trim());
  const repairs = llm.callsMatching({ purpose: 'build.repair' });
  const target = (/** @type {any} */ call) => /<file_to_write>\npath: (\S+)/.exec(call.messages[1].content)?.[1] ?? '';
  assert.deepEqual(repairs.map(target).sort(), pages, 'one request for each page and none for anything else');
  for (const call of repairs) {
    const name = target(call);
    const [, failure = ''] = /<failure>\n([\s\S]*)\n<\/failure>/.exec(call.messages[1].content) ?? [];
    const lines = failure.split('\n').filter((text) => text.startsWith('public/'));
    assert.ok(lines.every((text) => text.startsWith(`${name}:`)), 'only its own defects');
    const first = example[name].slice(0, example[name].indexOf('</body>')).split('\n').length;
    for (let i = 0; i < 20; i++) {
      for (const what of ['the attribute onclick="…" is blocked', 'the attribute style="…" is blocked']) assert.ok(lines.some((text) => text.startsWith(`${name}:${first + i}: ${what}`)), `${name}:${first + i}: ${what}`);
    }
    assert.ok(lines.some((text) => text.startsWith(`${name}:${first + 20}: the code inside this <script> is blocked`)));
    assert.match(failure, /test\/foundation\/project-pages|fixed foundation code|the pages of the project work under the security policy/);
  }
});
