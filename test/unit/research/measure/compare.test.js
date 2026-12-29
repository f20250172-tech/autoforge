// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { MANY_MORE, compareSides, seededRandom, signFlipTest } from '../../../../src/research/measure/compare.js';
import { simulate } from './simulation.js';

/**
 * @param {number} questions
 * @param {(i: number, run: number) => number} valueOf
 * @param {number} [runs]
 */
const values = (questions, valueOf, runs = 3) => Object.fromEntries(Array.from({ length: questions }, (_, i) => [
  `q${i}`, Array.from({ length: runs }, (_run, run) => valueOf(i, run)),
]));
/** @param {any} scores @param {any} [checks] */
const side = (scores, checks = {}) => ({ scores, checks });

test('the same generator and the same seed give the same numbers', () => {
  const [a, b, c] = [seededRandom(7), seededRandom(7), seededRandom(8)].map((next) => [next(), next(), next()]);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  assert.ok(a.every((n) => n >= 0 && n < 1));
});

test('equal results are "no difference seen"', () => {
  const scores = values(24, (i) => (i % 5) / 4);
  const { verdict, difference, chance } = compareSides(side(scores), side(structuredClone(scores)));
  assert.deepEqual([verdict, difference, chance], ['no difference seen', 0, 1]);
});

test('equal versions, whose reports differ by chance, are hardly ever called better or worse', () => {
  const random = seededRandom(11);
  const measure = () => values(24, (i) => Number(random() < 0.3 + (i % 5) / 10));
  let alarms = 0;
  for (let i = 0; i < 200; i += 1) {
    if (compareSides(side(measure()), side(measure()), { flips: 500 }).verdict !== 'no difference seen') alarms += 1;
  }
  // 1 of 20 is what the limit allows; 22 of 200 would be more than twice as many.
  assert.ok(alarms <= 20, `${alarms} of 200`);
});

test('a clear gain is "better", the other way round it is "worse", and it can be repeated', () => {
  const [low, high] = [values(24, (i) => (i % 3) / 4), values(24, (i) => (i % 3) / 4 + 0.15)];
  const better = compareSides(side(low), side(high));
  assert.equal(better.verdict, 'better');
  assert.ok(better.chance <= 0.05 && Math.abs(better.difference - 0.15) < 1e-9);
  assert.deepEqual(compareSides(side(low), side(high)), better);
  assert.equal(compareSides(side(high), side(low)).verdict, 'worse');
});

test('a gain below 5 points is not called better, even when it is no chance', () => {
  const { verdict, chance, why } = compareSides(side(values(24, () => 0.5)), side(values(24, () => 0.54)));
  assert.equal(verdict, 'no difference seen');
  assert.ok(chance <= 0.05);
  assert.match(why, /smaller than 5 points/);
});

test('a question with many runs counts no more than one with a single run', () => {
  const before = { a: [0, 0, 0, 0, 0, 0], b: [1] };
  const after = { a: [1, 1, 1, 1, 1, 1], b: [0] };
  assert.equal(compareSides(side(before), side(after)).difference, 0);
});

const [LOW, HIGH] = [values(24, () => 0.4), values(24, () => 0.6)];
/** @param {number} zeros @param {number} [manyMore] */
const quotes = (zeros, manyMore = MANY_MORE.falseQuotes) => ({
  quotes: { isStrict: true, manyMore, values: values(24, (i, run) => (i + 24 * run < zeros ? 0 : 1)) },
});

test('"better" is not said with clearly more false quotations, but a single one does not take it away', () => {
  for (const [before, after, expected] of [[0, 0, 'better'], [0, 2, 'better'], [2, 3, 'better'], [5, 1, 'better']]) {
    assert.equal(compareSides(side(LOW, quotes(Number(before))), side(HIGH, quotes(Number(after)))).verdict, expected);
  }
  const { verdict, worseChecks, why } = compareSides(side(LOW, quotes(1)), side(HIGH, quotes(4)));
  assert.deepEqual([verdict, worseChecks], ['no difference seen', ['quotes']]);
  assert.match(why, /The points went up, but this got clearly worse: quotes/);
  const lost = (/** @type {number} */ n) => quotes(n, MANY_MORE.lost);
  assert.equal(compareSides(side(LOW, lost(1)), side(HIGH, lost(4))).verdict, 'better',
    'a lost report costs points as well, so it takes one more');
});

test('in a big measurement so few more are chance', () => {
  const big = (/** @type {number} */ score) => values(24, () => score, 10);
  const some = (/** @type {number} */ zeros) => ({
    quotes: { ...quotes(0).quotes, values: values(24, (i, run) => (i + 24 * run < zeros ? 0 : 1), 10) },
  });
  assert.equal(compareSides(side(big(0.4), some(5)), side(big(0.6), some(12))).verdict, 'better');
  assert.equal(compareSides(side(big(0.4), some(5)), side(big(0.6), some(16))).verdict, 'no difference seen');
});

