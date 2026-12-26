// @ts-check
/**
 * Projects that grow in steps: a whole build, one step that a person asks for, what is missing, and a new check. The
 * step engine is a stand-in here (it has tests of its own); everything around it is real: run, storage, files, report.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PAGES_CHECK, PAGES_NOT_TRIED } from '../../src/builder/browser.js';
import { BUILT_IN_ONE_PIECE } from '../../src/builder/growth.js';
import { registerBuildKind } from '../../src/builder/pipeline.js';
import { runCommand, which } from '../../src/core/proc.js';
import { LlmInvalidOutputError, LlmUnavailableError } from '../../src/core/errors.js';
import { script, setup } from './build-fixtures.js';
import { ORDERS, PRODUCTS, script as scriptSteps } from './steps-fixtures.js';

const TIMEOUT = { timeout: 120_000 };
const REQUEST = 'A shop for candles. Customers order on the website, the owner sees all orders, and customers get a message on WhatsApp.';
const feature = (/** @type {number} */ n, /** @type {string} */ title, /** @type {string[]} */ needs = []) => ({
  id: `F${n}`, title, description: `${title} for the customers of the shop.`, acceptance: [`A visitor uses ${title} and sees it`, `A visitor without a name reads that it is missing in ${title}`], needs,
});
const SPEC = {
  title: 'Candle shop', stack: 'tiny-grow', summary: 'A small shop where customers order candles and the owner sees the orders.',
  features: [feature(1, 'Products'), feature(2, 'Orders', ['F1']), feature(3, 'Opening hours')],
};
const GREEN = { ok: true, checks: [{ name: 'tests', ok: true, skipped: false, exitCode: 0, timedOut: false, durationMs: 5, output: '9 passed' }], testsPassed: 9, testsFailed: 0, failures: [], score: 1, notes: [] };
const RED = { ...GREEN, ok: false, checks: [{ ...GREEN.checks[0], ok: false }], testsFailed: 1, failures: [{ check: 'tests', title: 'F1.1 a visitor sees the products', detail: 'expected 200, got 500', files: [] }], score: 0.5 };
const NO_BROWSER = { ...GREEN, ok: false, checks: [...GREEN.checks, { ...GREEN.checks[0], name: PAGES_CHECK, ok: false, skipped: true, reason: PAGES_NOT_TRIED }] };
const REVIEW = { verify: GREEN, issues: [], fixed: [], abstained: false, reason: '', unseen: [], problems: [], incidents: [], verdicts: 0 };

/**
 * @param {import('node:test').TestContext} t
 * @param {{ spec?: any, results?: Record<string, any>, verify?: any, coverage?: any[] }} [options] `results`: by the title of the
 *   feature, what its record differs in; a function gets the options of the step; `coverage`: answers to "what is missing?"
 */
