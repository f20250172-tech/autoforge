// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshStart, isOvertaken, isRefusal, movedIn, outcomeLine, runOutcome, stepHeadline, wishOnList } from '../../../ui/run-outcome.js';

const KEPT = { id: 'F2', title: 'Orders', state: 'kept', statements: [] };
const LOST = { title: 'News', state: 'not kept', statements: [], why: 'The address was not stored.' };
const NO = { title: 'News', state: 'not kept', statements: [], why: 'not added, you said no' };
/** @param {...any} steps */
const stepRun = (...steps) => ({ kind: 'build', status: 'succeeded', input: { step: { project: 'p', wish: 'x' } }, output: { status: 'verified', steps } });
/** @param {any} output */
const checkRun = (output) => ({ kind: 'build', status: 'succeeded', input: { check: { project: 'p' } }, output });

test('a step that was not kept is not "Done"', () => {
  assert.deepEqual(runOutcome(stepRun(LOST)), { label: 'Not kept', tone: 'warn' });
  assert.deepEqual(runOutcome(stepRun(KEPT, LOST)), { label: '1 of 2 steps kept', tone: 'warn' });
  assert.equal(outcomeLine(stepRun(KEPT, LOST)), 'Kept: Orders · Not kept: News');
});

test('a step that was kept, and every run without steps, keeps its badge', () => {
  assert.deepEqual(runOutcome(stepRun(KEPT)), { label: 'Done', tone: 'ok' });
  assert.equal(outcomeLine(stepRun(KEPT)), 'Kept: Orders');
  for (const run of [{ status: 'succeeded', input: {}, output: { status: 'unverified' } }, { status: 'succeeded', output: null }, stepRun(), { status: 'succeeded', input: {}, output: { steps: 'odd' } }, stepRun(null)]) {
    assert.deepEqual([runOutcome(run).label, outcomeLine(run)], ['Done', '']);
  }
  // As long as it runs, or when it failed, its status counts.
  assert.equal(runOutcome({ ...stepRun(LOST), status: 'running' }).label, 'Working');
  assert.equal(runOutcome({ ...stepRun(LOST), status: 'failed' }).label, 'Failed');
});

test('the no of a person is neither a success nor a failure', () => {
  for (const step of [NO, { ...NO, why: 'other words', declined: true }]) {
    assert.deepEqual(runOutcome(stepRun(step)), { label: 'Not added', tone: 'neutral' });
    assert.equal(stepHeadline(step), 'Not added: News');
  }
  assert.equal(stepHeadline({ ...LOST, why: 'It said "you said no" to every order.' }), 'Not kept: News');
});

test('a check says what it found', () => {
  assert.deepEqual([runOutcome(checkRun({ status: 'verified' })).label, outcomeLine(checkRun({ status: 'verified' }))], ['Done', 'Result: Verified']);
  assert.deepEqual([runOutcome(checkRun({ status: 'unverified' })), outcomeLine(checkRun({ status: 'unverified' }))], [{ label: 'Problems found', tone: 'warn' }, 'Result: Not verified']);
  const partial = checkRun({ status: 'unverified', partial: 'a feature is missing', growth: { kept: 1, of: 2 } });
  assert.deepEqual([runOutcome(partial).label, outcomeLine(partial)], ['Done', 'Result: Verified in part (1 of 2 features)']);
});

test('the same work can be asked for again, but a place in a list that may have changed is not guessed', () => {
  assert.deepEqual(freshStart(stepRun()), { to: 'steps', body: { wish: 'x' } });
  assert.deepEqual(freshStart({ input: { step: { project: 'p', missing: true } } }), { to: 'steps', body: { missing: true } });
  assert.deepEqual(freshStart({ input: { step: { project: 'p', unmet: 1, wish: 'y' } } }), { to: 'steps', body: { unmet: 1, quote: 'y' } });
  assert.deepEqual(freshStart(checkRun({})), { to: 'check', body: {} });
  for (const input of [{ step: { project: 'p', unmet: 1 } }, { strike: { project: 'p', unmet: 1 } }, { request: 'x' }, undefined]) assert.equal(freshStart({ input }), null);
  assert.deepEqual([{ code: 'E_CONFLICT' }, { code: 'E_NOT_GREEN' }, null].map(isRefusal), [true, false, false]);
});

