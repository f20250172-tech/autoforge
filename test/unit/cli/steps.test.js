// @ts-check
/** forge step, steps and check: with a stand-in for the engine that builds a step. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../../src/app.js';
import { registerBuildKind } from '../../../src/builder/pipeline.js';
import { useCli } from './helpers.js';

const TIMEOUT = { timeout: 60_000 };
const STARTERS = fileURLToPath(new URL('../../fixtures/starters/', import.meta.url));
const GREEN = { ok: true, checks: [{ name: 'tests', ok: true, skipped: false, exitCode: 0, timedOut: false, durationMs: 1, output: '' }], testsPassed: 3, testsFailed: 0, failures: [], score: 1 };
const REVIEW = { verify: GREEN, issues: [], fixed: [], abstained: false, reason: '', unseen: [], problems: [], incidents: [], verdicts: 0 };
const WISH = { title: 'Order tracking', description: 'A customer looks up an order.', statements: ['A visitor types the code and sees the status'] };
const kept = { id: 'F1', number: 1, title: 'Orders', description: 'Customers order.', statements: [{ id: 'F1.1', text: 'A visitor orders', test: 'test/01-orders.test.js', alreadyTrue: true }], needs: [], state: 'kept', attempts: 1, files: { added: [], changed: [] }, wrote: [] };
const missing = { id: 'F2', title: 'Opening hours', description: 'When the shop is open.', statements: [{ id: 'F2.1', text: 'A visitor sees the hours', test: null }], needs: [], state: 'missing', attempts: 2, why: 'the page stays empty' };
const growthOf = (/** @type {any} */ more = {}) => ({ features: [kept], tried: [], suggestions: [], unmet: [], locks: {}, ...more });

