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
import { settlePending } from '../../src/builder/growth-store.js';
import { registerBuildKind } from '../../src/builder/pipeline.js';
import { digestTree } from '../../src/builder/steps/workcopy.js';
import { runCommand, which } from '../../src/core/proc.js';
import { LlmInvalidOutputError, LlmUnavailableError } from '../../src/core/errors.js';
import { script, setup } from './build-fixtures.js';
import { HEAD, ORDERS, PRODUCTS, planned, script as scriptSteps, writes } from './steps-fixtures.js';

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
  const state = { results, verify, ran: [], bases: [], checks: 0, options: [], files: {} };
  /** @type {any} */
  const steps = {
    async checkProject() {
      state.checks++;
      return state.verify;
    },
    async runStep(/** @type {any} */ ctx, /** @type {any} */ base, /** @type {any} */ wanted, /** @type {any} */ options) {
      const nn = String(options.number).padStart(2, '0');
      const files = { [`src/features/${nn}-step.js`]: `// ${wanted.title}\n// second line\n`, [`test/${nn}-step.test.js`]: `// ${wanted.title}\n`, ...state.files };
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
        // As the real engine does it: what the checks have accepted is announced, not read from the folder later.
        options.promotion.announce({ name: `s${options.number}.${n}`, record, opened: {}, accepted: await digestTree(base.project.dir), judged: {} });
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

test('a README that a person has changed is never written over, and the person is told; an untouched one is written anew', TIMEOUT, async (t) => {
  // From the second confirmation: a check wrote its own text over what a person had put there, without a word.
  const w = world(t);
  const { project } = await w.build();
  const file = path.join(project.dir, 'README.md');
  // Untouched: the next check writes it anew.
  const first = read(project, 'README.md');
  await w.run({ check: { project: project.id } });
  assert.match(read(project, 'README.md'), /Built and verified by AutoForge/);
  // The person adds how the site is deployed.
  const theirs = `${first}\n## How we deploy\n\nOn Fridays, by hand.\n`;
  fs.writeFileSync(file, theirs);
  const { status, output } = /** @type {any} */ (await w.run({ check: { project: project.id } }));
  assert.equal(status, 'succeeded');
  assert.equal(read(project, 'README.md'), theirs, 'not one character is changed');
  assert.match(read(project, 'FORGE_REPORT.md'), /README\.md was changed by hand, so AutoForge left it as it is/);
  assert.equal(output.status, 'verified', 'a README of their own takes nothing from the project');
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
  assert.doesNotMatch(read(project, 'README.md'), /PayPal/);
  assert.doesNotMatch(JSON.stringify([project.summary.knownIssues, project.summary.partial]), /PayPal/, 'what may be invented keeps nothing from being verified');
  assert.match(read(project, 'FORGE_REPORT.md'), /## Wishes of the request that are in no feature\n\n- "customers get a message on WhatsApp"[^\n]*\n\n## Could not be compared with the request\n\n[^\n]*They count for nothing[^\n]*\n\n- "customers pay with PayPal"\n/);
  assert.match(read(project, 'FORGE_REPORT.md'), /\*\*Verified in part \(3 of 3 features\)\*\*[^\n]*a wish of the request is in no feature: "customers get a message on WhatsApp"/);
  assert.match(read(project, 'FORGE_REPORT.md'), /## Wishes of the request that are in no feature/);
});

test('what the tests of the foundation could not try is with the kept step and once in the report, and decides nothing', TIMEOUT, async (t) => {
  const note = 'src/features/04-step.js: the table "orders" was tried only without a row';
  const told = { ...GREEN, notes: [note], told: [note] };
  const w = world(t);
  const { project } = await w.build();
  w.state.results['Phone'] = { verify: told, notes: [note] };
  w.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: [{ title: 'Phone', description: 'The owner sees the phone number.', statements: ['A visitor leaves a phone number and the owner sees it'] }] }));
  const { output } = await w.run({ step: { project: project.id, wish: 'phone numbers', yes: true } });
  assert.deepEqual([output.status, output.steps[0].state, output.steps[0].notes], ['verified', 'kept', [note]]);
  assert.equal(read(project, 'FORGE_REPORT.md').split(note).length - 1, 1);
  // Without a note there is no field and no line.
  w.state.results['Phone'] = {};
  const quiet = await w.run({ step: { project: project.id, wish: 'phone numbers', yes: true } });
  assert.equal('notes' in quiet.output.steps[0], false);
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
    assert.equal(/** @type {any} */ (done.output).steps[0].declined, true);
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

const WHATSAPP = 'customers get a message on WhatsApp';
const DROPPED = [{ quote: WHATSAPP, why: 'x' }];

test('a missing wish of the request goes away with a step that was started for it, and not with one that mentions it', TIMEOUT, async (t) => {
  const w = await grown(t, { coverage: [DROPPED, DROPPED] });
  assert.equal(w.row.status, 'unverified');
  const unmet = () => w.project().summary.growth.unmet.map((/** @type {any} */ one) => one.quote);
  for (const wish of ['Customers track their orders, and customers get a message on WhatsApp', `Not this: ${WHATSAPP}`]) await w.step({ yes: true, wish });
  assert.deepEqual([w.project().status, unmet(), w.project().summary.growth.features.length], ['unverified', [WHATSAPP], 5]);
  w.state.results = { 'Order tracking': FAILS };
  await w.step({ yes: true, wish: undefined, unmet: 0 });
  assert.deepEqual(unmet(), [WHATSAPP], 'a step that is not kept answers nothing');
  w.state.results = {};
  const wrong = await w.step({ yes: true, wish: 'other words', unmet: 0 });
  assert.match(wrong.error?.message ?? '', /this one is not in its place any more/);
  assert.match((await w.step({ yes: true, wish: undefined, unmet: 1 })).error?.message ?? '', /not in its place/);
  await w.step({ yes: true, wish: undefined, unmet: 0 });
  assert.deepEqual([w.project().status, unmet(), w.project().summary.growth.features.at(-1).wish], ['verified', [], WHATSAPP]);
  assert.match(w.llm.calls.findLast((c) => c.purpose === 'build.wish')?.messages[1].content ?? '', new RegExp(`<request>\\n${WHATSAPP}\\n</request>`));
});

test('a wish that was cut or corrected stays on the list, with the step that was kept for it, and the person is told', TIMEOUT, async (t) => {
  const six = { ...WISH, statements: [1, 2, 3, 4, 5].map((n) => `A customer does thing number ${n}`).concat('A customer gets a message on WhatsApp') };
  /** @type {Array<[string, any[], boolean, RegExp]>} */
  const cases = [
    ['cut into two', [WISH, LATER], false, /it was cut into 2 features and only the first was built/],
    ['too many statements', [six], false, /2 of its statements were left out/],
    ['corrected', [WISH], true, /you corrected what is built/],
  ];
  for (const [name, wish, corrected, why] of cases) {
    const w = await grown(t, { coverage: [DROPPED, DROPPED], wish });
    let { id } = await w.step({ wish: undefined, unmet: 0 });
    if (corrected) assert.doesNotMatch(w.question(id).body, /stays on the list/, 'nothing is cut yet');
    if (corrected) ({ done: { id } } = await w.answer(id, { approved: true, comment: 'Leave WhatsApp out' }));
    assert.match(w.question(id).body, why, name);
    if (wish[0] === six) assert.match(w.question(id).body, /not built and not kept anywhere else:\n\n- A customer does thing number 5\n- A customer gets a message on WhatsApp/);
    const output = /** @type {any} */ ((await w.answer(id, { approved: true })).done.output);
    const { growth, partial } = w.project().summary;
    assert.deepEqual([w.project().status, growth.unmet.length, output.steps[0].wishStays.quote], ['unverified', 1, WHATSAPP], name);
    assert.match(output.steps[0].wishStays.why, why);
    assert.match(growth.unmet[0].why, /^x\. A step for it was kept: F4 .*; if that covers it, take it off the list$/);
    assert.match(partial, /customers get a message on WhatsApp/);
    assert.match(read(w.row, 'FORGE_REPORT.md'), /A step for it was kept: F4 /);
    for (const { cut } of growth.suggestions) assert.equal(cut, undefined);
  }
  // With --yes nobody is asked, and it stays all the same. The other side is the test above: a whole wish leaves the list.
  const w = await grown(t, { coverage: [DROPPED, DROPPED], wish: [WISH, LATER] });
  for (let n = 0; n < 2; n++) await w.step({ yes: true, wish: undefined, unmet: 0 });
  assert.equal(w.project().summary.growth.unmet[0].why, 'x. A step for it was kept: F4 Order tracking. A step for it was kept: F5 Order tracking; if that covers it, take it off the list');
});

test('a person takes a missing wish off the list: the other stays, and the state of the project is brought up to date', TIMEOUT, async (t) => {
  const two = [...DROPPED, { quote: 'the owner sees all orders', why: 'y' }];
  const w = await grown(t, { coverage: [two, two] });
  const first = /** @type {any} */ (await w.run({ strike: { project: w.id, unmet: 0, quote: WHATSAPP } }));
  assert.deepEqual([first.output.struck, first.output.status, w.project().summary.growth.unmet.length], [{ quote: WHATSAPP }, 'unverified', 1]);
  assert.match((await w.run({ strike: { project: w.id, unmet: 0, quote: WHATSAPP } })).error?.message ?? '', /not in its place/);
  const calls = w.llm.calls.length;
  assert.equal(/** @type {any} */ ((await w.run({ strike: { project: w.id, unmet: 0 } })).output).status, 'verified');
  assert.deepEqual([w.project().status, w.project().summary.growth.unmet, w.llm.calls.length], ['verified', [], calls]);
});

test('what the first comparison found stays when the second gets no answer, and goes when it answers', TIMEOUT, async (t) => {
  const w = world(t);
  w.llm.reset();
  w.llm.on({ purpose: 'build.spec' }, () => JSON.stringify(SPEC));
  w.llm.on({ purpose: 'build.learn' }, () => '{"lessons": []}');
  w.llm.on({ purpose: 'build.coverage' }, () => JSON.stringify({ missing: [{ quote: 'Customers GET a message on WhatsApp', why: 'x' }] }), 1);
  w.llm.on({ purpose: 'build.coverage' }, () => { throw new LlmInvalidOutputError('no JSON'); });
  const { output, project } = await w.build();
  assert.deepEqual([output.status, project.summary.growth.unmet], ['unverified', DROPPED], 'in the words of the request');
  assert.match(output.notReviewed, /nobody has compared the request/);
  assert.match(read(project, 'FORGE_REPORT.md'), /customers get a message on WhatsApp/);
  // The other side, a second answer that finds nothing missing, is the test "one that is complete after the rewrite".
});

/* ─────────────────────────── a run and the state of the project it was started on ─────────────────────────── */

test('a run that is tried again after another step was kept ends, and what was kept stays', TIMEOUT, async (t) => {
  const w = await grown(t);
  const old = await w.step({ wish: 'Customers rate the shop' });
  assert.equal(old.status, 'waiting_human');
  w.engine.cancelRun(old.id);
  assert.equal((await w.step({ yes: true })).status, 'succeeded');
  const before = [w.project(), contents(w.row.dir)];
  w.engine.retryRun(old.id);
  const done = await w.engine.runToCompletion(old.id);
  assert.deepEqual([done.status, done.error?.code, done.error?.message], ['failed', 'E_PROJECT_CHANGED', 'The project has changed since this step was started. Start it again as a new step.']);
  assert.deepEqual([w.project(), contents(w.row.dir)], before);
});

test('a run that is tried again goes on when nothing was kept meanwhile, and keeps what others have written', TIMEOUT, async (t) => {
  const w = await grown(t, { coverage: [DROPPED, DROPPED] });
  const old = await w.step();
  w.engine.cancelRun(old.id);
  w.state.results = { 'Order export': FAILS };
  await w.step({ yes: true, wish: 'Order export' });
  assert.equal((await w.run({ strike: { project: w.id, unmet: 0 } })).status, 'succeeded');
  w.engine.retryRun(old.id);
  await w.engine.runToCompletion(old.id);
  const { done } = await w.answer(old.id, { approved: true });
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const { growth } = w.project().summary;
  assert.deepEqual([growth.features.length, growth.tried.map((/** @type {any} */ one) => one.title), growth.unmet, w.project().status], [4, ['Order export'], [], 'verified']);
});

test('a run goes on after its own kept features, also when it failed between two of them', TIMEOUT, async (t) => {
  const w = await grown(t, { results: { Orders: FAILS, 'Opening hours': FAILS } });
  w.state.results = {};
  const { runStep } = w.steps;
  let broken = true;
  w.steps.runStep = async (/** @type {any} */ ctx, /** @type {any} */ base, /** @type {any} */ wanted, /** @type {any} */ options) => {
    if (wanted.id === 'F3' && broken) throw new Error('the computer has no memory left');
    return runStep(ctx, base, wanted, options);
  };
  const run = await w.run({ step: { project: w.id, missing: true } });
  assert.deepEqual([run.status, w.project().summary.growth.version], ['failed', 2]);
  broken = false;
  w.engine.retryRun(run.id);
  const done = await w.engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual([w.project().status, w.project().summary.growth.version, w.state.ran], ['verified', 3, ['Orders#1', 'Opening hours#1']]);
});

test('a whole build that failed is not continued after somebody has added to its project', TIMEOUT, async (t) => {
  const w = world(t);
  const { runStep } = w.steps;
  let broken = true;
  w.steps.runStep = async (/** @type {any} */ ctx, /** @type {any} */ base, /** @type {any} */ wanted, /** @type {any} */ options) => {
    if (wanted.id === 'F2' && broken) throw new Error('the computer has no memory left');
    return runStep(ctx, base, wanted, options);
  };
  const { run } = await w.build();
  broken = false;
  assert.equal((await w.run({ step: { project: w.project().id, missing: true } })).status, 'succeeded');
  const before = [w.project(), contents(w.project().dir)];
  assert.equal(w.project().status, 'verified');
  w.engine.retryRun(run.id);
  assert.equal((await w.engine.runToCompletion(run.id)).error?.code, 'E_PROJECT_CHANGED');
  assert.deepEqual([w.project(), contents(w.project().dir)], before);
});

test('a refusal is not remembered: after a repair the same run is checked anew, and a green check is not repeated', TIMEOUT, async (t) => {
  const w = await grown(t);
  w.state.verify = RED;
  const run = await w.step();
  assert.equal(run.error?.code, 'E_NOT_GREEN');
  const checks = w.state.checks;
  w.engine.retryRun(run.id);
  assert.equal((await w.engine.runToCompletion(run.id)).error?.code, 'E_NOT_GREEN');
  assert.equal(w.state.checks, checks + 1);
  w.state.verify = GREEN;
  w.engine.retryRun(run.id);
  assert.equal((await w.engine.runToCompletion(run.id)).status, 'waiting_human');
  await w.answer(run.id, { approved: true });
  assert.deepEqual([w.state.checks, w.project().summary.growth.features.length], [checks + 2, 4], 'the answer did not repeat it');

  const f = world(t, { verify: RED });
  const { run: build } = await f.build();
  f.state.verify = GREEN;
  f.engine.retryRun(build.id);
  assert.equal((await f.engine.runToCompletion(build.id)).status, 'succeeded');
});

/** A run that fails when it writes its report: the step is in by then. @param {any} w @param {any} input */
async function failsAtTheEnd(w, input) {
  const place = path.join(w.row.dir, 'README.md');
  const step = { ...w.steps };
  const runStep = async (/** @type {any[]} */ ...args) => { const record = await step.runStep(...args); block(); return record; };
  const block = () => { fs.rmSync(place); fs.mkdirSync(place); };
  if (input.check) block();
  else w.steps.runStep = runStep;
  const run = await w.run(input);
  w.steps.runStep = step.runStep;
  assert.equal(run.status, 'failed');
  fs.rmdirSync(place);
  return async () => { w.engine.retryRun(run.id); return /** @type {any} */ (await w.engine.runToCompletion(run.id)); };
}

test('a run that is entered again checks the project as it is now, and its status follows that', TIMEOUT, async (t) => {
  for (const kind of ['step', 'check']) {
    const w = await grown(t);
    const again = await failsAtTheEnd(w, kind === 'step' ? { step: { project: w.id, wish: 'track', yes: true } } : { check: { project: w.id } });
    const { checks } = w.state;
    w.state.verify = RED; // somebody has changed a file by hand
    const done = await again();
    assert.deepEqual([done.output.status, w.project().status, w.state.checks], ['unverified', 'unverified', checks + 1], kind);
    assert.match(read(w.row, 'README.md'), /This project is not verified/);
  }
  // The other side: nothing was changed, so it is verified, and a run that nobody interrupts checks nothing twice.
  const w = await grown(t);
  assert.equal(w.state.checks, 1);
  const again = await failsAtTheEnd(w, { step: { project: w.id, wish: 'track', yes: true } });
  assert.deepEqual([(await again()).output.status, w.state.checks], ['verified', 3]);
  await w.step({ yes: true });
  assert.equal(w.state.checks, 4);
});

test('a run that is tried again after a newer check does not change what that one stored', TIMEOUT, async (t) => {
  const w = await grown(t);
  const again = await failsAtTheEnd(w, { step: { project: w.id, wish: 'track', yes: true } });
  w.state.verify = RED;
  assert.equal(/** @type {any} */ ((await w.run({ check: { project: w.id } })).output).status, 'unverified');
  w.state.verify = GREEN; // whatever this run would find now, it is not asked
  const before = [w.project(), contents(w.row.dir), w.state.checks];
  const { output } = await again();
  assert.deepEqual([output.status, output.outdated, output.steps[0].state], ['unverified', true, 'kept']);
  assert.deepEqual([w.project(), contents(w.row.dir), w.state.checks], before);
  assert.equal(/** @type {any} */ ((await w.run({ check: { project: w.id } })).output).status, 'verified');
});

test('a file that is changed by hand while a later feature is built is checked before the status is stored', TIMEOUT, async (t) => {
  const w = await grown(t, { results: { Orders: FAILS, 'Opening hours': FAILS } });
  w.state.results = { 'Opening hours': () => {
    fs.appendFileSync(path.join(w.row.dir, 'src/features/02-step.js'), 'broken by hand\n');
    w.state.verify = RED;
    return FAILS;
  } };
  const { output } = /** @type {any} */ (await w.run({ step: { project: w.id, missing: true, yes: true } }));
  assert.deepEqual([output.steps.map((/** @type {any} */ s) => s.state), output.verify.ok, output.partial], [['kept', 'not kept'], false, undefined]);
  assert.match(w.project().summary.knownIssues.join('\n'), /F1\.1 a visitor sees the products/);
});

/** The real step engine: a shop with one feature, and a scripted model that can add the orders. @param {import('node:test').TestContext} t */
async function realShop(t) {
  const w = setup(t, { starters: true });
  w.llm.on({ purpose: 'build.spec' }, () => JSON.stringify({ ...SPEC, features: [{ ...PRODUCTS, acceptance: PRODUCTS.statements, statements: undefined }] }));
  w.llm.on({ purpose: 'build.coverage' }, () => '{"missing": []}');
  w.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: [{ title: ORDERS.title, description: ORDERS.description, statements: ORDERS.statements }] }));
  scriptSteps(w.llm);
  const go = async (/** @type {any} */ input) => {
    const run = w.engine.createRun({ kind: 'build', title: 'x', input });
    const done = await w.engine.runToCompletion(run.id);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
    return { output: /** @type {any} */ (done.output), checks: w.engine.listSteps(run.id).filter(({ key }) => /^check:(?:0|entry-\d+(?:\.\d+)?)$/.test(key)).map(({ key }) => key) };
  };
  const { output } = await go({ request: 'A shop for candles.', mode: 'scratch' });
  const project = () => w.services.projects.get(output.projectId);
  /** Do something at the very moment at which the step is stored as kept. @param {() => void} act */
  const whenStored = (act) => {
    const { update } = w.services.projects;
    w.services.projects.update = (/** @type {any} */ id, /** @type {any} */ patch) => {
      const updated = update(id, patch);
      const { growth } = patch.summary ?? {};
      if (growth?.features.length === 2 && !growth.pending) {
        w.services.projects.update = update;
        act();
      }
      return updated;
    };
  };
  return { go, project, whenStored, dir: project().dir, addOrders: () => go({ step: { project: output.projectId, wish: 'Visitors order a product', yes: true } }) };
}

