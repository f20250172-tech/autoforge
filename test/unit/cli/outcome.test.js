// @ts-check
/** What the command line says about a finished project. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { printOutcome, printProject } from '../../../src/cli/outcome.js';

/** @param {Record<string, unknown>} summary @param {string} [status] @returns {{ text: string, colours: (string | undefined)[] }} */
function printed(summary, status = 'verified') {
  /** @type {string[]} */
  const lines = [];
  /** @type {(string | undefined)[]} */
  const colours = [];
  const out = {
    print: (/** @type {string} */ line = '', /** @type {string} */ colour) => { lines.push(line); colours.push(colour); },
    hint: (/** @type {string} */ line = '') => { lines.push(line); },
  };
  const project = { id: 'prj_1', name: 'Shop', slug: 'shop', dir: '/tmp/shop', status, summary };
  printProject(/** @type {any} */ ({ out, node: 'node', self: 'bin/forge.js', cmd: (/** @type {string} */ text) => `forge ${text}` }), /** @type {any} */ (project));
  return { text: lines.join('\n'), colours };
}

const verify = { ok: true, testsPassed: 12, testsFailed: 0, checks: [] };

/** @param {any} run @param {any} [project] */
function ended(run, project) {
  /** @type {string[]} */
  const lines = [];
  const say = (/** @type {string} */ line = '') => { lines.push(line); };
  const ctx = { out: { print: say, info: say }, cmd: (/** @type {string} */ text) => `forge ${text}`, interruptible: () => ({ aborted: false }) };
  printOutcome(/** @type {any} */ (ctx), /** @type {any} */ ({}), { id: 'run_1', kind: 'build', status: 'failed', input: {}, ...run }, project);
  return lines.join('\n');
}

test('what is advised after a run that did not work can help', () => {
  const project = { slug: 'shop', dir: '/tmp/shop', summary: { growth: {} } };
  const step = { step: { project: 'p', wish: 'track "orders"' } };
  const changed = ended({ input: step, error: { code: 'E_PROJECT_CHANGED', message: 'changed.' } }, project);
  assert.match(changed, /Start it again: forge step shop "track 'orders'"/);
  assert.doesNotMatch(changed, /forge retry/);
  assert.match(ended({ input: { check: {} }, error: { code: 'E_PROJECT_CHANGED', message: 'x' } }, project), /Start a new check: forge check shop/);
  assert.match(ended({ input: { request: 'a shop' }, error: { code: 'E_PROJECT_CHANGED', message: 'x' } }, project), /Start it again: forge step shop --missing/);
  assert.match(ended({ input: { step: { project: 'p', wish: 'q', unmet: 0 } }, error: { code: 'E_PROJECT_CHANGED', message: 'x' } }, project), /still open: forge steps shop$/);
  assert.match(ended({ input: step, error: { code: 'E_NOT_GREEN', message: 'x' } }, project), /When that is in order, try again \(all checks run anew\): forge retry run_1 --wait/);
  assert.doesNotMatch(ended({ input: step, error: { code: 'E_NOT_IN_STEPS', message: 'x' } }, project), /retry/);
  // The other side: everything else is tried again as before.
  assert.match(ended({ error: { code: 'E_FORGE', message: 'x' } }), /Try again from where it stopped: forge retry run_1 --wait/);
  const cancelled = ended({ status: 'cancelled', input: step }, { ...project, summary: { growth: { versionBy: 'run_1' } } });
  assert.match(cancelled, /finished before that is in the project\. To bring its report up to date: forge check shop[\s\S]*forge retry run_1/);
});

test('a refused release is said, whatever the checks say', () => {
  const { text, colours } = printed({ verify, releaseRefused: { at: 1, comment: 'wrong colours' } }, 'unverified');
  assert.match(text, /Status: {3}NOT verified - you did not approve the release \("wrong colours"\), 12 tests passed/);
  assert.equal(colours.includes('green'), false);
});

test('a verified project is called verified, in green', () => {
  const { text, colours } = printed({ verify });
  assert.match(text, /Status: {3}verified - every check ran and passed, 12 tests passed/);
  assert.ok(colours.includes('green'));
});

test('a project that no second model could read is not simply called verified', () => {
  const { text, colours } = printed({ verify, notReviewed: 'every model refused the size of the request' });
  assert.match(text, /Status: {3}checks passed, not reviewed - every check ran and passed, 12 tests passed; no second model read the code \(every model refused the size of the request\)/);
  assert.equal(colours.includes('green'), false, 'not shown like a verified one');
  assert.doesNotMatch(text, /Status: {3}verified/);
});

test('a project that failed its checks says so whatever happened to the review', () => {
  const { text } = printed({ verify: { ...verify, ok: false, testsFailed: 2 }, notReviewed: 'x' }, 'unverified');
  assert.match(text, /NOT verified - something failed or was not checked, 12 tests passed, 2 failed/);
});

test('a project that was reviewed only in part says how much is missing, and why', () => {
  const { text, colours } = printed({ verify, notReviewed: 'the reviewing model has not seen `src/m.js` (too long)', reviewGap: { files: 1, of: 3 } });
  assert.match(text, /Status: {3}checks passed, 1 of 3 source files not reviewed - every check ran and passed, 12 tests passed; the reviewing model has not seen `src\/m\.js` \(too long\)/);
  assert.equal(colours.includes('green'), false);
  // Every file was seen, but one question about the code is open.
  assert.match(printed({ verify, notReviewed: 'nobody could judge x', reviewGap: { files: 0, of: 3 } }).text, /checks passed, not reviewed - every check ran and passed, 12 tests passed; nobody could judge x/);
});

test('a project that only lacked a browser for its pages says so, and is not shown like a verified or a failed one', () => {
  const { text, colours } = printed({ verify: { ...verify, ok: false }, pagesNotTried: 'no browser was found' }, 'unverified');
  assert.match(text, /Status: {3}checks passed, pages not tried in a browser - every other check ran and passed, 12 tests passed; no browser was found/);
  assert.equal(colours.includes('green'), false);
  assert.match(printed({ verify: { ...verify, ok: false } }, 'unverified').text, /NOT verified - something failed/);
  assert.match(printed({ verify, pagesNotTried: 'left over from an earlier build' }).text, /Status: {3}verified/);
});

test('a project in which only features are missing is verified in part; with a failed check it is not', () => {
  const growth = { features: [{ state: 'kept' }, { state: 'missing' }] };
  const { text, colours } = printed({ verify, growth, partial: 'a feature is missing: F2 Orders' }, 'unverified');
  assert.match(text, /Status: {3}verified in part \(1 of 2 features\) - every check ran and passed, 12 tests passed; a feature is missing: F2 Orders/);
  assert.match(text, /step shop --missing/);
  assert.equal(colours.includes('green'), false);
  assert.match(printed({ verify: { ...verify, ok: false }, growth }, 'unverified').text, /NOT verified - something failed/);
  assert.doesNotMatch(printed({ verify, growth: { features: [{ state: 'kept' }] } }).text, /--missing/);
});