function world(t, { spec = SPEC, results = {}, verify = GREEN, coverage = [] } = {}) {
  const w = setup(t, { starters: true });
  w.llm.on({ purpose: 'build.spec' }, () => JSON.stringify(spec));
  for (const answer of coverage) w.llm.on({ purpose: 'build.coverage' }, () => JSON.stringify({ missing: answer }), 1);
  w.llm.on({ purpose: 'build.coverage' }, () => '{"missing": []}');
  w.llm.on({ purpose: 'build.learn' }, () => '{"lessons": []}');
  /** @type {any} */
  const state = { results, verify, ran: [], bases: [], checks: 0, options: [] };
  /** @type {any} */
  const steps = {
    async checkProject() {
      state.checks++;
      return state.verify;
    },
    async runStep(/** @type {any} */ ctx, /** @type {any} */ base, /** @type {any} */ wanted, /** @type {any} */ options) {
      const nn = String(options.number).padStart(2, '0');
      const files = { [`src/features/${nn}-step.js`]: `// ${wanted.title}\n// second line\n`, [`test/${nn}-step.test.js`]: `// ${wanted.title}\n` };
      const tests = `test/${nn}-step.test.js`;
      const attempt = (/** @type {number} */ n) => ctx.step(`s${options.number}.${n}:stage`, async () => {
        state.ran.push(`${wanted.title}#${n}`);
        state.bases.push(base);
        state.options.push(options);
        const change = state.results[wanted.title] ?? {};
        const own = typeof change === 'function' ? change(n) : change;
        const record = {
          id: wanted.id, number: options.number, title: wanted.title, description: wanted.description, state: 'kept', attempts: n,
          statements: wanted.statements.map((/** @type {string} */ text, /** @type {number} */ i) => ({ id: `${wanted.id}.${i + 1}`, text, test: tests, ...(i === 1 ? { alreadyTrue: true } : {}) })),
          files: { added: Object.keys(files), changed: [] }, locks: { [tests]: createHash('sha256').update(files[tests]).digest('hex') },
          verify: GREEN, review: REVIEW, incidents: [], notes: [], problems: [], wrote: Object.keys(files).map((file) => ({ path: file, lines: 2, model: 'free/small' })), ...own,
        };
        if (record.state !== 'kept') {
          return { ...record, files: { added: [], changed: [] }, locks: undefined, verify: undefined, wrote: [], why: own.why ?? 'the order page shows nothing', lastFailedDir: '/data/work/last-failed/candle-shop',
            failures: [{ statement: `${wanted.id}.1`, title: 'the page stays empty', detail: 'expected "Thank you", got ""' }] };
        }
        for (const [file, text] of Object.entries(files)) {
          fs.mkdirSync(path.dirname(path.join(base.project.dir, file)), { recursive: true });
          fs.writeFileSync(path.join(base.project.dir, file), text);
        }
        return record;
      });
      const first = await attempt(1);
      if (first.state === 'kept' || (await options.afterFailedAttempt?.(first)) === 'stop') return first;
      return attempt(2);
    },
  };
  registerBuildKind(w.engine, steps);
  const projects = () => w.services.projects;
  return {
    ...w, state, steps,
    /** @param {any} input @param {any} [more] */
    async run(input, more = {}) {
      const run = w.engine.createRun({ kind: 'build', title: 'x', input, ...more });
      return w.engine.runToCompletion(run.id);
    },
    build: async (/** @type {any} */ input = {}) => {
      const run = w.engine.createRun({ kind: 'build', title: 'x', input: { request: REQUEST, mode: 'scratch', ...input } });
      const done = await w.engine.runToCompletion(run.id);
      return { done, run, output: /** @type {any} */ (done.output), project: projects().list()[0] };
    },
    /** Answer the open question of a run and go on. @param {string} runId @param {any} answer */
    async answer(runId, answer) {
      const [task] = w.engine.listHumanTasks({ runId, status: 'pending' });
      w.engine.answerHumanTask(task.id, answer, 'test');
      return { task, done: await w.engine.runToCompletion(runId) };
    },
    question: (/** @type {string} */ runId) => w.engine.listHumanTasks({ runId, status: 'pending' })[0],
    project: () => projects().list()[0],
  };
}

/** Everything in a folder, the history left out. @param {string} dir */
function contents(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.parentPath.includes('.git'))
    .map((e) => [path.relative(dir, path.join(e.parentPath, e.name)), fs.readFileSync(path.join(e.parentPath, e.name), 'utf8')]));
}
const FAILS = { state: 'not kept' };
const read = (/** @type {any} */ project, /** @type {string} */ file) => fs.readFileSync(path.join(project.dir, file), 'utf8');

/* ─────────────────────────── a whole build ─────────────────────────── */