test('a file that is saved while a kept step is committed and stored is checked before anything counts as verified', TIMEOUT, async (t) => {
  const w = await realShop(t);
  const file = path.join(w.dir, 'src/features/01-products.js');
  w.whenStored(() => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Please enter a title.', 'Title!')));
  const { output, checks } = await w.addOrders();
  assert.deepEqual([output.steps[0].state, output.status, w.project().status, checks], ['kept', 'unverified', 'unverified', ['check:0', 'check:entry-1']]);
  assert.match(w.project().summary.knownIssues.join('\n'), /F1\.2/);
});

test('a note of the person beside the code costs no second check, and an undisturbed step has none', TIMEOUT, async (t) => {
  const w = await realShop(t);
  w.whenStored(() => fs.writeFileSync(path.join(w.dir, 'notes of mine.txt'), 'call the printer'));
  const { output, checks } = await w.addOrders();
  assert.deepEqual([output.status, w.project().status, checks], ['verified', 'verified', ['check:0']]);
  assert.equal(read(w.project(), 'notes of mine.txt'), 'call the printer');

  // Also not when it is written while a later feature is built, which is not kept.
  const stub = await grown(t, { results: { Orders: FAILS, 'Opening hours': FAILS } });
  stub.state.results = { 'Opening hours': () => { fs.writeFileSync(path.join(stub.row.dir, 'notes of mine.txt'), 'call the printer'); return FAILS; } };
  const before = stub.state.checks;
  assert.deepEqual([(await stub.run({ step: { project: stub.id, missing: true, yes: true } })).status, stub.state.checks], ['succeeded', before + 1]);
});

test('a file that is saved while the report is written is checked as well; whoever never stops is told', TIMEOUT, async (t) => {
  const w = await grown(t);
  const { db } = w.services;
  const all = db.all.bind(db);
  let edits = 0;
  /** The models are counted while the report is written. @param {number} times */
  const editWhileReporting = (times) => {
    edits = 0;
    db.all = (/** @type {string} */ sql, /** @type {any} */ values) => {
      if (/FROM llm_calls\s+WHERE run_id/.test(sql) && edits < times) fs.appendFileSync(path.join(w.row.dir, 'src/features/01-step.js'), `// ${++edits}\n`);
      return all(sql, values);
    };
  };
  editWhileReporting(1);
  let { checks } = w.state;
  assert.equal(/** @type {any} */ ((await w.step({ yes: true })).output).status, 'verified');
  assert.deepEqual([edits, w.state.checks], [1, checks + 2], 'before the step, and once more for the file');

  editWhileReporting(Infinity);
  ({ checks } = w.state);
  const { output } = /** @type {any} */ (await w.run({ check: { project: w.id } }));
  assert.deepEqual([output.status, w.project().status, w.state.checks], ['unverified', 'unverified', checks + 4]);
  assert.match(w.project().summary.knownIssues.join('\n'), /changed again and again while its checks ran \(last: src\/features\/01-step\.js\)/);

  editWhileReporting(0);
  ({ checks } = w.state);
  assert.equal(/** @type {any} */ ((await w.run({ check: { project: w.id } })).output).status, 'verified');
  assert.equal(w.state.checks, checks + 1);
});

test('a route that no page calls is told with the step and in the report, and decides nothing', TIMEOUT, async (t) => {
  const w = await grown(t);
  const place = (/** @type {string} */ file, /** @type {string} */ text) => {
    fs.mkdirSync(path.dirname(path.join(w.row.dir, file)), { recursive: true });
    fs.writeFileSync(path.join(w.row.dir, file), text);
  };
  place('public/main.js', "api('POST', '/api/track', {});\n");
  w.state.files = { 'src/features/04-step.js': "router.post('/api/track', a);\nrouter.admin('POST', '/api/admin/states', b);\n" };
  const told = 'F4 Order tracking: POST /api/admin/states is used by the tests only; no page of the project calls it yet, so a person cannot do this in a browser';
  const { output } = /** @type {any} */ (await w.step({ yes: true }));
  assert.deepEqual([output.status, output.steps[0].notes, w.project().status, w.project().summary.knownIssues], ['verified', [told], 'verified', [told]]);
  assert.equal(read(w.row, 'FORGE_REPORT.md').split(told).length, 2, 'once in the report');
  // The page comes, and the note goes.
  place('public/admin.js', "api('POST', '/api/admin/states', {});\n");
  await w.run({ check: { project: w.id } });
  assert.deepEqual([w.project().status, w.project().summary.knownIssues], ['verified', []]);
  assert.doesNotMatch(read(w.row, 'FORGE_REPORT.md'), /used by the tests only/);
});

test('a run is not tried again while another one works on the project', TIMEOUT, async (t) => {
  const w = await grown(t);
  const old = await w.step();
  w.engine.cancelRun(old.id);
  const live = await w.step();
  assert.throws(() => w.engine.retryRun(old.id), (/** @type {any} */ err) => err.code === 'E_CONFLICT' && err.details.runId === live.id);
  assert.equal(w.engine.getRun(old.id).status, 'cancelled');
  w.engine.cancelRun(live.id);
  assert.equal(w.engine.retryRun(old.id).status, 'queued');
});

/* ─────────────────────────── what a person decided ─────────────────────────── */

test('a check does not turn a refused release into "verified"; a later yes does', TIMEOUT, async (t) => {
  const w = world(t);
  const asked = await w.build({ gates: { release: true } });
  const { done } = await w.answer(asked.run.id, { approved: false, comment: 'the colours are wrong' });
  assert.equal(/** @type {any} */ (done.output).status, 'unverified');
  const id = w.project().id;
  const checked = /** @type {any} */ ((await w.run({ check: { project: id } })).output);
  assert.deepEqual([checked.status, checked.releaseRefused.comment, w.project().status], ['unverified', 'the colours are wrong', 'unverified']);
  assert.match(w.project().summary.knownIssues.join('\n'), /did not approve the release: the colours are wrong/);
  assert.match(read(w.project(), 'FORGE_REPORT.md'), /\*\*Not verified\*\*[^\n]*a person did not approve the release/);
  w.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: [WISH] }));
  await w.run({ step: { project: id, wish: 'Customers track orders', yes: true } });
  assert.equal(w.project().status, 'unverified', 'nobody was asked');
  const step = await w.run({ step: { project: id, wish: 'Customers track orders again' } });
  const release = await w.answer(step.id, { approved: true });
  assert.equal(w.question(step.id).stepKey, 'gate:release');
  assert.equal(release.done.status, 'waiting_human');
  await w.answer(step.id, { approved: true });
  assert.deepEqual([w.project().status, w.project().summary.releaseRefused], ['verified', undefined]);
  await w.run({ check: { project: id } });
  assert.equal(w.project().status, 'verified');
});

