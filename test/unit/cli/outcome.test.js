// @ts-check
/** What the command line says about a finished project. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { printProject } from '../../../src/cli/outcome.js';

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