/** @param {import('node:test').TestContext} t @param {{ growth?: any, status?: any, results?: string[] }} [options] `results`: of the attempts */
async function useSteps(t, { growth = growthOf(), status = 'verified', results = ['kept'] } = {}) {
  const cli = useCli(t);
  fs.cpSync(STARTERS, path.join(cli.root, 'starters'), { recursive: true });
  const spec = { title: 'Shop', summary: 'A small shop.', stack: 'tiny-grow', users: [], dataModel: [], interfaces: [], nonGoals: [], assumptions: [], risks: [], features: [] };
  const project = await cli.withApp(({ services }) => {
    const { id } = services.projects.create({ name: 'Candle shop', kind: 'app', request: 'A candle shop.', stack: 'tiny-grow' });
    return services.projects.update(id, { status, summary: { growth, spec, reportFile: 'FORGE_REPORT.md' } });
  });
  cli.llm.on({ purpose: 'build.wish' }, () => JSON.stringify({ features: [WISH] }));
  /** @type {any} */
  const steps = {
    checkProject: async () => GREEN,
    async runStep(/** @type {any} */ _ctx, /** @type {any} */ _base, /** @type {any} */ f, /** @type {any} */ options) {
      for (const [i, state] of results.entries()) {
        const record = {
          id: f.id, number: options.number, title: f.title, description: f.description, state, attempts: i + 1, incidents: [], notes: [], problems: [], verify: GREEN, review: REVIEW, wrote: [], locks: {},
          statements: f.statements.map((/** @type {string} */ text, /** @type {number} */ n) => ({ id: `${f.id}.${n + 1}`, text, test: `test/0${options.number}-x.test.js` })), files: { added: [], changed: [] },
          ...(state === 'kept' ? {} : { why: 'the status is empty', lastFailedDir: '/work/last-failed/candle-shop', failures: [{ statement: `${f.id}.1`, title: 'no status', detail: 'expected "sent", got ""' }] }),
        };
        if (state === 'kept' || i === results.length - 1 || await options.afterFailedAttempt(record) === 'stop') return record;
      }
    },
  };
  const deps = {
    createApp: async (/** @type {any} */ options) => {
      const app = await createApp({ ...options, llm: cli.llm });
      registerBuildKind(app.services.engine, steps);
      return app;
    },
  };
  return {
    ...cli, project,
    async forge(/** @type {string[]} */ argv, /** @type {any} */ run = {}) {
      const result = await cli.forge(argv, { ...run, deps });
      return { ...result, out: result.out.replace(/\x1B\[\d+m/g, '') };
    },
    stored: () => cli.withApp(({ services }) => /** @type {any} */ (services.projects.get(project.id))),
  };
}

test('forge step asks in the terminal, builds and says what was kept', TIMEOUT, async (t) => {
  const cli = await useSteps(t);
  const { code, out, err, unused } = await cli.forge(['step', 'candle-shop', 'Customers', 'track', 'orders'], {
    tty: true, script: [[/1\. A visitor types the code and sees the status[\s\S]*Approve\? \(y\/n\): .*$/, 'y'], [/Comment \(optional\).*$/, '']],
  });
  assert.equal(unused, 0, out);
  assert.equal(code, 0, out + err);
  assert.match(out, /Your decision is needed: Add this to Candle shop\?/);
  assert.match(out, /Kept: F2 Order tracking\n {2}F2\.1 A visitor types the code and sees the status\n {7}tested in test\/02-x\.test\.js/);
  assert.match(out, /Status: {3}verified/);
  const { json } = await cli.forgeJson(['runs']);
  assert.equal(json.runs[0].title, 'Step for Candle shop: Customers track orders');
  assert.deepEqual([json.runs[0].input.step.wish, json.runs[0].projectId], ['Customers track orders', cli.project.id]);
});

test('forge step after a failed attempt: the choice is asked, and "not kept" is no success', TIMEOUT, async (t) => {
  const cli = await useSteps(t, { results: ['not kept', 'kept'] });
  const { code, out, unused } = await cli.forge(['step', 'candle-shop', 'Customers track orders'], {
    tty: true, script: [[/Approve\?.*$/, 'y'], [/Comment.*$/, ''], [/F2\.1 A visitor types[\s\S]*expected "sent", got ""[\s\S]*Stop[\s\S]*Your choice.*$/, '2']],
  });
  assert.equal(unused, 0, out);
  assert.equal(code, 1);
  assert.match(out, /Order tracking: Not kept, because the status is empty\n {2}The attempt can be read in \/work\/last-failed\/candle-shop\n {2}Nothing was changed in the project\./);
  assert.match(out, /Status: {3}verified/, 'the project is what it was');
  assert.equal((await cli.stored()).summary.growth.tried.length, 1);
});

test('forge step --yes asks nothing, --missing builds what is missing', TIMEOUT, async (t) => {
  const cli = await useSteps(t, { growth: growthOf({ features: [kept, missing] }), status: 'unverified' });
  const added = await cli.forge(['step', 'candle-shop', 'Customers track orders', '--yes']);
  assert.equal(added.code, 0, added.out + added.err);
  assert.match(added.out, /Kept: F3 Order tracking/);
  assert.match(added.out, /Status: {3}verified in part \(2 of 3 features\) - every check ran and passed, 3 tests passed; a feature is missing: F2 Opening hours/);
  assert.match(added.out, /Missing: {2}build it with .*step candle-shop --missing/);
  const rest = await cli.forge(['step', 'candle-shop', '--missing']);
  assert.match(rest.out, /Kept: F2 Opening hours[\s\S]*Status: {3}verified - /);
  const none = await cli.forge(['step', 'candle-shop', '--missing']);
  assert.equal(none.code, 1);
  assert.match(none.err, /Nothing is missing in "Candle shop"/);
});

test('forge step and check refuse before anything is queued', TIMEOUT, async (t) => {
  const cli = await useSteps(t);
  for (const [argv, message, code] of /** @type {Array<[string[], RegExp, number]>} */ ([
    [['step', 'candle-shop'], /Missing <wish>/, 2],
    [['step', 'candle-shop', 'x', '--missing'], /not both/, 2],
    [['step', 'candle-shop', 'x'.repeat(2001)], /too long \(2001 characters, at most 2000\)/, 2],
    [['step', 'candle-sho', 'x'], /Did you mean "candle-shop"/, 1],
  ])) {
    const result = await cli.forge(argv);
    assert.deepEqual([result.code, message.test(result.err)], [code, true], result.err);
  }
  await cli.withApp(({ services }) => services.projects.update(cli.project.id, { summary: {} }));
  for (const argv of [['step', 'candle-shop', 'x'], ['check', 'candle-shop'], ['steps', 'candle-shop']]) {
    assert.match((await cli.forge(argv)).err, /This project was built in one piece/);
  }
  assert.equal((await cli.forgeJson(['runs'])).json.runs.length, 0);
});

test('forge step --wish adds a wish of the request by its number; only then it leaves the list', TIMEOUT, async (t) => {
  const growth = growthOf({ unmet: [{ quote: 'gift cards', why: 'x' }, { quote: 'a newsletter', why: 'y' }] });
  const cli = await useSteps(t, { growth, status: 'unverified' });
  assert.match((await cli.forge(['step', 'candle-shop', '--wish', '3'])).err, /no wish number 3/);
  for (const more of [['--missing'], ['a', 'text']]) assert.equal((await cli.forge(['step', 'candle-shop', '--wish', '1', ...more])).code, 2);
  assert.equal((await cli.forge(['step', 'candle-shop', 'a newsletter for customers', '--yes'])).code, 0);
  assert.equal((await cli.stored()).summary.growth.unmet.length, 2);
  const { code, out, err } = await cli.forge(['step', 'candle-shop', '--wish', '2', '--yes']);
  assert.equal(code, 0, out + err);
  assert.deepEqual((await cli.stored()).summary.growth.unmet, [growth.unmet[0]]);
  const { json } = await cli.forgeJson(['runs']);
  assert.deepEqual(json.runs[0].input.step, { project: cli.project.id, wish: 'a newsletter', unmet: 1, yes: true });
});

test('a password in a wish never reaches the stored run', TIMEOUT, async (t) => {
  const key = 'Qx7kP2vLm9Rt4Wz8';
  const cli = await useSteps(t);
  const { err } = await cli.forge(['step', 'candle-shop', `Send mails. password: ${key}`, '--yes']);
  assert.match(err, /contains a password or key\. It was taken out/);
  const { json } = await cli.forgeJson(['runs']);
  assert.equal(JSON.stringify([json, await cli.stored()]).includes(key), false);
  assert.match(json.runs[0].title, /password: Qx7k••••/);
});

test('a password that a person has thought up is taken out as well, and the help says what is not recognised', TIMEOUT, async (t) => {
  const cli = await useSteps(t);
  const { err } = await cli.forge(['step', 'candle-shop', 'Send mails. The password is Bluebird-77', '--yes']);
  assert.match(err, /contains a password or key/);
  const { json } = await cli.forgeJson(['runs']);
  assert.doesNotMatch(JSON.stringify([json, await cli.stored()]), /Bluebird/);
  const { out } = await cli.forge(['step', '--help']);
  assert.match(out.replace(/\s+/g, ' '), /Do not write passwords or keys into a wish\..*is not recognised and is stored/);
  const honest = await cli.forge(['step', 'candle-shop', 'The password is required on the page', '--yes']);
  assert.doesNotMatch(honest.err, /password or key/);
});

test('forge steps ends a promotion that was interrupted, but not one of a run that is still live', TIMEOUT, async (t) => {
  const record = { id: 'F2', number: 2, title: 'Tracking', description: 'd', statements: [{ id: 'F2.1', text: 'x', test: null }], state: 'kept', attempts: 1, files: { added: [], changed: [] }, incidents: [], notes: [], problems: [], wrote: [] };
  const cli = await useSteps(t);
  const pending = await cli.withApp(({ services }) => {
    const run = services.engine.createRun({ kind: 'build', title: 'x', projectId: cli.project.id, input: {} });
    const now = { run: run.id, name: 's2.1', record, opened: {}, accepted: {}, judged: {}, wish: 'w', later: [] };
    services.projects.update(cli.project.id, { summary: { ...cli.project.summary, growth: { ...growthOf(), pending: now } } });
    return now;
  });
  await cli.forge(['steps', 'candle-shop']);
  assert.equal((await cli.stored()).summary.growth.pending.run, pending.run, 'the run may be at it right now');
  await cli.withApp(({ services }) => services.engine.cancelRun(pending.run));
  assert.match((await cli.forge(['steps', 'candle-shop'])).out, /Candle shop: 2 of 2 features are in the project/);
  assert.deepEqual([(await cli.stored()).summary.growth.pending, (await cli.stored()).summary.growth.version], [undefined, 1]);
});

test('forge step says which run is in the way', TIMEOUT, async (t) => {
  const cli = await useSteps(t);
  assert.equal((await cli.forge(['step', 'candle-shop', 'x'.repeat(2000), '--no-wait'])).code, 0);
  const second = await cli.forge(['check', 'candle-shop']);
  assert.equal(second.code, 1);
  assert.match(second.err, /still being worked on\. Cancel that first: .*cancel run_/);
});

test('forge steps prints features, reasons, what was tried and suggestions; --strike takes a wish off, check then verifies', TIMEOUT, async (t) => {
  const growth = growthOf({
    features: [kept, missing], unmet: [{ quote: 'a newsletter', why: 'nobody can sign up' }, { quote: 'gift cards', why: 'nobody can buy one' }], suggestions: [{ title: 'Export', description: 'As a file.', statements: ['x'] }],
    tried: [{ at: 1, wish: 'w', title: 'Tracking', statements: ['x'], why: 'the status is empty', lastFailedDir: '/work/x' }],
  });
  const cli = await useSteps(t, { growth, status: 'unverified' });
  const { out, code } = await cli.forge(['steps', 'candle-shop']);
  assert.equal(code, 0);
  assert.match(out, /Candle shop: 1 of 2 features are in the project/);
  assert.match(out, /F1 Orders: kept, 1 attempt\n {2}F1\.1 A visitor orders\n {7}tested in test\/01-orders\.test\.js \(was already true before this step\)/);
  assert.match(out, /F2 Opening hours: missing, 2 attempts\n {2}because the page stays empty\n {2}F2\.1 A visitor sees the hours\n/);
  assert.match(out, /1\. "a newsletter": nobody can sign up\n {2}2\. "gift cards"[\s\S]*Tried, not added:[\s\S]*Tracking: the status is empty\n.*\/work\/x[\s\S]*- Export: As a file\./);
  assert.deepEqual((await cli.forgeJson(['steps', 'candle-shop'])).json.growth, growth);
  assert.match((await cli.forge(['steps', 'candle-shop', '--strike', '3'])).err, /no wish number 3/);
  assert.match((await cli.forge(['steps', 'candle-shop', '--strike', '1'])).out, /Taken off the list: "a newsletter"/);
  assert.deepEqual((await cli.stored()).summary.growth, { ...growth, unmet: [growth.unmet[1]] }, 'the other wish stays');
  await cli.forge(['steps', 'candle-shop', '--strike', '1']);
  await cli.forge(['step', 'candle-shop', '--missing']);
  assert.equal((await cli.stored()).status, 'verified');
  const checked = await cli.forge(['check', 'candle-shop']);
  assert.equal(checked.code, 0, checked.err);
  assert.match(checked.out, /Status: {3}verified/);
});
