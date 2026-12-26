// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freshStart, isRefusal, outcomeLine, runOutcome, stepHeadline } from '../../../ui/run-outcome.js';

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
