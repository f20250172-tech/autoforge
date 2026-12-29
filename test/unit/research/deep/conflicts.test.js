/** Why sources do not agree: the model chooses a kind, the program writes the sentence. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { explainConflicts } from '../../../../src/research/deep/conflicts.js';
import { phrasesOf } from '../../../../src/research/deep/phrases.js';
import { briefFor, claimOf, createDesk, documentOf, slot } from './desk.js';

/**
 * @param {import('node:test').TestContext} t
 * @param {any} answer
 * @param {{ years?: string[], likely?: string, kind?: string }} [options]
 */
async function explain(t, answer, { years = [], likely = 'open', kind = 'number' } = {}) {
  const world = createDesk(t, { answers: [answer], brief: briefFor('How long is the Marbeck Viaduct?', [slot('S1.1', 'length', { kind })]) });
  world.study.documents = [documentOf('P1', 'It is 200 metres long.'), documentOf('P2', 'It is 300 metres long.')];
  world.study.claims = [200, 300].map((n, i) => claimOf(`C${i + 1}`, `P${i + 1}`, `It is ${n} metres long.`, years[i] ? { year: years[i] } : {}));
  const groups = /** @type {any} */ ([{ id: 'G1', lead: 'C1' }, { id: 'G2', lead: 'C2' }]);
  const conflicts = /** @type {any} */ ([{ slot: 'S1.1', groups: ['G1', 'G2'], likely, sentence: '' }]);
  const [{ sentence }] = await explainConflicts(world.study, conflicts, groups);
  return { sentence, asked: world.asked };
}
const chosen = (/** @type {string} */ reason, more = {}) => ({ disagreements: [{ number: 1, reason, ...more }] });
const { maybe } = phrasesOf('en').disagree;

test('a sentence of the model never gets into the report', async (t) => {
  const { sentence } = await explain(t, chosen('other method', { sentence: 'One source measured from the river bed in 1901.' }));
  assert.equal(sentence, maybe['other method']);
});

test('no reason, an unknown one or a broken answer: it is not known', async (t) => {
  for (const answer of [chosen('not known'), chosen('constructor'), chosen('one source lies'), 'x', { disagreements: [{ number: 7, reason: 'other thing' }] }]) {
    assert.equal((await explain(t, answer)).sentence, '', JSON.stringify(answer));
  }
});

test('"other time" needs two times', async (t) => {
  assert.equal((await explain(t, chosen('other time'))).sentence, '');
  assert.equal((await explain(t, chosen('other time'), { years: ['1990'] })).sentence, '');
  assert.equal((await explain(t, chosen('other time'), { years: ['1990', '1990'] })).sentence, '');
  assert.equal((await explain(t, chosen('other time'), { years: ['1990', '2005'] })).sentence, maybe['other time']);
  const dates = await explain(t, chosen('other time'), { years: ['1990', '2005'], kind: 'date' });
  assert.equal(dates.sentence, '', 'two dates are the disagreement and not its reason');
});

test('what one page says twice is not put to the model', async (t) => {
  assert.equal((await explain(t, chosen('other thing'), { likely: 'one page' })).asked.length, 0);
});
