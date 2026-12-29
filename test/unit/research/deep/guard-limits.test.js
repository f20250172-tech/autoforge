/** What a claim leaves out of its quotation, and so says of more cases, or of another time, than the page does. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { areOtherCases, limitsIn } from '../../../../src/research/deep/agreement.js';
import { guard, signsOf } from '../../../../src/research/deep/guard.js';
import { passes, refuses } from './guard-cases.js';

/** @param {string} claim @param {string} quote */
const asks = (claim, quote) => signsOf(guard(claim, quote).problems).join('\n');
const LOST = /says it for this case only/;
const TIME = /speak of another time/;

test('a limit that the claim has lost is put to the call', () => {
  assert.match(asks('The museum is free.', 'The museum is free for pupils of the town.'), LOST);
  assert.match(asks('Der Lift fährt täglich.', 'Der Lift fährt täglich, außer bei Sturm.'), LOST);
  assert.match(asks('The library lends drills.', 'The library lends drills until the end of March.'), LOST);
  assert.doesNotMatch(asks('For pupils the museum is free.', 'The museum is free for pupils.'), LOST);
  assert.doesNotMatch(asks('Pupils pay nothing.', 'The museum is free for pupils.'), LOST);
});

test('"until" is not "from"', () => {
  refuses('limit', 'The bar is open until 6 pm.', 'The bar is open from 6 pm.');
  refuses('limit', 'Das Bad ist bis 9 Uhr offen.', 'Das Bad ist ab 9 Uhr offen.');
  passes('The bar is open from 6 pm to 11 pm.', 'The bar is open from 6 pm to 11 pm.');
  passes('Das Bad ist ab 9 Uhr offen.', 'Von 9 Uhr an ist das Bad offen.');
});

test('another time than that of the quotation is put to the call', () => {
  assert.match(asks('The mill belongs to the Harmer family.', 'The mill belonged to the Harmer family.'), TIME);
  assert.match(asks('The hall was a cinema and is a shop.', 'The hall was a cinema and is a shop.') || 'none', /none/);
  assert.match(asks('Orla Finch is the mayor of Holm.', 'Orla Finch was the mayor of Holm.'), TIME);
  assert.doesNotMatch(asks('Orla Finch was the mayor of Holm.', 'Orla Finch was the mayor of Holm.'), TIME);
});

test('"that ..., is not proven" is no statement that it is so', () => {
  assert.match(asks('Der Turm wurde vom Kaiser besucht.', 'Dass der Turm vom Kaiser besucht wurde, ist nicht belegt.'),
    /not|nicht/);
});

test('a suspicion is no fact', () => {
  refuses('maybe', 'The keeper stole the bell.', 'The keeper is suspected of stealing the bell.');
  refuses('maybe', 'The keeper sold the bell.', 'The keeper allegedly sold the bell.');
  refuses('maybe', 'Der Wirt hat Steuern hinterzogen.', 'Der Wirt hat mutmaßlich Steuern hinterzogen.');
});

test('a claim that shares nearly no word with its quotation is refused', () => {
  const { ok } = guard('Goats climb steep walls easily.', 'The canteen opens every morning before the shift.');
  assert.equal(ok, false);
  passes('The canteen opens each morning.', 'The canteen opens every morning before the shift.');
});

test('the words of a limit are those of the whole sentence, and "ab" is one only before a time or an amount', () => {
  assert.deepEqual(limitsIn('A pass for Granitwerk is 9 euros.').map(({ words }) => words), [['granitwerk', '9 eur']]);
  const strict = (text) => limitsIn(text).filter(({ isStrict }) => isStrict).map(({ said }) => said);
  assert.deepEqual(strict('Das Programm legt alles lokal ab und fragt nie.'), []);
  assert.equal(strict('Der Eintritt ist frei ab 17 Uhr.').length, 1);
});

test('two answers for two cases can both be right, and one limit alone explains nothing', () => {
  const of = (text, more = {}) => /** @type {any} */ ({ text, lang: 'en', signs: [], ...more });
  assert.equal(areOtherCases(of('A pass costs 9 euros for pupils.'), of('A pass costs 14 euros for adults.')), true);
  assert.equal(areOtherCases(of('A pass costs 9 euros for pupils.'), of('A pass costs 14 euros.')), false);
  assert.equal(areOtherCases(of('A pass costs 9 euros.', { when: 'past' }), of('A pass costs 14 euros.')), true);
  assert.equal(areOtherCases(of('A pass costs 9 euros.'), of('A pass costs 14 euros.')), false);
});