test('a project is not verified while the question about its release is open; its run or the next step can still ask', TIMEOUT, async (t) => {
  for (const who of ['the same run', 'the next step']) {
    const w = await grown(t);
    const step = await w.run({ step: { project: w.id, wish: 'track', yes: true }, gates: { release: true } });
    assert.match(w.question(step.id).body, /What you asked for is in it already \(F4 Order tracking\)/);
    const isOpen = (/** @type {string} */ when) => {
      assert.deepEqual([w.project().status, w.project().summary.releaseOpen], ['unverified', { run: step.id }], when);
      assert.match(w.project().summary.knownIssues.join('\n'), /nobody has decided yet whether it may be released/);
    };
    isOpen('waiting');
    w.engine.cancelRun(step.id);
    isOpen('cancelled');
    await w.run({ check: { project: w.id } });
    isOpen('after a check, which asks nobody');
    assert.match(read(w.row, 'FORGE_REPORT.md'), /\*\*Not verified\*\* — every check passed, but nobody has decided yet/);
    let { id } = step;
    if (who === 'the same run') {
      w.engine.retryRun(id);
      await w.engine.runToCompletion(id);
    } else {
      ({ id } = await w.step());
      await w.answer(id, { approved: true });
    }
    assert.equal(w.question(id).stepKey, 'gate:release', who);
    await w.answer(id, { approved: true });
    assert.deepEqual([w.project().status, w.project().summary.releaseOpen, w.project().summary.knownIssues], ['verified', undefined, []], who);
  }
  // Without that question nothing is open.
  const plain = await grown(t);
  await plain.step({ yes: true });
  assert.deepEqual([plain.project().status, plain.project().summary.releaseOpen], ['verified', undefined]);
});

