// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPhases, featureState, goneText, overallStatus, phaseLabel, projectRemarks, projectStatus, runStatus } from '../../../ui/status.js';
import { partialLabel } from '../../../src/builder/growth.js';
import { RUN_STATUSES } from '../../../src/core/schema.js';
import { notReviewedText, notVerifiedText, openReasons, otherIssues } from '../../../ui/views/project.js';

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

test('no combination of what is open hides a part of it: label, remarks and notice together say all', () => {
  const REVIEW = 'the reviewing model gave no usable answer';
  const PAGES = 'no browser was found';
  const PARTIAL = 'a wish of the request is in no feature: "WhatsApp"';
  /** What the builder stores as known issues, with one that nothing else on the page says. @param {any} s @param {string} label */
  const issues = (s, label) => [
    ...(s.pagesNotTried ? [`Checks passed, pages not tried in a browser: ${PAGES}`] : []),
    ...(s.notReviewed ? [s.pagesNotTried ? `${s.reviewGap ? 'Not all of the code was' : 'The code was not'} reviewed: ${REVIEW}` : `Checks passed, ${label}: ${REVIEW}`] : []),
    'Review (medium) in a.js: slow',
  ];
  let seen = 0;
  for (const partial of ['', PARTIAL]) for (const pagesNotTried of ['', PAGES]) for (const notReviewed of ['', REVIEW]) for (const reviewGap of notReviewed ? [undefined, { files: 2, of: 5 }, { files: 0, of: 5 }] : [undefined]) {
    if (partial && pagesNotTried) continue; // the builder sets "partial" only when no check was left out
    const status = partial || pagesNotTried ? 'unverified' : 'verified';
    const gap = reviewGap?.files ? '2 of 5 source files not reviewed' : 'not reviewed';
    /** @type {any} */
    const summary = { growth: { features: [{ state: 'kept' }], unmet: partial ? [{ quote: 'WhatsApp' }] : [] }, partial, pagesNotTried, notReviewed, reviewGap };
    summary.knownIssues = issues(summary, gap);
    const where = JSON.stringify({ partial, pagesNotTried, notReviewed, reviewGap });
    const short = [projectStatus(status, summary).label, ...projectRemarks(status, summary)].join(' | ');
    const long = openReasons({ status, summary }).join(' ');
    assert.equal(/review|judged/.test(short), Boolean(notReviewed), `${where}: ${short}`);
    assert.equal(/pages not tried/.test(short), Boolean(pagesNotTried), `${where}: ${short}`);
    assert.equal(/1 wish not built/.test(short), Boolean(partial), `${where}: ${short}`);
    for (const [open, words] of [[notReviewed, REVIEW], [pagesNotTried, PAGES], [partial, PARTIAL]]) assert.equal(long.split(words).length - 1, open ? 1 : 0, `${where}: ${long}`);
    assert.deepEqual(otherIssues({ status, summary }), ['Review (medium) in a.js: slow'], `${where}: known problems`);
    if (!partial && !pagesNotTried && !notReviewed) assert.equal(short, 'Verified', 'nothing is open, so nothing is added');
    seen += 1;
  }
  assert.equal(seen, 12);
});

test('a release that a person refused is the reason that is said, once; without a refusal nothing is said about it', () => {
  const issue = 'A person did not approve the release: the colours';
  const summary = { verify: { ok: true }, growth: { features: [{ state: 'kept' }], unmet: [] }, releaseRefused: { at: 1, comment: 'the colours' }, knownIssues: [issue, 'Review (medium) in a.js: slow'] };
  assert.deepEqual(openReasons({ status: 'unverified', summary }), ['A person did not approve the release: "the colours". The next step that is kept asks again; a new check does not.']);
  assert.deepEqual(otherIssues({ status: 'unverified', summary }), ['Review (medium) in a.js: slow']);
  assert.match(openReasons({ status: 'unverified', summary: { releaseRefused: { at: 1, comment: '' } } })[0], /^A person did not approve the release\. /);
  // Approved since, or a project of an older version that has only the issue.
  assert.deepEqual(openReasons({ status: 'verified', summary }), []);
  assert.deepEqual(otherIssues({ status: 'unverified', summary: { ...summary, releaseRefused: undefined } }), summary.knownIssues);
});

test('features that are missing next to pages that nobody opened are said too', () => {
  const growth = { features: [{ state: 'kept' }, { state: 'missing' }, { state: 'skipped' }], unmet: [{ quote: 'a' }, { quote: 'b' }] };
  assert.deepEqual(projectRemarks('unverified', { pagesNotTried: 'x', growth }), ['2 of 3 features missing', '2 wishes not built']);
  assert.match(notVerifiedText({ status: 'unverified', summary: { pagesNotTried: 'x', growth } }), /Also: 2 of 3 features missing, 2 wishes not built\.$/);
  assert.deepEqual(projectRemarks('unverified', { ...grown('x', 'kept', 'missing'), growth }), ['2 wishes not built'], 'the label counts the features itself');
});

