// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPhases, featureState, goneText, overallStatus, projectStatus, runStatus } from '../../../ui/status.js';
import { partialLabel } from '../../../src/builder/growth.js';
import { RUN_STATUSES } from '../../../src/core/schema.js';
import { notReviewedText, notVerifiedText } from '../../../ui/views/project.js';

const NOW = new Date(2026, 2, 11, 14, 5).getTime();
/** @param {object} scheduler @param {object} [rest] */
const status = (scheduler, rest = {}) => ({
  scheduler: { running: true, withinWindow: true, activeRuns: 0, queuedRuns: 0, waitingHuman: 0, waitingQuota: 0, pendingBacklog: 0, nextWindowStart: null, ...scheduler },
  llm: { configured: true, nextAvailableAt: {} }, counts: { humanPending: 0 }, ...rest,
});

test('every run status of the engine has its own words', () => {
  const labels = RUN_STATUSES.map((s) => runStatus(s).label);
  assert.equal(new Set(labels).size, RUN_STATUSES.length);
  for (const s of RUN_STATUSES) assert.notEqual(runStatus(s).label, s);
});

test('unknown statuses are shown, not hidden, and cannot reach the prototype', () => {
  assert.deepEqual(projectStatus('odd'), { label: 'odd', tone: 'neutral' });
  assert.equal(projectStatus('constructor').label, 'constructor');
});

test('the headline says what matters most to the person', () => {
  assert.equal(overallStatus(status({}), NOW).state, 'idle');
  assert.equal(overallStatus(status({ activeRuns: 1 }), NOW).state, 'working');
  const needs = overallStatus(status({ activeRuns: 1 }, { counts: { humanPending: 1 } }), NOW);
  assert.equal(needs.state, 'needs-you');
  assert.match(needs.detail, /^1 question is waiting.*working on 1 other run/);
  assert.equal(overallStatus(status({ running: false }), NOW).state, 'stopped');
  assert.equal(overallStatus(status({}, { llm: { configured: false } }), NOW).state, 'setup');
});

test('waiting states name the time', () => {
  const until = new Date(2026, 2, 11, 16, 30).getTime();
  assert.equal(
    overallStatus(status({ waitingQuota: 1 }, { llm: { configured: true, nextAvailableAt: { code: until, plan: null, fast: until + 1 } } }), NOW).label,
    'Waiting for models until 16:30',
  );
  assert.equal(overallStatus(status({ waitingQuota: 1 }), NOW).label, 'Waiting for models');
  assert.equal(
    overallStatus(status({ withinWindow: false, nextWindowStart: new Date(2026, 2, 12, 9).getTime() }), NOW).label,
    'Outside production hours until Thu 09:00',
  );
});

test('survives an empty answer', () => {
  assert.equal(overallStatus(undefined, NOW).state, 'idle');
});

test('derives the phases of a build', () => {
  const run = { kind: 'build', status: 'running', input: {}, progress: { phase: 'implement' } };
  const states = buildPhases(run, [{ key: 'spec' }]).map((p) => `${p.id}:${p.state}`);
  assert.deepEqual(states, ['intake:done', 'specify:done', 'plan:done', 'implement:current', 'verify:todo', 'review:todo', 'package:todo']);
  assert.ok(buildPhases({ ...run, progress: { phase: 'repair' } }).some((p) => p.id === 'repair' && p.state === 'current'));
  assert.ok(buildPhases({ ...run, status: 'failed' }).some((p) => p.id === 'implement' && p.state === 'stopped'));
  assert.deepEqual(buildPhases({ ...run, progress: { phase: 'verify' } }, [{ key: 'copy' }]).map((p) => p.id), ['intake', 'copy', 'customise', 'verify', 'package']);
  assert.ok(buildPhases({ ...run, status: 'succeeded', progress: { phase: 'done' } }).every((p) => p.state === 'done'));
  assert.deepEqual(buildPhases({ kind: 'research', progress: {} }), []);
});

test('a model that is not used right now says why, with the words of the provider, and never advises removal', () => {
  const note = (/** @type {string} */ state, /** @type {string} */ text) => ({ state, until: 1, text });
  const routes = [
    { role: 'code', provider: 'g', model: 'old', modelGone: true, lastError: 'no longer available to new users',
      note: note('gone', 'the provider does not offer this model; it rests until 14:05') },
    { role: 'fast', provider: 'g', model: 'older', modelGone: true, lastError: null },
    { role: 'plan', provider: 'g', model: 'local', lastError: null, note: note('missing', 'not installed on the server; asking again from 09:01') },
    { role: 'plan', provider: 'g', model: 'tired', lastError: 'rate limit' },
  ];
  const now = status({}, { llm: { configured: true, routes } });
  assert.equal(goneText(now, 'g', 'old'), 'Not used right now: the provider does not offer this model; it rests until 14:05. '
    + '"Test" on the provider asks it again now. (no longer available to new users)');
  assert.equal(goneText(now, 'g', 'older'), 'The provider answered that it does not offer this model. "Test" on the provider asks it again now.');
  assert.equal(goneText(now, 'g', 'local'), 'Not used right now: not installed on the server; asking again from 09:01. '
    + '"Test" on the provider asks it again now.');
  for (const [provider, model] of [['g', 'tired'], ['other', 'old'], ['g', 'new']]) assert.equal(goneText(now, provider, model), '');
  assert.equal(goneText(null, 'g', 'old'), '');
  for (const [, model] of [['g', 'old'], ['g', 'older'], ['g', 'local']]) assert.doesNotMatch(goneText(now, 'g', model), /remove it/);
});