test('an answer about the release counts, and so does what the checks find after it', TIMEOUT, async (t) => {
  for (const approved of [true, false]) {
    const w = await grown(t);
    const step = await w.run({ step: { project: w.id, wish: 'track', yes: true }, gates: { release: true } });
    w.state.verify = RED;
    await w.answer(step.id, { approved });
    assert.deepEqual([w.project().status, Boolean(w.project().summary.releaseRefused), w.project().summary.releaseOpen], ['unverified', !approved, undefined]);
    w.state.verify = GREEN;
    await w.run({ check: { project: w.id } });
    assert.equal(w.project().status, approved ? 'verified' : 'unverified');
  }
});

test('a run that is cancelled after its step came in leaves a project that says what nobody has looked at', TIMEOUT, async (t) => {
  const away = { ...REVIEW, abstained: true, reason: 'no reviewing model could be reached' };
  /** @type {Array<[any, string, RegExp]>} */
  const cases = [
    [{ review: away }, 'verified', /Checks passed, 1 of 4 source files not reviewed/],
    [{ verify: NO_BROWSER, pagesNotTried: true }, 'unverified', /pages not tried in a browser/],
    [{ review: { ...REVIEW, issues: [{ severity: 'high', file: 'src/features/04-step.js', title: 'Orders are lost', detail: 'x', suggestion: 'y', confirmed: true, end: 'open' }] } }, 'unverified', /Review \(high\): Orders are lost/],
  ];
  for (const [own, status, issue] of cases) {
    const w = await grown(t);
    w.state.results = { 'Order tracking': own };
    const again = await failsAtTheEnd(w, { step: { project: w.id, wish: 'track', yes: true } });
    const { summary } = w.project();
    assert.deepEqual([w.project().status, summary.knownIssues.length, summary.features.length, summary.growth.features[3].run === w.project().lastRunId], [status, 1, 4, true]);
    assert.match(summary.knownIssues[0], issue);
    assert.match(read(w.row, 'FORGE_REPORT.md'), /^# .*\n\n> \*\*Not up to date\.\*\* F4 Order tracking was added after this was written/);
    if (own.verify) w.state.verify = own.verify;
    await again();
    assert.deepEqual([w.project().status, w.project().summary.knownIssues], [status, summary.knownIssues], 'the end of the run says the same');
    assert.doesNotMatch(read(w.row, 'FORGE_REPORT.md') + read(w.row, 'README.md'), /Not up to date/);
  }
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

test('a password of an earlier wish does not come back with a later check or step, kept or not', TIMEOUT, async (t) => {
  const key = 'Qx7kP2vLm9Rt4Wz8Qx7kP2vLm9Rt4Wz8';
  const w = await grown(t, { wish: [{ ...WISH, description: `Mails are sent with the key ${key} to customers.` }] });
  const nowhere = (/** @type {string} */ when) => {
    for (const [file, text] of Object.entries(contents(w.row.dir))) assert.equal(text.includes(key), false, `${when}: ${file}`);
    assert.equal(JSON.stringify(w.project().summary).includes(key), false, `${when}: stored`);
  };
  await w.step({ yes: true, wish: `Send mails with the api_key ${key}` });
  nowhere('kept');
  assert.match(w.project().summary.growth.features[3].wish, /api_key Qx7k•••• \(32 characters\)/);
  await w.run({ check: { project: w.id } });
  nowhere('check');
  assert.match(w.project().summary.todo.join(), /password or key \(Qx7k•••• \(32 characters\)\)/, 'the person still has to put it in its place');
  w.state.results = { 'Order tracking': FAILS };
  await w.step({ yes: true, wish: `Send mails. password: ${key}` });
  nowhere('not kept');
  await w.step({ yes: true, wish: 'Order export' });
  nowhere('next step');
  const sent = w.llm.calls.filter((c) => c.purpose === 'build.wish').map((c) => JSON.stringify(c.messages)).join();
  assert.equal(sent.includes(key), false, 'and no model has seen it');
  // Stored by an AutoForge that did not do this yet.
  const { summary } = w.project();
  w.services.projects.update(w.id, { summary: { ...summary, growth: { ...summary.growth, tried: [{ ...summary.growth.tried[0], wish: `password: ${key}`, why: `${key} was refused` }] } } });
  await w.run({ check: { project: w.id } });
  nowhere('old data');
});

test('a password that a person has thought up is nowhere either, not from a wish, a correction or a comment', TIMEOUT, async (t) => {
  const w = await grown(t);
  const nowhere = (/** @type {string} */ when) => {
    const all = JSON.stringify([contents(w.row.dir), w.project().summary, w.llm.calls.map((c) => c.messages)]);
    for (const word of ['Bluebird', 'hunter2', 'Candle!2024']) assert.equal(all.includes(word), false, `${word}, ${when}`);
  };
  const first = await w.step({ wish: 'Send mails to the owner. password: Candle!2024shop' });
  const second = await w.answer(first.id, { approved: false, comment: 'The password is Bluebird-77-kestrel' });
  await w.answer(second.done.id, { approved: true });
  nowhere('kept');
  assert.match(w.project().summary.growth.features[3].wish, /password: •••• \(15 characters\)/);
  assert.match(w.project().summary.todo.join(), /contains a password or key \(•••• \(15 characters\)\)/);
  w.state.results = { 'Order tracking': FAILS };
  await w.step({ yes: true, wish: 'Tell the owner. MAIL_PASSWORD=hunter2' });
  await w.run({ check: { project: w.id } });
  nowhere('not kept, then a check');
});

test('words that are no password stay as they were typed', TIMEOUT, async (t) => {
  const w = await grown(t);
  const wish = 'The owner enters a password with at least 12 characters, for example Candle-2026';
  await w.step({ yes: true, wish });
  assert.deepEqual([w.project().summary.growth.features[3].wish, w.project().summary.todo], [wish, []]);
});

/* ─────────────────────────── with the real engine ─────────────────────────── */

/** The first feature is built; a wish becomes the second one, or the opening hours. @param {import('node:test').TestContext} t */
async function realWorld(t) {
  const w = setup(t, { starters: true });
  w.llm.on({ purpose: 'build.spec' }, () => JSON.stringify({ ...SPEC, features: [{ ...PRODUCTS, acceptance: PRODUCTS.statements, statements: undefined }] }));
  w.llm.on({ purpose: 'build.coverage' }, () => '{"missing": []}');
  w.llm.on({ purpose: 'build.learn' }, () => '{"lessons": []}');
  const hours = { title: 'Opening hours', description: 'A visitor reads the opening hours.', statements: ['GET /api/hours answers with the opening hours "9 to 17".'] };
  w.llm.on({ purpose: 'build.wish', match: /<request>\nhours/ }, () => JSON.stringify({ features: [hours] }));
  w.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: [{ title: ORDERS.title, description: ORDERS.description, statements: ORDERS.statements }] }));
  /** @type {Array<[string, string]>} */
  const places = [['F2', '02'], ['F3', '03']];
  for (const [id, nn] of places) {
    w.llm.on({ purpose: 'build.step-plan', match: new RegExp(`<feature>\\n${id} Opening hours`) }, () => JSON.stringify({
      overview: 'One module with one route.', changes: [], routes: [{ method: 'GET', path: '/api/hours', takes: [], answers: '200 { open }', refuses: [] }],
      files: [planned(`src/features/${nn}-hours.js`), planned(`test/${nn}-hours.test.js`)],
    }));
    writes(w.llm, {
      [`src/features/${nn}-hours.js`]: "export const feature = {\n  migrations: [],\n  routes({ router }) {\n    router.get('/api/hours', () => ({ open: '9 to 17' }));\n  },\n};",
      [`test/${nn}-hours.test.js`]: `${HEAD}\ntest('${id}.1 the opening hours are answered', async (t) => {\n  const site = await startTestService(createApp);\n  t.after(site.close);\n  assert.equal((await site.request('GET', '/api/hours')).json.open, '9 to 17');\n});`,
    });
  }
  scriptSteps(w.llm);
  const go = async (/** @type {any} */ input) => w.engine.runToCompletion(w.engine.createRun({ kind: 'build', title: 'x', input }).id);
  const built = await go({ request: 'A shop for candles.', mode: 'scratch' });
  assert.equal(built.status, 'succeeded', JSON.stringify(built.error));
  const { projectId: id, projectDir: dir } = /** @type {any} */ (built.output);
  return { ...w, go, id, dir, work: path.join(w.services.paths.home, 'work'), stored: () => w.services.projects.get(id) };
}