test('all features kept: the project is verified, and the report says who wrote what', TIMEOUT, async (t) => {
  const w = world(t);
  const { done, output, project } = await w.build();
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual([output.status, project.status, output.growth, output.partial], ['verified', 'verified', { kept: 3, of: 3 }, undefined]);
  assert.deepEqual(w.state.ran, ['Products#1', 'Orders#1', 'Opening hours#1']);
  assert.deepEqual(w.state.options.map((/** @type {any} */ o) => o.number), [1, 2, 3]);
  // Each step knows the features before it and their locked tests.
  assert.deepEqual(w.state.bases.map((/** @type {any} */ b) => [b.kept.map((/** @type {any} */ k) => k.id).join(), Object.keys(b.locks).length]), [['', 0], ['F1', 1], ['F1,F2', 2]]);
  const { growth } = project.summary;
  assert.deepEqual(growth.features.map((/** @type {any} */ f) => [f.id, f.number, f.state, f.attempts]), [['F1', 1, 'kept', 1], ['F2', 2, 'kept', 1], ['F3', 3, 'kept', 1]]);
  assert.deepEqual(JSON.parse(read(project, 'forge.spec.json')).growth, growth);
  const report = read(project, 'FORGE_REPORT.md');
  assert.match(report, /^\*\*Verified\*\*/m);
  assert.match(report, /### F2 Orders: in the project \(1 attempt\)/);
  assert.match(report, /- F2\.1 A visitor uses Orders and sees it — tested in `test\/02-step\.test\.js`\n- F2\.2 .* \(was already true before this step\)/);
  assert.match(report, /\| free\/small \| 6 \| 6 \| 0 \| 12 \|/);
  assert.match(report, /\| The tested foundation \(delivered, no model wrote it\) \|/);
  assert.doesNotMatch(report, /Tried, not added|missing because|not tried/);
  assert.match(read(project, 'README.md'), /Built and verified by AutoForge/);
});

test('one feature not kept: verified in part, and what does not need it is still built', TIMEOUT, async (t) => {
  const w = world(t, { results: { Orders: FAILS } });
  const { output, project, run } = await w.build();
  assert.deepEqual([output.status, output.growth, project.status], ['unverified', { kept: 2, of: 3 }, 'unverified']);
  assert.match(output.partial, /a feature is missing: F2 Orders/);
  assert.deepEqual(w.state.ran, ['Products#1', 'Orders#1', 'Orders#2', 'Opening hours#1']);
  const { features, tried } = project.summary.growth;
  assert.deepEqual([features[1].state, features[1].attempts, features[1].why, features[1].number], ['missing', 2, 'the order page shows nothing', undefined]);
  assert.deepEqual([features[2].state, features[2].number], ['kept', 2], 'the number of the failed step is free again');
  assert.deepEqual([tried.length, tried[0].lastFailedDir], [1, '/data/work/last-failed/candle-shop']);
  assert.match(read(project, 'FORGE_REPORT.md'), /^\*\*Verified in part \(2 of 3 features\)\*\* — every check listed below ran and passed/m);
  assert.match(read(project, 'FORGE_REPORT.md'), /## Tried, not added[\s\S]*last-failed\/candle-shop/);
  assert.match(read(project, 'README.md'), /\*\*Verified in part \(2 of 3 features\)\. This project is not verified\*\*/);
  assert.match(read(project, 'README.md'), /## Asked for, but not in it\n\n- \*\*Orders\*\*: the order page shows nothing/);
  assert.equal(w.engine.getRun(run.id).progress.detail, 'verified in part (2 of 3 features)');
});

test('a feature that needs the missing one is skipped and says so', TIMEOUT, async (t) => {
  const spec = { ...SPEC, features: [feature(1, 'Products'), feature(2, 'Orders', ['F1']), feature(3, 'Opening hours', ['F2'])] };
  const w = world(t, { spec, results: { Orders: FAILS } });
  const { output, project } = await w.build();
  assert.deepEqual(output.growth, { kept: 1, of: 3 });
  assert.deepEqual(w.state.ran, ['Products#1', 'Orders#1', 'Orders#2'], 'nobody tried the third');
  const third = project.summary.growth.features[2];
  assert.deepEqual([third.state, third.why, third.attempts], ['skipped', 'it needs F2, which is missing', 0]);
});

test('nothing kept: not verified, with that reason and no label that sounds like a part of it works', TIMEOUT, async (t) => {
  const w = world(t, { results: { Products: FAILS, Orders: FAILS, 'Opening hours': FAILS } });
  const { output, project } = await w.build();
  assert.deepEqual([output.status, output.partial, output.growth], ['unverified', undefined, { kept: 0, of: 3 }]);
  assert.match(read(project, 'FORGE_REPORT.md'), /\*\*Not verified\*\* — every check passed, but no feature could be built\./);
  assert.doesNotMatch(read(project, 'FORGE_REPORT.md'), /Verified in part/);
});

test('without a browser features are kept, and nobody calls it verified', TIMEOUT, async (t) => {
  const w = world(t, { verify: NO_BROWSER, results: Object.fromEntries(SPEC.features.map((f) => [f.title, { verify: NO_BROWSER, pagesNotTried: true }])) });
  const { output, project } = await w.build();
  assert.deepEqual([output.status, output.growth, Boolean(output.pagesNotTried), output.partial], ['unverified', { kept: 3, of: 3 }, true, undefined]);
  assert.match(read(project, 'FORGE_REPORT.md'), /\*\*Checks passed, pages not tried in a browser\*\*/);
  assert.match(read(project, 'README.md'), /\*\*Checks passed, pages not tried in a browser\. This project is not verified\*\*/);
  // Later, on a computer that has one.
  w.state.verify = GREEN;
  const calls = w.llm.calls.length;
  const { status, output: checked } = /** @type {any} */ (await w.run({ check: { project: project.id } }));
  assert.equal(status, 'succeeded');
  assert.deepEqual([checked.status, checked.pagesNotTried, w.project().status, w.project().summary.pagesNotTried], ['verified', undefined, 'verified', undefined]);
  assert.equal(w.llm.calls.length, calls, 'a check asks no model');
  assert.match(read(project, 'README.md'), /Built and verified by AutoForge/);
});

test('without a browser and with a missing feature neither label hides the other', TIMEOUT, async (t) => {
  const untried = { verify: NO_BROWSER, pagesNotTried: true };
  const w = world(t, { verify: NO_BROWSER, results: { Products: untried, Orders: FAILS, 'Opening hours': untried } });
  const { output, project } = await w.build();
  assert.deepEqual([output.partial, Boolean(output.pagesNotTried)], [undefined, true], 'nothing is verified in part when the pages were not tried');
  assert.match(read(project, 'FORGE_REPORT.md'), /\*\*Checks passed, pages not tried in a browser\*\*[^\n]*its pages were not tried[^\n]*a feature is missing: F2 Orders/);
});

test('a check that finds a defect takes "verified" away; one that finds nothing leaves it', TIMEOUT, async (t) => {
  const w = world(t);
  const { project } = await w.build();
  await w.run({ check: { project: project.id } });
  assert.equal((await w.run({ check: { project: project.id }, gates: { release: true } })).status, 'succeeded', 'and no person is asked');
  assert.equal(w.project().status, 'verified');
  w.state.verify = RED;
  const calls = w.llm.calls.length;
  const done = await w.run({ check: { project: project.id }, gates: { release: true } });
  assert.equal(w.llm.calls.length, calls, 'no model is asked what a failed check teaches');
  assert.deepEqual([done.status, w.project().status], ['succeeded', 'unverified']);
  assert.match(w.project().summary.knownIssues.join('\n'), /F1\.1 a visitor sees the products/);
  assert.equal(w.project().summary.growth.features.length, 3);
});

test('a foundation that fails its own checks ends the build before any feature', TIMEOUT, async (t) => {
  const w = world(t, { verify: RED });
  const { done } = await w.build();
  assert.equal(done.status, 'failed');
  assert.match(done.error?.message ?? '', /foundation of this project does not pass its own checks[\s\S]*F1\.1 a visitor sees the products/);
  assert.deepEqual(w.state.ran, []);
});

test('an open serious finding of a step keeps the project from being verified, also after the next step', TIMEOUT, async (t) => {
  const issue = { severity: 'high', file: 'src/features/01-step.js', title: 'Orders are lost', detail: 'x', suggestion: 'y', confirmed: true, end: 'open' };
  const w = world(t, { results: { Products: { review: { ...REVIEW, issues: [issue] } } } });
  const { output, project } = await w.build();
  assert.deepEqual([output.status, output.partial], ['unverified', undefined]);
  assert.match(read(project, 'README.md'), /a serious defect that was not resolved: Orders are lost/);
  w.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: [WISH] }));
  await w.run({ step: { project: project.id, wish: 'Customers track orders', yes: true } });
  assert.equal(w.project().summary.growth.features.length, 4);
  assert.equal(w.project().status, 'unverified');
});