test('nothing makes up for lost points: "worse" is said whatever got better', () => {
  const { verdict, betterChecks, why } = compareSides(side(HIGH, quotes(1)), side(LOW, quotes(0)));
  assert.deepEqual([verdict, betterChecks], ['worse', []]);
  assert.doesNotMatch(why, /got better/);
  const many = compareSides(side(HIGH, quotes(20)), side(LOW, quotes(0)));
  assert.deepEqual([many.verdict, many.betterChecks], ['worse', ['quotes']]);
  assert.match(many.why, /Only this got better: quotes/);
});

/* The rule was chosen with 4,000 and 20,000 comparisons each; the numbers in docs/MEASURING.md come from them. */
test('in a simulation the rule finds a real gain, and does not praise more false quotations', () => {
  const failures = { lost: [0.02, 0.02], falseQuotes: [0.02, 0.02] };
  const gain = simulate({ ...failures, lift: 0.606, times: 300 });
  assert.ok(Math.abs(gain.difference - 0.15) < 0.015, `the made-up gain is ${gain.difference}`);
  assert.ok(gain.better >= 0.64, `found ${gain.better}`);
  const equal = simulate({ ...failures, lift: 0, times: 300 });
  assert.ok(equal.better + equal.worse <= 0.07, `false alarms ${equal.better} ${equal.worse}`);
  const falser = simulate({ lost: [0.02, 0.02], falseQuotes: [0.02, 0.12], lift: 0.606, times: 300 });
  assert.ok(falser.better <= 0.09, `praised ${falser.better}`);
});

test('a check that also changes by chance counts only when the loss is clear', () => {
  const sources = (/** @type {number} */ few) => ({
    sources: { isStrict: false, values: values(24, (i) => (i < few ? 0 : 1)) },
  });
  assert.equal(compareSides(side(LOW, sources(0)), side(HIGH, sources(2))).verdict, 'better');
  assert.deepEqual(compareSides(side(LOW, sources(0)), side(HIGH, sources(12))).worseChecks, ['sources']);
});

test('questions that only one side has are left out and named', () => {
  const { questions, missing } = compareSides(side({ a: [1], b: [1] }), side({ a: [1], c: [1], b: [] }));
  assert.deepEqual([questions, missing], [1, ['b', 'c']]);
  assert.throws(() => compareSides(side({ a: [1] }), side({ c: [1] })), /no question for which both .* have points/);
});

test('with too many questions missing on one side nothing is said, in no direction', () => {
  const ids = Object.keys(LOW);
  const without = (/** @type {typeof LOW} */ scores, /** @type {number} */ count) => (
    Object.fromEntries(Object.entries(scores).slice(count)));
  assert.equal(compareSides(side(LOW), side(without(HIGH, 2))).verdict, 'better');
  for (const [before, after] of [[LOW, without(HIGH, 3)], [without(LOW, 3), HIGH], [HIGH, without(LOW, 3)]]) {
    const { verdict, why } = compareSides(side(before), side(after));
    assert.equal(verdict, 'cannot be said');
    assert.match(why, /no result for 3 of 24 questions/);
  }
  // The same three are missing on both sides, so only the list of all questions shows it.
  const both = [LOW, HIGH].map((scores) => ({ ...side(without(scores, 3)), questions: ids }));
  assert.equal(compareSides(both[0], both[1]).verdict, 'cannot be said');
  assert.deepEqual(compareSides(both[0], both[1]).missing, ['q0', 'q1', 'q2']);
});

test('a clear loss is said although too many questions are missing, a gain is not', () => {
  const [low, high] = [0.3, 0.9].map((value) => values(24, () => value));
  const few = (/** @type {typeof low} */ scores, count = 3) => Object.fromEntries(Object.entries(scores).slice(count));
  const loss = compareSides(side(high), side(few(low)));
  assert.equal(loss.verdict, 'cannot be said');
  assert.match(loss.why, /But in the questions for which both have .* the second one is clearly worse, by 60 points\./);
  assert.doesNotMatch(compareSides(side(low), side(few(high))).why, /But/);
  // Neither a small loss nor one that may be chance.
  assert.doesNotMatch(compareSides(side(high), side(few(values(24, () => 0.87)))).why, /But/);
  assert.doesNotMatch(compareSides(side(high), side(few(values(24, (i) => (i < 5 ? 0.3 : 0.9))))).why, /But/);
});

test('no difference at all is always chance', () => {
  assert.equal(signFlipTest([]), 1);
  assert.equal(signFlipTest([0, 0, 0]), 1);
  assert.ok(signFlipTest(Array(10).fill(0.2)) < 0.01);
});
