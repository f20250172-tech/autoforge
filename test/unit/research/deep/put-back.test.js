/** Statements against the rest that no sentence uses: who says them, and how many a reader has to read. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readerOf } from '../../../../src/research/deep/claim-words.js';
import { isRepeat, putBack } from '../../../../src/research/deep/put-back.js';
import { claimOf, documentOf } from './desk.js';

/**
 * @param {Array<{ page: string, text: string, lang?: string }>} said the first one stands in the text already
 * @param {{ origins?: Record<string, string>, question?: string, isDisputed?: boolean }} [options]
 */
function put(said, { origins = {}, question = 'What does a ticket cost?', isDisputed = true } = {}) {
  const claims = said.map(({ page, text, lang = 'en' }, i) => claimOf(`C${i + 1}`, page, text, { lang }));
  const pages = [...new Set(said.map(({ page }) => page))].map((id) =>
    documentOf(id, 'x', { origin: origins[id] ?? id }).page);
  const groups = /** @type {any[]} */ (claims.map(({ id, slot }, i) =>
    ({ id: `G${i + 1}`, slot, lead: id, claims: [id], origins: 1, classes: ['unknown'] })));
  const conflicts = isDisputed
    ? [{ slot: 'S1.1', groups: groups.map(({ id }) => id), likely: /** @type {const} */ ('open'), sentence: '' }] : [];
  const written = [{ text: said[0].text, claims: ['C1'] }, { text: 'Something else.', claims: ['C99'] }];
  return putBack(written, { leads: claims, groups, conflicts, claims, pages, reader: readerOf(question, pages) })
    .map(({ text }) => text);
}
const price = (/** @type {number} */ euros) => `A ticket costs ${euros} euros.`;

test('another page is another source, the same page and a copy of it are not', () => {
  const both = (/** @type {object} */ origins) =>
    put([{ page: 'P1', text: price(6) }, { page: 'P2', text: price(8) }], { origins });
  assert.deepEqual(both({}), [price(6), `But another source says: ${price(8)}`, 'Something else.']);
  assert.deepEqual(both({ P2: 'P1' })[1], `The same page also says: ${price(8)}`);
  assert.equal(put([{ page: 'P1', text: price(6) }, { page: 'P1', text: price(8) }])[1],
    `The same page also says: ${price(8)}`);
});

test('at most two for a point, and the second does not begin like the first', () => {
  const many = ['P2', 'P3', 'P4', 'P5'].map((page, i) => ({ page, text: price(7 + i) }));
  assert.deepEqual(put([{ page: 'P1', text: price(6) }, ...many]), [price(6), `But another source says: ${price(7)}`,
    `Another one says: ${price(8)}`, 'Something else.']);
  const same = [6, 7, 8].map((euros) => ({ page: 'P1', text: price(euros) }));
  assert.deepEqual(put(same), [price(6), `The same page also says: ${price(7)}`, price(8), 'Something else.']);
  // Only the page right before it is "the same page"; behind another one it would be read as that one.
  const mixed = [{ page: 'P1', text: price(6) }, { page: 'P2', text: price(7) }, { page: 'P1', text: price(8) }];
  assert.deepEqual(put(mixed).slice(1, 3), [`The same page also says: ${price(8)}`,
    `But another source says: ${price(7)}`]);
});

test('where several pages stand before it, the page is named', () => {
  const claims = [claimOf('C1', 'P1', 'A ticket costs 6 euros.'),
    claimOf('C2', 'P2', 'The bath is open daily.', { slot: 'S1.2' }),
    claimOf('C3', 'P1', price(8)), claimOf('C4', 'P2', 'The bath is not open daily.', { slot: 'S1.2' })];
  const pages = ['P1', 'P2'].map((id) => documentOf(id, 'x').page);
  const groups = /** @type {any[]} */ (claims.map(({ id, slot }) => ({ id: `G${id}`, slot, lead: id, claims: [id] })));
  const conflicts = /** @type {any[]} */ ([{ slot: 'S1.1', groups: ['GC1', 'GC3'], likely: 'one page', sentence: '' }]);
  const written = [{ text: 'A ticket costs 6 euros, and the bath is open daily.', claims: ['C1', 'C2'] }];
  const reader = readerOf('What?', pages);
  assert.deepEqual(putBack(written, { leads: claims, groups, conflicts, claims, pages, reader })
    .slice(1).map(({ text }) => text).toSorted(),
  [`The page on p1.example also says: ${price(8)}`, 'The page on p2.example also says: The bath is not open daily.']);
});

test('a "not" that no sentence has comes back as well; what nobody disputes stays in the evidence', () => {
  const said = [{ page: 'P1', text: price(6) }, { page: 'P2', text: 'A ticket is not needed on Mondays.' },
    { page: 'P3', text: 'Tickets are green.' }];
  assert.deepEqual(put(said, { isDisputed: false }),
    [price(6), 'But another source says: A ticket is not needed on Mondays.', 'Something else.']);
});

test('in another language the site is named instead', () => {
  const said = [{ page: 'P1', text: 'Eine Karte kostet 6 Euro.', lang: 'de' }, { page: 'P1', text: price(8) }];
  assert.equal(put(said, { question: 'Was kostet eine Karte?' })[1],
    `Bei p1.example steht auf Englisch, nicht wörtlich: ${price(8)}`);
});

test('a statement is a repetition only when another one has every word, number and "not" of it', () => {
  const told = [{ text: 'The viaduct near Marlow is 2,310 metres long and carries trains.' }];
  const is = (/** @type {string} */ text) => isRepeat({ text }, told);
  assert.equal(is('The viaduct is 2,310 metres long.'), true);
  assert.equal(is('Trains are carried by the viaduct.'), true);
  assert.equal(is('The viaduct is 2,300 metres long.'), false);
  assert.equal(is('The viaduct carries no trains.'), false);
  assert.equal(is('The viaduct is 40 metres high.'), false);
  assert.equal(is('It is.'), false, 'nothing to compare');
});