/**
 * A step that ran to its end, and a way back to any moment while it was moved into the project: the folder, the working
 * copies, what was stored and the finished steps of the run, exactly as a process that was killed there leaves them.
 * @param {import('node:test').TestContext} t
 */
async function cutWorld(t) {
  const w = await realWorld(t);
  const { projects, db } = w.services;
  const step = w.engine.createRun({ kind: 'build', title: 'x', input: { step: { project: w.id, wish: 'orders', yes: true } } });
  /** @type {Record<string, any>} */
  const shots = {};
  const place = (/** @type {string} */ name, /** @type {string} */ part) => path.join(w.root, 'shots', name, part);
  const shoot = (/** @type {string} */ name) => {
    fs.cpSync(w.dir, place(name, 'project'), { recursive: true });
    fs.cpSync(w.work, place(name, 'work'), { recursive: true });
    shots[name] = { row: projects.get(w.id), done: w.engine.listSteps(step.id).filter((s) => s.status === 'done').map((s) => s.key) };
  };
  const { update } = projects;
  projects.update = (/** @type {string} */ id, /** @type {any} */ patch) => {
    const [had, has] = [Boolean(projects.get(id).summary.growth?.pending), Boolean(patch.summary?.growth?.pending)];
    if (had && !has) shoot('moved');
    const row = update(id, patch);
    if (!had && has) shoot('announced');
    return row;
  };
  const whole = await w.engine.runToCompletion(step.id);
  projects.update = update;
  assert.equal(whole.status, 'succeeded', JSON.stringify(whole.error));
  assert.deepEqual(Object.keys(shots), ['announced', 'moved']);
  shoot('end');
  const FILES = ['src/features/02-orders.js', 'test/02-orders.test.js'];
  const copyOf = (/** @type {string} */ name) => fs.cpSync(place(name, 'project'), w.dir, { recursive: true });
  /** @type {Record<string, () => void>} */
  const cuts = {
    'before the move': () => copyOf('announced'),
    'between two files': () => { copyOf('announced'); fs.cpSync(path.join(place('moved', 'project'), FILES[0]), path.join(w.dir, FILES[0])); },
    'after the move, before the commit': () => { copyOf('announced'); for (const file of FILES) fs.cpSync(path.join(place('moved', 'project'), file), path.join(w.dir, file)); },
    'after the commit, before it is settled': () => copyOf('moved'),
  };
  const cut = (/** @type {string} */ name) => {
    const { row, done } = shots[name === 'after the commit, before it is settled' ? 'moved' : 'announced'];
    for (const dir of [w.dir, w.work]) fs.rmSync(dir, { recursive: true });
    cuts[name]();
    fs.cpSync(place(name === 'after the commit, before it is settled' ? 'moved' : 'announced', 'work'), w.work, { recursive: true });
    projects.update(w.id, { summary: row.summary, status: row.status, lastRunId: row.lastRunId });
    for (const { key } of w.engine.listSteps(step.id)) if (!done.includes(key)) db.run('DELETE FROM run_steps WHERE run_id = ? AND key = ?', [step.id, key]);
    db.run("UPDATE runs SET status = 'cancelled', output = NULL, cancel_requested = 0 WHERE id = ?", [step.id]);
  };
  const state = () => {
    const { growth } = w.stored().summary;
    return {
      status: w.stored().status, features: growth.features.map((/** @type {any} */ f) => `${f.id} ${f.number} ${f.title} ${f.state}`), locks: Object.keys(growth.locks),
      modules: fs.readdirSync(path.join(w.dir, 'src/features')).filter((name) => /^\d/.test(name)), tests: fs.readdirSync(path.join(w.dir, 'test')).filter((name) => /^\d/.test(name)), version: growth.version, pending: growth.pending,
      before: fs.existsSync(path.join(w.work, 'kept', w.stored().slug, 'before')),
    };
  };
  return { ...w, step, cut, cuts: Object.keys(cuts), state, shots, announced: place('announced', 'project') };
}
const WITH_ORDERS = {
  status: 'verified', features: ['F1 1 Products kept', 'F2 2 Orders kept'], locks: ['test/01-products.test.js', 'test/02-orders.test.js'],
  modules: ['01-products.js', '02-orders.js'], tests: ['01-products.test.js', '02-orders.test.js'], version: 2, pending: undefined, before: false,
};