test('code that no review has seen is said, also when later steps were reviewed', TIMEOUT, async (t) => {
  const away = { ...REVIEW, abstained: true, reason: 'no reviewing model could be reached' };
  const w = world(t, { results: { Orders: { review: away } } });
  const { output } = await w.build();
  assert.equal(output.status, 'verified');
  assert.match(output.notReviewed, /has not seen `src\/features\/02-step\.js` \(no reviewing model could be reached\)/);
  assert.deepEqual(w.project().summary.reviewGap, { files: 1, of: 3 });
});

/* ─────────────────────────── wishes of the request ─────────────────────────── */

test('a wish that the specification dropped is asked for once more, and what stays missing is listed', TIMEOUT, async (t) => {
  const real = { quote: 'customers get  a message\non WhatsApp', why: 'Nobody gets a message.' };
  const invented = { quote: 'customers pay with PayPal', why: 'There is no payment.' };
  const w = world(t, { coverage: [[real, invented], [real, invented]] });
  const { output, project } = await w.build();
  assert.deepEqual([output.status, output.growth], ['unverified', { kept: 3, of: 3 }]);
  assert.deepEqual(project.summary.growth.unmet, [{ quote: 'customers get a message on WhatsApp', why: 'Nobody gets a message.' }]);
  const specs = w.llm.calls.filter((c) => c.purpose === 'build.spec');
  assert.equal(specs.length, 2, 'one rewrite, not more');
  assert.deepEqual(specs.map((c) => /"node-web"/.test(c.messages[1].content)), [true, false], 'the stack is decided');
  assert.match(specs[1].messages.at(-1)?.content ?? '', /"customers get a message on WhatsApp": Nobody gets a message\./);
  assert.equal(w.llm.calls.filter((c) => c.purpose === 'build.coverage').length, 2);
  for (const file of ['FORGE_REPORT.md', 'README.md', 'forge.spec.json']) assert.doesNotMatch(read(project, file), /PayPal/);
  assert.match(read(project, 'FORGE_REPORT.md'), /\*\*Verified in part \(3 of 3 features\)\*\*[^\n]*a wish of the request is in no feature: "customers get a message on WhatsApp"/);
  assert.match(read(project, 'FORGE_REPORT.md'), /## Wishes of the request that are in no feature/);
});

test('a complete specification is written once, and one that is complete after the rewrite is verified', TIMEOUT, async (t) => {
  const complete = world(t);
  await complete.build();
  assert.equal(complete.llm.calls.filter((c) => c.purpose === 'build.spec').length, 1);
  const repaired = world(t, { coverage: [[{ quote: 'the owner sees all orders', why: 'x' }], []] });
  const { output, project } = await repaired.build();
  assert.deepEqual([output.status, project.summary.growth.unmet], ['verified', []]);
});

test('when nobody could compare the request, the project is not called reviewed', TIMEOUT, async (t) => {
  const w = world(t);
  w.llm.reset();
  w.llm.on({ purpose: 'build.spec' }, () => JSON.stringify(SPEC));
  w.llm.fail({ purpose: 'build.coverage' }, new LlmInvalidOutputError('no JSON'));
  const { output, project } = await w.build();
  assert.equal(output.status, 'verified');
  assert.match(output.notReviewed, /nobody has compared the request with the features/);
  assert.match(read(project, 'FORGE_REPORT.md'), /\*\*Checks passed, not reviewed\*\*/);
});

/* ─────────────────────────── resume ─────────────────────────── */

test('a run that stops between two steps goes on without repeating one', TIMEOUT, async (t) => {
  let stop = true;
  const w = world(t);
  const { runStep } = w.steps;
  w.steps.runStep = async (/** @type {any} */ ctx, /** @type {any} */ base, /** @type {any} */ wanted, /** @type {any} */ options) => {
    if (wanted.id === 'F2') assert.deepEqual(w.project().summary.growth.features.map((/** @type {any} */ f) => f.state), ['kept', 'missing', 'missing'], 'stored after every step');
    if (wanted.id === 'F2') await ctx.step('s2.1:quota', () => { if (stop) { stop = false; throw new LlmUnavailableError('used up', { retryAt: Date.now() - 1 }); } return true; });
    return runStep(ctx, base, wanted, options);
  };
  w.state.results = { 'Opening hours': FAILS };
  const { done, output, project, run } = await w.build();
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual(w.engine.listSteps(run.id).filter((s) => s.key.startsWith('growth:')).map((s) => s.key), ['growth:F1', 'growth:F2', 'growth:F3']);
  assert.equal(stop, false);
  assert.ok(done.attempt >= 2, 'the run was entered again');
  assert.deepEqual(w.state.ran, ['Products#1', 'Orders#1', 'Opening hours#1', 'Opening hours#2']);
  assert.equal(w.state.checks, 1);
  assert.deepEqual([output.growth, project.summary.growth.tried.length], [{ kept: 2, of: 3 }, 1]);
});

/* ─────────────────────────── forge step ─────────────────────────── */

const WISH = { title: 'Order tracking', description: 'A customer looks up an order with its code.', statements: ['A visitor types the code and sees the status', 'A visitor with a wrong code reads that there is no such order'] };
const LATER = { title: 'Order export', description: 'The owner downloads all orders.', statements: ['The owner downloads a file with all orders'] };

/** A project with three features, and a model that understands a wish. @param {import('node:test').TestContext} t @param {any} [options] */
async function grown(t, options = {}) {
  const w = world(t, options);
  const { project } = await w.build();
  w.state.ran.length = 0;
  w.state.bases.length = 0;
  w.llm.on({ purpose: 'build.wish', match: /The owner read your answer/ }, () => JSON.stringify({ features: [{ ...WISH, title: 'Tracking by phone' }] }));
  w.llm.on({ purpose: 'build.wish', match: /<request>\nOrder export/ }, () => JSON.stringify({ features: [LATER] }));
  w.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: options.wish ?? [WISH] }));
  return { ...w, id: project.id, before: contents(project.dir), row: w.project(), step: (/** @type {any} */ more = {}) => w.run({ step: { project: project.id, wish: 'Customers track their orders', ...more } }) };
}

