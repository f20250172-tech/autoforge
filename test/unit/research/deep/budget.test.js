import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetFrom, callsLeft, callsUsed, newBudget, spend } from '../../../../src/research/deep/budget.js';
import { SIZES } from '../../../../src/research/deep/shapes.js';

test('reading stops where checking and writing begin', () => {
  let budget = newBudget('small'); // 15 calls, 6 kept back, 2 of them for writing
  assert.equal(callsLeft(budget, 'plan'), 9);
  assert.equal(callsLeft(budget, 'read'), 9);
  budget = spend(budget, 'plan', 2);
  budget = spend(budget, 'read', 7);
  assert.deepEqual([callsLeft(budget, 'plan'), callsLeft(budget, 'read')], [0, 0]);
  assert.deepEqual([callsLeft(budget, 'check'), callsLeft(budget, 'write')], [4, 6]);
  budget = spend(budget, 'check', 4);
  assert.deepEqual([callsLeft(budget, 'check'), callsLeft(budget, 'write')], [0, 2]);
});

test('what reading did not need is there for checking and writing', () => {
  const budget = spend(newBudget('medium'), 'plan', 3);
  assert.equal(callsLeft(budget, 'check'), 40 - 8 - 3);
  assert.equal(callsLeft(budget, 'write'), 37);
});

test('checking does not take calls from reading before they are gone', () => {
  const budget = spend(newBudget('small'), 'check', 3);
  assert.equal(callsLeft(budget, 'read'), 9);
  assert.equal(callsLeft(spend(budget, 'write', 6), 'read'), 6, 'but never more than there are');
});

test('a budget can be overdrawn, and nothing is left then', () => {
  const budget = spend(newBudget('small'), 'read', 99);
  assert.equal(callsUsed(budget), 99);
  for (const stage of /** @type {const} */ (['plan', 'read', 'check', 'write'])) assert.equal(callsLeft(budget, stage), 0);
});

test('spending gives a new budget and leaves the old one alone', () => {
  const before = newBudget('small');
  spend(before, 'read');
  assert.equal(callsUsed(before), 0);
  assert.equal(callsUsed(spend(before, 'read')), 1);
});

test('a run that goes on after a stop has the same budget again', () => {
  const steps = /** @type {const} */ ([{ stage: 'plan', calls: 2 }, { stage: 'read', calls: 1 }, { stage: 'read', calls: 2 }, { stage: 'check', calls: 0 }]);
  const budget = budgetFrom('large', steps);
  assert.deepEqual(budget, { size: 'large', used: { plan: 2, read: 3, check: 0, write: 0 } });
  assert.deepEqual(JSON.parse(JSON.stringify(budget)), budget);
});

test('in every size there is room for a first round, and writing is part of what is kept', () => {
  for (const { calls, keep, write, pages, rounds } of Object.values(SIZES)) {
    assert.ok(calls - keep > pages[0]);
    assert.ok(write < keep);
    assert.equal(pages.length, rounds);
  }
});