test('a promotion that is cut at any point is finished by whoever comes next: a check, a new step, the same run', { timeout: 240_000 }, async (t) => {
  const w = await cutWorld(t);
  assert.deepEqual(w.state(), WITH_ORDERS, 'nothing of the way there is left after a run that was not interrupted');
  const whole = { growth: w.stored().summary.growth, files: contents(w.dir) };
  for (const point of w.cuts) {
    w.cut(point);
    assert.equal(w.stored().summary.growth.pending.name, 's2.1', point);
    const checked = await w.go({ check: { project: w.id } });
    assert.equal(/** @type {any} */ (checked.output)?.status, 'verified', `${point}: ${JSON.stringify(checked.error)}`);
    assert.deepEqual(w.state(), WITH_ORDERS, `${point}, then a check`);

    w.cut(point);
    w.engine.retryRun(w.step.id);
    const again = await w.engine.runToCompletion(w.step.id);
    assert.equal(again.status, 'succeeded', `${point}: ${JSON.stringify(again.error)}`);
    assert.deepEqual(w.state(), WITH_ORDERS, `${point}, then the same run`);
    assert.deepEqual(w.stored().summary.growth, whole.growth, point);
    assert.deepEqual(contents(w.dir)['src/features/02-orders.js'], whole.files['src/features/02-orders.js']);
    if (which('git')) assert.equal((await runCommand({ cmd: 'git', args: ['status', '--porcelain'], cwd: w.dir })).stdout.trim(), '', point);
  }
  for (const point of ['between two files', 'after the commit, before it is settled']) {
    w.cut(point);
    const next = await w.go({ step: { project: w.id, wish: 'hours', yes: true } });
    assert.equal(/** @type {any} */ (next.output)?.steps[0].state, 'kept', `${point}: ${JSON.stringify(next.error ?? next.output)}`);
    assert.deepEqual(w.state().features, [...WITH_ORDERS.features, 'F3 3 Opening hours kept'], point);
    w.engine.retryRun(w.step.id);
    assert.equal((await w.engine.runToCompletion(w.step.id)).error?.code, 'E_PROJECT_CHANGED');
    assert.equal(w.state().features.length, 3);
  }
});