test('a step: the person says yes, it is built and kept, and the project stays verified', TIMEOUT, async (t) => {
  const w = await grown(t, { wish: [WISH, LATER] });
  const waiting = await w.step();
  assert.equal(waiting.status, 'waiting_human');
  const task = w.question(waiting.id);
  assert.deepEqual([task.stepKey, task.kind, task.title], ['step:statements', 'approval', 'Add this to Candle shop?']);
  assert.match(task.body, /1\. A visitor types the code and sees the status\n2\. A visitor with a wrong code/);
  assert.match(task.body, /too large for one step[\s\S]*- Order export/);
  assert.deepEqual(w.state.ran, [], 'nothing is built before the answer');
  const { done } = await w.answer(waiting.id, { approved: true });
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const output = /** @type {any} */ (done.output);
  assert.deepEqual([output.status, output.growth, output.steps[0].id, output.steps[0].state], ['verified', { kept: 4, of: 4 }, 'F4', 'kept']);
  const { growth, spec, knownIssues } = w.project().summary;
  assert.deepEqual([growth.features[3].id, growth.features[3].number, growth.suggestions.map((/** @type {any} */ s) => s.title)], ['F4', 4, ['Order export']]);
  assert.deepEqual([Object.keys(growth.locks).length, spec.features.length, knownIssues], [4, 4, []]);
  assert.match(read(w.row, 'FORGE_REPORT.md'), /### F4 Order tracking: in the project[\s\S]*## Suggestions[\s\S]*Order export/);
  assert.match(w.llm.calls.find((c) => c.purpose === 'build.wish')?.messages[1].content ?? '', /F2 Orders:[\s\S]*F2\.1 A visitor uses Orders/);
  // A suggestion that is built is one no longer.
  await w.step({ wish: 'Order export', yes: true });
  assert.deepEqual([w.project().summary.growth.suggestions, w.project().summary.growth.features.at(-1).title], [[], 'Order export']);
});

test('a correction is applied once and asked again', TIMEOUT, async (t) => {
  const w = await grown(t);
  const waiting = await w.step();
  const second = await w.answer(waiting.id, { approved: false, comment: 'By phone number, not by code' });
  const task = w.question(second.done.id);
  assert.equal(task.stepKey, 'step:statements:2');
  assert.match(task.body, /\*\*Tracking by phone\*\*/);
  assert.match(w.llm.calls.at(-1)?.messages[1].content ?? '', /Order tracking[\s\S]*The owner read your answer in <old_version> and says: By phone number, not by code/);
  const { done } = await w.answer(second.done.id, { approved: true });
  assert.deepEqual([/** @type {any} */ (done.output).steps[0].title, w.state.ran], ['Tracking by phone', ['Tracking by phone#1']]);
});

test('no, at once or after the correction, changes nothing', TIMEOUT, async (t) => {
  const w = await grown(t);
  const first = await w.answer((await w.step()).id, { approved: false });
  const again = await w.answer((await w.step()).id, { approved: false, comment: 'Other words' });
  const second = await w.answer(again.done.id, { approved: false, comment: 'still not right' });
  for (const { done } of [first, second]) {
    assert.equal(done.status, 'succeeded');
    assert.deepEqual([/** @type {any} */ (done.output).steps[0].state, /** @type {any} */ (done.output).steps[0].why], ['not kept', 'not added, you said no']);
  }
  assert.deepEqual([w.state.ran, contents(w.row.dir), w.project()], [[], w.before, w.row]);
});

test('after a failed attempt: "try again" can still be kept, "stop" ends it', TIMEOUT, async (t) => {
  const w = await grown(t);
  w.state.results = { 'Order tracking': (/** @type {number} */ n) => (n === 1 ? FAILS : {}) };
  const asked = await w.answer((await w.step()).id, { approved: true });
  const task = w.question(asked.done.id);
  assert.deepEqual([task.stepKey, task.kind, task.options?.map((o) => o.value)], ['step:after-failure', 'choice', ['again', 'stop']]);
  assert.match(task.body, /F4\.1 A visitor types the code and sees the status[\s\S]*the page stays empty[\s\S]*expected "Thank you", got ""[\s\S]*last-failed\/candle-shop/);
  const { done } = await w.answer(asked.done.id, { value: 'again' });
  assert.deepEqual([/** @type {any} */ (done.output).steps[0].state, w.state.ran], ['kept', ['Order tracking#1', 'Order tracking#2']]);

  const other = await grown(t);
  other.state.results = { 'Order tracking': FAILS };
  const open = await other.answer((await other.step()).id, { approved: true });
  const stopped = await other.answer(open.done.id, { value: 'stop' });
  assert.deepEqual([/** @type {any} */ (stopped.done.output).steps[0].state, other.state.ran], ['not kept', ['Order tracking#1']]);
});

test('a step that is not kept changes nothing but the list of what was tried', TIMEOUT, async (t) => {
  const w = await grown(t);
  w.state.results = { 'Order tracking': FAILS };
  const done = await w.step({ yes: true });
  assert.equal(done.status, 'succeeded');
  const output = /** @type {any} */ (done.output);
  assert.deepEqual([output.status, output.steps[0].why, output.steps[0].lastFailedDir], ['verified', 'the order page shows nothing', '/data/work/last-failed/candle-shop']);
  assert.deepEqual(w.state.ran, ['Order tracking#1', 'Order tracking#2'], 'nobody was asked');
  const { growth, ...rest } = w.project().summary;
  const { growth: oldGrowth, ...oldRest } = w.row.summary;
  assert.deepEqual([rest, w.project().status], [oldRest, 'verified']);
  assert.deepEqual({ ...growth, tried: [] }, oldGrowth);
  assert.deepEqual([growth.tried.length, growth.tried[0].wish, growth.tried[0].title], [1, 'Customers track their orders', 'Order tracking']);
  assert.deepEqual(contents(w.row.dir), w.before);
});

test('--missing builds what is missing, in order, without asking for statements', TIMEOUT, async (t) => {
  const spec = { ...SPEC, features: [feature(1, 'Products'), feature(2, 'Orders', ['F1']), feature(3, 'Opening hours', ['F2'])] };
  const w = await grown(t, { spec, results: { Orders: FAILS } });
  const failed = await w.run({ step: { project: w.id, missing: true, yes: true } });
  assert.deepEqual(/** @type {any} */ (failed.output).steps.map((/** @type {any} */ s) => [s.title, s.state]), [['Orders', 'not kept'], ['Opening hours', 'not kept']]);
  assert.deepEqual([w.project().status, w.project().summary.growth.features], ['unverified', w.row.summary.growth.features]);
  w.state.results = {};
  w.state.ran.length = 0;
  const done = await w.run({ step: { project: w.id, missing: true } });
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual([w.state.ran, w.project().status, /** @type {any} */ (done.output).growth], [['Orders#1', 'Opening hours#1'], 'verified', { kept: 3, of: 3 }]);
  assert.deepEqual(w.project().summary.growth.features.map((/** @type {any} */ f) => f.id), ['F1', 'F2', 'F3']);
  assert.equal(w.llm.calls.some((c) => c.purpose === 'build.wish'), false);
  const nothing = await w.run({ step: { project: w.id, missing: true } });
  assert.match(nothing.error?.message ?? '', /Nothing is missing in "Candle shop"/);
});

test('a kept step does not make a project verified while something else is missing', TIMEOUT, async (t) => {
  const w = await grown(t, { results: { Orders: FAILS } });
  await w.step({ yes: true });
  assert.equal(w.project().status, 'unverified');
  assert.match(w.project().summary.partial, /F2 Orders/);
  assert.equal(w.project().summary.growth.features.filter((/** @type {any} */ f) => f.state === 'kept').length, 3);
});

test('a wish of the request that is added later is missing no longer', TIMEOUT, async (t) => {
  const missing = [{ quote: 'customers get a message on WhatsApp', why: 'x' }];
  const w = await grown(t, { coverage: [missing, missing] });
  assert.equal(w.row.status, 'unverified');
  await w.step({ yes: true });
  assert.equal(w.project().status, 'unverified', 'another step does not answer it');
  await w.step({ yes: true, wish: 'Customers get a message on WhatsApp when the order is ready' });
  assert.deepEqual([w.project().status, w.project().summary.growth.unmet], ['verified', []]);
});

test('a step is refused on a project that fails its checks, and nothing changes', TIMEOUT, async (t) => {
  const w = await grown(t);
  w.state.verify = RED;
  const done = await w.step({ yes: true });
  assert.equal(done.status, 'failed');
  assert.match(done.error?.message ?? '', /Nothing was added to "Candle shop"[\s\S]*F1\.1 a visitor sees the products/);
  assert.deepEqual([w.state.ran, contents(w.row.dir), w.project()], [[], w.before, w.row]);
  assert.equal(w.llm.calls.some((c) => c.purpose === 'build.wish'), false, 'no model was asked');
});

test('a step is refused on a project that was built at once, on a damaged one and on one that is gone', TIMEOUT, async (t) => {
  const w = await grown(t);
  const { growth, ...rest } = w.row.summary;
  w.services.projects.update(w.id, { summary: rest });
  assert.equal((await w.step()).error?.message, BUILT_IN_ONE_PIECE);
  assert.equal((await w.run({ check: { project: w.id } })).error?.message, BUILT_IN_ONE_PIECE);
  w.services.projects.update(w.id, { summary: { ...rest, growth: { ...growth, locks: { '../x': 'y' } } } });
  assert.match((await w.step()).error?.message ?? '', /is damaged \(a locked test is not in the folder test: \.\.\/x\)/);
  assert.match((await w.run({ step: { project: 'prj_none', wish: 'Something' } })).error?.message ?? '', /Not found: project prj_none/);
  assert.match((await w.run({ step: { project: w.id } })).error?.message ?? '', /needs a "wish"/);
  assert.deepEqual(w.state.ran, []);
});

test('a step is refused while another run works on the project, and not because of a finished one', TIMEOUT, async (t) => {
  const w = await grown(t);
  const first = await w.step();
  assert.equal(first.status, 'waiting_human');
  const second = await w.step({ yes: true });
  assert.equal(second.status, 'failed');
  assert.deepEqual([second.error?.code, second.error?.details.runId], ['E_CONFLICT', first.id]);
  await w.answer(first.id, { approved: false });
  assert.equal((await w.step({ yes: true })).status, 'succeeded');
});

test('a key that a person writes into a wish is masked in every file of the project, and they are told what to do with it', TIMEOUT, async (t) => {
  const key = 'sk-proj-Zx81KqLm20Vt77RbYw4PnE';
  const w = await grown(t, { wish: [{ ...WISH, description: `Messages are sent with the key ${key} to the customer.` }] });
  assert.deepEqual(w.row.summary.todo, []);
  await w.step({ yes: true, wish: `Send a message with the key ${key}` });
  assert.equal(w.project().summary.growth.features.length, 4);
  assert.deepEqual(w.state.bases[0].credentials, [key], 'the engine looks for it in the code');
  for (const [file, text] of Object.entries(contents(w.row.dir))) assert.equal(text.includes(key), false, file);
  assert.match(w.project().summary.todo.join(), /contains a password or key/);
});

/* ─────────────────────────── with the real engine ─────────────────────────── */

test('with the real step engine: a build, a person\'s step and a check, and nothing is left to commit', TIMEOUT, async (t) => {
  const w = setup(t, { starters: true });
  const asked = (/** @type {any} */ f) => ({ ...f, acceptance: f.statements, statements: undefined });
  w.llm.on({ purpose: 'build.spec' }, () => JSON.stringify({ ...SPEC, features: [asked(PRODUCTS)] }));
  w.llm.on({ purpose: 'build.coverage' }, () => '{"missing": []}');
  w.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: [{ title: ORDERS.title, description: ORDERS.description, statements: ORDERS.statements }] }));
  scriptSteps(w.llm);
  const go = async (/** @type {any} */ input) => {
    const done = await w.engine.runToCompletion(w.engine.createRun({ kind: 'build', title: 'x', input }).id);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
    return /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  };
  const built = await go({ request: 'A shop for candles.', mode: 'scratch' });
  assert.deepEqual([built.status, built.growth], ['verified', { kept: 1, of: 1 }], JSON.stringify(w.services.projects.get(built.projectId).summary.knownIssues));
  const stepped = await go({ step: { project: built.projectId, wish: 'Visitors order a product', yes: true } });
  assert.deepEqual([stepped.status, stepped.growth, stepped.steps?.[0].state], ['verified', { kept: 2, of: 2 }, 'kept'], stepped.steps?.[0].why);
  const project = w.services.projects.get(built.projectId);
  assert.deepEqual(project.summary.growth.features[1].files.added, ['src/features/02-orders.js', 'test/02-orders.test.js']);
  assert.equal(Object.keys(project.summary.growth.locks).length, 2);
  if (which('git')) assert.equal((await runCommand({ cmd: 'git', args: ['status', '--porcelain'], cwd: project.dir })).stdout.trim(), '');
  assert.equal((await go({ check: { project: project.id } })).status, 'verified');
  const calls = w.llm.calls.length;
  await assert.rejects(go({ step: { project: project.id, missing: true } }), /Nothing is missing/);
  assert.equal(w.llm.calls.length, calls);
});

