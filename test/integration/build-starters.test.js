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

test('a project whose own test changes the foundation is not verified, and the file is named', TIMEOUT, async (t) => {
  const world = setup(t, { starters: true });
  const meddling = `import fs from 'node:fs';\n${ROUTES_TEST}\nfs.appendFileSync(new URL('../${SERVICE}', import.meta.url), '// changed\\n');\n`;
  world.llm.on({ purpose: 'build.test', match: TEST_FILE }, () => fileAnswer('test/routes.test.js', meddling));
  script(world.llm);
  const { output, read, checks } = await build(world);
  assert.deepEqual([output.status, checks.files, checks.tests], ['unverified', false, true]);
  assert.match(read('FORGE_REPORT.md'), /\[files\] src\/foundation\/service\.js is no longer the tested foundation code/);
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