test('whoever finishes an interrupted promotion also says what is open about it', { timeout: 240_000 }, async (t) => {
  const w = await cutWorld(t);
  for (const [own, release, status, label] of /** @type {Array<[any, boolean, string, RegExp]>} */ ([
    [{ review: { ...REVIEW, abstained: true, reason: 'nobody was there' } }, false, 'verified', /1 of 2 source files not reviewed: .*nobody was there/],
    [{ pagesNotTried: true }, false, 'unverified', /pages not tried in a browser/],
    [{}, true, 'unverified', /nobody has decided yet/],
    [{}, false, 'verified', /^$/],
  ])) {
    w.cut('between two files');
    const { summary } = w.stored();
    const pending = { ...summary.growth.pending, record: { ...summary.growth.pending.record, ...own }, release };
    w.services.projects.update(w.id, { summary: { ...summary, growth: { ...summary.growth, pending } } });
    await settlePending(w.services, w.id);
    const now = w.stored();
    assert.deepEqual([now.status, now.lastRunId, now.summary.growth.version], [status, w.step.id, 2]);
    assert.match(now.summary.knownIssues.join('\n'), label);
    assert.match(fs.readFileSync(path.join(w.dir, 'FORGE_REPORT.md'), 'utf8'), /Not up to date\.\*\* F2 Orders/);
  }
});