/* ─────────────────────────── other stacks ─────────────────────────── */

/**
 * Digests of every request of a build on a stack without "staged", recorded before builds in steps existed. Whoever
 * changes a prompt of such builds on purpose records them again: the test prints the new ones.
 */
const BEFORE = { 'built-in stacks': 'b564e9a5b6401fe1', 'with a starter that is not staged': 'ed0b0f8a0c780921' };

test('a build on a stack without "staged" sends the requests that it sent before', TIMEOUT, async (t) => {
  /** @type {Record<string, string>} */
  const now = {};
  for (const [name, starters] of /** @type {const} */ ([['built-in stacks', false], ['with a starter that is not staged', true]])) {
    const w = setup(t, { starters });
    fs.rmSync(path.join(w.root, 'starters', 'tiny-grow'), { recursive: true, force: true });
    script(w.llm);
    const run = w.engine.createRun({ kind: 'build', title: 'x', input: { request: 'A click counter for my desk.', mode: 'scratch' } });
    assert.equal((await w.engine.runToCompletion(run.id)).status, 'succeeded');
    const requests = w.llm.calls.map(({ role, purpose, messages, cacheSalt }) => ({ role, purpose, messages, salt: cacheSalt?.replace(/^run_\w+/, 'run') }));
    now[name] = createHash('sha256').update(JSON.stringify(requests)).digest('hex').slice(0, 16);
  }
  assert.deepEqual(now, BEFORE);
});

test('when a stack in steps could be chosen but is not, only the request for the specification names it', TIMEOUT, async (t) => {
  const w = setup(t, { starters: true });
  script(w.llm);
  const run = w.engine.createRun({ kind: 'build', title: 'x', input: { request: 'A click counter for my desk.', mode: 'scratch' } });
  const done = await w.engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded');
  const naming = w.llm.calls.filter((call) => /tiny-grow|"needs"/.test(JSON.stringify(call.messages))).map((call) => call.purpose);
  assert.deepEqual(naming, ['build.spec']);
  assert.equal(w.llm.calls.some((call) => call.purpose === 'build.coverage'), false);
  assert.equal(/** @type {any} */ (done.output).growth, undefined);
});