test('a run that another one has overtaken found no problems: it stored nothing', () => {
  const old = checkRun({ status: 'unverified', verify: null, outdated: true });
  assert.deepEqual([isOvertaken(old), runOutcome(old).label, outcomeLine(old)], [true, 'Done', 'Another run has stored the state of the project since']);
  const step = { ...stepRun(KEPT), output: { status: 'verified', outdated: true, steps: [KEPT] } };
  assert.equal(outcomeLine(step), 'Kept: Orders · Another run has stored the state of the project since');
  assert.equal(isOvertaken({ ...old, status: 'failed' }), false);
  assert.equal(isOvertaken(checkRun({ status: 'verified' })), false);
});

test('a run that did not come to its end names what it has moved in, and only that', () => {
  const growth = { versionBy: 'run_1', features: [{ id: 'F1', title: 'Bread', state: 'kept', run: 'run_0' }, { id: 'F2', title: 'Orders', state: 'kept', run: 'run_1' }, { id: 'F3', title: 'News', state: 'missing', run: 'run_1' }] };
  const project = { status: 'unverified', summary: { growth, knownIssues: ['The code was not reviewed: x'] } };
  const run = { id: 'run_1', kind: 'build', status: 'cancelled' };
  for (const status of ['cancelled', 'failed', 'waiting_human', 'waiting_quota', 'sleeping', 'paused']) {
    assert.deepEqual(movedIn({ ...run, status }, project), { features: ['F2 Orders'], open: ['The code was not reviewed: x'] }, status);
  }
  for (const status of ['succeeded', 'running', 'queued']) assert.equal(movedIn({ ...run, status }, project), null, status);
  assert.equal(movedIn({ ...run, id: 'run_9' }, project), null, 'it has moved nothing in');
  // Features of an older version do not name their run, but the last change does.
  assert.deepEqual(movedIn(run, { ...project, summary: { growth: { ...growth, features: [growth.features[0]] } } }), { features: [], open: [] });
  for (const other of [null, { status: 'verified', summary: {} }, { ...project, status: 'archived' }]) assert.equal(movedIn(run, other), null);
});

test('a wish stays with its step only as long as it is on the list, at the place where it is now', () => {
  const step = { ...KEPT, wishStays: { quote: 'on WhatsApp', why: 'you corrected what is built' } };
  const project = { summary: { growth: { unmet: [{ quote: 'by mail' }, { quote: 'on WhatsApp' }] } } };
  assert.deepEqual(wishOnList(step, project), { quote: 'on WhatsApp', why: 'you corrected what is built', unmet: 1 });
  assert.equal(wishOnList(step, { summary: { growth: { unmet: [{ quote: 'by mail' }] } } }), null);
  assert.equal(wishOnList(KEPT, project), null);
  assert.equal(wishOnList(step, null), null);
});

test('a tool that was built but not installed is not "Done"', () => {
  /** @param {any} output @param {any} [input] */
  const toolRun = (output, input = {}) => ({ kind: 'build', status: 'succeeded', input: { kind: 'capability', ...input }, output });
  const installed = { name: 'word-count', version: '1.0.0', installed: true };
  for (const output of [{ status: 'unverified' }, { status: 'verified', notReviewed: 'no second model' }, { status: 'verified', capability: { ...installed, installed: false } }]) {
    assert.deepEqual(runOutcome(toolRun(output)), { label: 'Not installed', tone: 'warn' });
    assert.equal(outcomeLine(toolRun(output)), 'The tool was built, but not installed. The report of the project says why.');
  }
  for (const run of [
    toolRun({ status: 'verified', capability: installed }),
    toolRun({ status: 'verified' }, { install: false }), // nobody wanted it installed
    toolRun({ status: 'verified' }, { kind: 'app' }),
    toolRun(null),
  ]) assert.deepEqual([runOutcome(run).label, outcomeLine(run)], ['Done', '']);
  // As long as it runs, or when it failed, its status counts.
  assert.equal(runOutcome({ ...toolRun(null), status: 'running' }).label, 'Working');
  assert.equal(runOutcome({ ...toolRun(null), status: 'failed' }).label, 'Failed');
});