test('a promotion that cannot be finished any more is undone, told, and the step can be added again', { timeout: 240_000 }, async (t) => {
  const w = await cutWorld(t);
  const before = Object.fromEntries(Object.entries(contents(w.announced)));
  for (const point of ['before the move', 'between two files']) {
    w.cut(point);
    fs.rmSync(path.join(w.work, w.step.id), { recursive: true }); // the working copy is gone
    w.engine.retryRun(w.step.id);
    assert.equal((await w.engine.runToCompletion(w.step.id)).error?.code, 'E_PROJECT_CHANGED', 'the interrupted run is over');
    assert.deepEqual(contents(w.dir), before, point);
    const { growth } = w.stored().summary;
    assert.deepEqual([growth.features.length, growth.pending, growth.tried.map((/** @type {any} */ one) => [one.title, one.why])], [1, undefined, [['Orders', 'interrupted while it was moved in']]]);
    assert.equal(w.state().before, false);
  }
  const again = await w.go({ step: { project: w.id, wish: 'orders', yes: true } });
  assert.equal(/** @type {any} */ (again.output)?.steps[0].state, 'kept', JSON.stringify(again.error ?? again.output));

  // Everything is in place already: then nothing is needed from the copy.
  w.cut('after the move, before the commit');
  fs.rmSync(path.join(w.work, w.step.id), { recursive: true });
  await w.go({ check: { project: w.id } });
  assert.deepEqual(w.state(), WITH_ORDERS);

  // A person has changed a file since: it stays as they left it, and only what the step had put there goes.
  w.cut('between two files');
  fs.appendFileSync(path.join(w.dir, 'src/features/01-products.js'), '\n// mine\n');
  await w.go({ check: { project: w.id } });
  assert.deepEqual([w.state().modules, w.state().features], [['01-products.js'], ['F1 1 Products kept']]);
  assert.match(fs.readFileSync(path.join(w.dir, 'src/features/01-products.js'), 'utf8'), /\/\/ mine\n$/);
});

test('a cancel that arrives while a step is moved in does not stop it half way', TIMEOUT, async (t) => {
  const w = await realWorld(t);
  const { projects } = w.services;
  const step = w.engine.createRun({ kind: 'build', title: 'x', input: { step: { project: w.id, wish: 'orders', yes: true } } });
  const { update } = projects;
  projects.update = (/** @type {string} */ id, /** @type {any} */ patch) => {
    if (patch.summary?.growth?.pending) w.engine.cancelRun(step.id);
    return update(id, patch);
  };
  assert.equal((await w.engine.runToCompletion(step.id)).status, 'cancelled');
  projects.update = update;
  const { growth } = w.stored().summary;
  assert.deepEqual([growth.features[1]?.state, growth.pending, Object.keys(growth.locks).length], ['kept', undefined, 2]);
  w.engine.retryRun(step.id);
  const done = await w.engine.runToCompletion(step.id);
  assert.deepEqual([done.status, /** @type {any} */ (done.output)?.steps[0].state, w.stored().summary.growth.features.length], ['succeeded', 'kept', 2], JSON.stringify(done.error));
});

test('which browser is used is asked of the delivered files, not of what stands in their place, and nothing in the project is changed for it', TIMEOUT, async (t) => {
  const w = world(t);
  const PROGRAM = 'lib/browser-program.js';
  const starter = path.join(w.root, 'starters', 'tiny-grow', 'template');
  /** @param {string} root @param {string | null} found */
  const put = (root, found) => {
    fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(root, 'lib/browser-testing.js'), 'export {};\n');
    fs.writeFileSync(path.join(root, PROGRAM), `export const START_MS = 1000;\nexport const findBrowsers = () => ${JSON.stringify(found ? [found] : [])};\nexport const startBrowser = async () => ({ end: async () => {} });\n`);
  };
  put(starter, '/opt/delivered');
  const { project } = await w.build();
  w.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: [WISH] }));
  put(project.dir, null);
  const own = read(project, PROGRAM);
  for (const input of [{ check: { project: project.id } }, { step: { project: project.id, wish: 'Customers track their orders', yes: true } }]) {
    const run = await w.run(input);
    assert.equal(run.status, 'succeeded', JSON.stringify(run.error));
    assert.deepEqual(w.engine.listSteps(run.id).find((s) => s.key === 'browser')?.result, { looked: true, browser: '/opt/delivered' });
  }
  assert.equal(read(project, PROGRAM), own);
  // A project without tests that open pages is not said to have been tried in one.
  fs.rmSync(path.join(project.dir, 'lib/browser-testing.js'));
  const run = await w.run({ check: { project: project.id } });
  assert.deepEqual(w.engine.listSteps(run.id).find((s) => s.key === 'browser')?.result, { looked: false, browser: null });
});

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