test('a project that only lacked a browser for its pages is told apart from one that failed', () => {
  assert.deepEqual(projectStatus('unverified', { pagesNotTried: 'no browser' }), { label: 'Checks passed, pages not tried in a browser', tone: 'warn' });
  assert.equal(projectStatus('unverified', {}).label, 'Not verified');
  assert.equal(projectStatus('verified', { pagesNotTried: 'no browser' }).label, 'Verified');
  assert.equal(projectStatus('archived', { pagesNotTried: 'no browser' }).label, 'Deleted');
});

test('a project whose checks passed without any review is not simply called verified', () => {
  assert.deepEqual(projectStatus('verified'), { label: 'Verified', tone: 'ok' });
  assert.deepEqual(projectStatus('verified', { notReviewed: '' }), { label: 'Verified', tone: 'ok' });
  assert.deepEqual(projectStatus('verified', { notReviewed: 'every model refused the size of the request' }),
    { label: 'Checks passed, not reviewed', tone: 'warn' });
  assert.deepEqual(projectStatus('verified', { notReviewed: 'x', reviewGap: { files: 8, of: 21 } }),
    { label: 'Checks passed, 8 of 21 source files not reviewed', tone: 'warn' });
  assert.equal(projectStatus('verified', { notReviewed: 'x', reviewGap: { files: 0, of: 21 } }).label, 'Checks passed, not reviewed');
  assert.equal(notReviewedText({ status: 'verified', summary: { notReviewed: 'x', reviewGap: { files: 8, of: 21 } } }), 'Nobody has looked at a part of the code: x.');
  assert.equal(projectStatus('unverified', { notReviewed: 'x' }).label, 'Not verified');
});

/** @param {string} partial @param {string[]} states */
const grown = (partial, ...states) => ({ verify: { ok: true }, partial, growth: { features: states.map((state) => ({ state })) } });

test('a project with missing features is verified in part only when the builder says that nothing else is wrong', () => {
  const summary = grown('two are missing', 'kept', 'missing', 'kept', 'skipped');
  assert.deepEqual(projectStatus('unverified', summary), { label: 'Verified in part (2 of 4 features)', tone: 'warn' });
  // Green checks alone do not say it: a serious finding of the review may be open.
  assert.equal(projectStatus('unverified', { ...summary, partial: undefined }).label, 'Not verified');
  assert.equal(projectStatus('unverified', { partial: 'x' }).label, 'Not verified', 'no features are known');
  for (const status of ['verified', 'failed', 'building']) assert.doesNotMatch(projectStatus(status, summary).label, /in part/);
  assert.equal(projectStatus('unverified', { ...summary, pagesNotTried: 'x' }).label, 'Checks passed, pages not tried in a browser');
});

test('the dashboard and the builder use the same words for a project that is verified in part', () => {
  for (const [kept, of] of [[6, 8], [1, 1]]) {
    const states = Array.from({ length: of }, (_, i) => (i < kept ? 'kept' : 'missing'));
    assert.equal(projectStatus('unverified', grown('x', ...states)).label, partialLabel({ kept, of }));
  }
});

test('the notice above a project names the real reason, and leaves the general one to the rest', () => {
  const pages = { status: 'unverified', summary: { pagesNotTried: 'no browser was found' } };
  assert.equal(notVerifiedText(pages), 'Every other check passed, but nobody has opened the pages: no browser was found.');
  assert.match(notVerifiedText({ ...pages, summary: { ...pages.summary, growth: { features: [] } } }), /press "Check again"/);
  assert.match(notVerifiedText({ status: 'unverified', summary: grown('a feature is missing: F2', 'kept', 'missing') }), /passed, but a feature is missing: F2\.$/);
  for (const project of [{ status: 'unverified' }, { status: 'unverified', summary: {} }, { status: 'verified', summary: pages.summary }]) assert.equal(notVerifiedText(project), '');
});

test('the states of a feature have words, and a single step does not show the phases of a whole build', () => {
  assert.deepEqual(['kept', 'missing', 'skipped', 'odd'].map((s) => featureState(s).label), ['In the project', 'Missing', 'Skipped', 'odd']);
  const run = { kind: 'build', status: 'running', progress: { phase: 'implement' } };
  assert.deepEqual(buildPhases({ ...run, input: { step: { project: 'p' } } }), []);
  assert.deepEqual(buildPhases({ ...run, input: { check: { project: 'p' } } }), []);
  assert.ok(buildPhases({ ...run, input: { request: 'x' } }).length > 0);
});