test('a project that does not claim that its checks passed keeps its plain label and its known problems', () => {
  const summary = { notReviewed: 'x', knownIssues: ['The code was not reviewed: x', '[tests] 2 fail'], growth: { features: [{ state: 'missing' }], unmet: [{ quote: 'a' }] } };
  for (const status of ['unverified', 'failed', 'building', 'archived']) {
    assert.deepEqual([projectRemarks(status, summary), openReasons({ status, summary })], [[], []], status);
    assert.deepEqual(otherIssues({ status, summary }), summary.knownIssues, 'nothing else on the page says it');
  }
});

test('summaries of older projects have nothing to add and break nothing', () => {
  for (const summary of [undefined, null, {}, { growth: null }, { growth: {} }, { growth: { features: null, unmet: null } }, { growth: { features: [null, {}] }, partial: 'x', pagesNotTried: 'y' }]) {
    for (const status of ['verified', 'unverified', 'failed', undefined]) {
      assert.ok(Array.isArray(projectRemarks(status, summary)) && Array.isArray(openReasons({ status, summary })) && Array.isArray(otherIssues({ status, summary })));
      assert.ok(projectStatus(status, summary).label);
    }
  }
  assert.deepEqual(projectRemarks('verified', {}), []);
});

test('a build in steps shows which feature of how many it is at, whatever it does for it', () => {
  const growth = { features: [{ id: 'F1', title: 'Order', state: 'kept', attempts: 1 }, { id: 'F2', title: 'Hours', state: 'missing', attempts: 2 }, { id: 'F3', title: 'News', state: 'missing', attempts: 0 }] };
  const run = { kind: 'build', status: 'running', input: { mode: 'scratch' } };
  /** @param {any} progress @param {any} [patch] */
  const phases = (progress, patch = {}) => buildPhases({ ...run, progress, ...patch }, [{ key: 'spec' }], growth);
  for (const progress of [
    { phase: 'generate', detail: 'F3 of 3 features: News' }, { phase: 'step', detail: 'F3 News: writing the tests' },
    { phase: 'repair', detail: 'round 1: 2 failed' }, // names no feature: F2 was tried, so F3 is at work
  ]) {
    assert.deepEqual(phases(progress).map((p) => p.state), ['done', 'done', 'done', 'current', 'todo'], progress.phase);
    assert.equal(phases(progress)[3].label, 'Build the features: 3 of 3, News', progress.phase);
  }
  assert.equal(phases({ phase: 'step', detail: 'F1 Order: checking' }, { status: 'failed' })[3].state, 'stopped');
  assert.deepEqual(phases({ phase: 'package' }).map((p) => p.state), ['done', 'done', 'done', 'done', 'current']);
  // Without the list of features the place in the build is still right.
  assert.equal(buildPhases({ ...run, progress: { phase: 'step', detail: 'F1 x' } })[3].label, 'Build the features');
  assert.deepEqual(['generate', 'step', 'implement'].map(phaseLabel), ['Build a feature', 'Build a feature', 'Write the code']);
  // A build in one piece never names features.
  assert.ok(buildPhases({ ...run, progress: { phase: 'repair', detail: 'round 1' } }).some((p) => p.id === 'implement' && p.state === 'done'));
  assert.deepEqual(buildPhases({ ...run, input: { strike: { project: 'p', unmet: 0 } }, progress: { phase: 'done' } }), []);
});

test('an open question about the release has a label of its own, and hides nothing else that is open', () => {
  const issue = 'The release is open: nobody has decided yet whether it may be released. Its run asks when it goes on, and so does the next step that is kept';
  const summary = { verify: { ok: true }, growth: { features: [{ state: 'kept' }], unmet: [] }, releaseOpen: { run: 'run_1' }, knownIssues: [issue, 'Review (medium) in a.js: slow'] };
  const project = { status: 'unverified', summary };
  assert.deepEqual(projectStatus('unverified', summary), { label: 'Checks passed, release not decided', tone: 'warn' });
  assert.deepEqual([projectRemarks('unverified', summary), openReasons(project).length], [[], 1]);
  assert.match(openReasons(project)[0], /^Nobody has decided yet whether it may be released\. .*A new check does not ask\.$/);
  assert.deepEqual(otherIssues(project), ['Review (medium) in a.js: slow'], 'said once');
  // Everything else stays visible beside it.
  const more = { ...summary, notReviewed: 'x', growth: { features: [{ state: 'kept' }, { state: 'missing' }], unmet: [{ quote: 'a' }] } };
  assert.deepEqual(projectRemarks('unverified', more), ['1 of 2 features missing', '1 wish not built', 'not reviewed']);
  assert.deepEqual(projectRemarks('unverified', { ...summary, verify: { ok: false }, pagesNotTried: 'x' }), ['release not decided'], 'pages come first when they are open as well');
  // It claims that the checks passed, so it is not used when they did not, or when a serious finding or a no of a person is there.
  for (const other of [{ verify: { ok: false } }, { verify: null }, { releaseRefused: { at: 1, comment: '' } }, { growth: { features: [{ state: 'kept', open: ['Orders are lost'] }] } }]) {
    assert.equal(projectStatus('unverified', { ...summary, ...other }).label, 'Not verified', JSON.stringify(other));
  }
  assert.equal(projectStatus('verified', { verify: { ok: true } }).label, 'Verified');
  assert.deepEqual(otherIssues({ status: 'unverified', summary: { ...summary, releaseOpen: undefined } }), summary.knownIssues, 'without the field nothing else says it');
});
