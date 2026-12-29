/** Whom or what a statement is about, settled before anybody checks it. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { bindClaims } from '../../../../src/research/deep/claims.js';
import { splitSentences } from '../../../../src/research/deep/sentences.js';
import { slot } from './desk.js';

const HALLS = [slot('S1.1', 'name of a climbing hall in Ardwick', { kind: 'list' }),
  slot('S1.2', 'price of a day pass', { kind: 'number', of: 'S1.1' })];

/**
 * @param {string} text of the page
 * @param {object[]} items `says` instead of the numbers of the sentences
 * @param {{ question?: string, slots?: any[], page?: object }} [about]
 */
function bind(text, items, { question = 'Which climbing halls are there in Ardwick, and what does a day pass cost?',
  slots = HALLS, page = {} } = {}) {
  const sentences = splitSentences(text);
  return bindClaims({
    items: items.map(({ says, ...item }) => ({ ...item, sentences: [says].flat()
      .map((part) => sentences.find((unit) => unit.text.includes(part)).n) })),
    page: { id: 'P1', url: 'https://town.example/page', title: '', class: 'unknown', origin: 'P1', date: null,
      warning: '', ...page },
    text, sentences, nextId: 1,
    brief: { question, kind: 'list', today: '2026-12-28', parts: [{ id: 'S1', question, slots }] },
  });
}
const hall = (name, says = `${name} `) => ({ slot: 'S1.1', thing: name, claim: `${name} is a climbing hall.`, says });
const price = (thing, says = 'A day pass') => ({ slot: 'S1.2', thing, claim: 'A day pass costs 14 euros.', value: '14',
  unit: 'euros', says });
const lastOf = ({ claims }) => claims.at(-1);

test('the title names the thing of a page about one thing', () => {
  const page = { title: 'Granitwerk Ardwick' };
  const one = bind('Granitwerk is a climbing hall. The café is open late.\n\n## Prices\n\nA day pass costs 14 euros.',
    [hall('Granitwerk'), price('')], { page });
  assert.equal(lastOf(one).thing, 'Granitwerk');
});

test('among several things the nearest one counts, also against the model; a title decides nothing', () => {
  const page = { title: 'Granitwerk Ardwick' };
  const text = 'Granitwerk is a climbing hall. Plan B is a climbing hall. A day pass costs 14 euros.';
  assert.equal(lastOf(bind(text, [hall('Granitwerk'), hall('Plan B'), price('')], { page })).thing, 'Plan B');
  assert.equal(lastOf(bind(text, [hall('Granitwerk'), hall('Plan B'), price('Granitwerk')], { page })).thing,
    undefined);
  const apart = 'Granitwerk is a climbing hall. Plan B is a climbing hall.\n\n## Prices\n\nA day pass costs 14 euros.';
  assert.equal(lastOf(bind(apart, [hall('Granitwerk'), hall('Plan B'), price('')], { page })).thing, undefined);
});

test('two sentences about two things make no statement about one of them', () => {
  const text = 'Granitwerk is a climbing hall. It lies at the canal. Plan B is a climbing hall. '
    + 'A day pass costs 14 euros.';
  const spliced = bind(text,
    [hall('Granitwerk'), hall('Plan B'), price('Granitwerk', ['Granitwerk is', 'A day pass'])]);
  assert.deepEqual([spliced.claims.length, spliced.refused.length], [2, 1]);
});

test('a quotation that jumps over the sentence about another one is none, whatever the statement says', () => {
  const about = (/** @type {string[]} */ says) => ({ slot: 'S1.2', thing: 'Granitwerk', value: '14', unit: 'euros',
    says,
    claim: 'A day pass at Granitwerk costs 14 euros.' });
  const pools = 'Granitwerk has a café. It lies at the canal. The Steinwerk opened in 1990. It has two halls. '
    + 'A day pass costs 14 euros.';
  const jumped = bind(pools, [hall('Granitwerk', 'has a café'), about(['has a café', 'A day pass'])]);
  assert.deepEqual([jumped.claims.length, jumped.refused.length], [1, 1]);
  assert.match(jumped.refused[0].why, /goes on to another one/);
  const same = pools.replace('The Steinwerk', 'The house');
  assert.equal(bind(same, [hall('Granitwerk', 'has a café'), about(['has a café', 'A day pass'])]).refused.length, 0);
  const again = pools.replace('A day pass costs', 'At Granitwerk a day pass costs');
  assert.equal(bind(again, [hall('Granitwerk', 'has a café'), about(['has a café', 'day pass costs'])]).refused.length,
    0);
});

test('another one of its kind that stands nearer takes the thing away, although no point asks for it', () => {
  const lakes = { question: 'Which lakes near Holm have a boat hire?', page: { title: 'Lake Asker' },
    slots: [slot('S1.1', 'name of a lake with a boat hire', { kind: 'list' }),
      slot('S1.2', 'price of a day pass', { kind: 'number', of: 'S1.1' })] };
  const lake = { slot: 'S1.1', thing: 'Lake Asker', claim: 'Lake Asker has a boat hire.', says: 'has a boat hire' };
  const near = bind('Lake Asker has a boat hire. Lake Brunn is close by. A day pass costs 14 euros.',
    [lake, price('Lake Asker')], lakes);
  assert.equal(lastOf(near).thing, undefined);
  assert.match(lastOf(near).signs.join(), /"Lake Brunn", which is named just before the quote: is the claim/);
  const owner = bind('Lake Asker has a boat hire. It belongs to Holm Council. A day pass costs 14 euros.',
    [lake, price('Lake Asker')], lakes);
  assert.equal(lastOf(owner).thing, 'Lake Asker', 'a council is no other lake');
});

test('a town of the same name gets its full name, and its bare number stands in no cell', () => {
  const about = { question: 'How many people live in Boston?', slots: [slot('S1.1',
    'number of people who live in Boston', { kind: 'number' })],
    page: { title: 'Boston, Lincolnshire' } };
  const item = { slot: 'S1.1', claim: 'Boston has 45,339 inhabitants.', value: '45,339', unit: 'inhabitants',
    says: '45,339' };
  const [claim] = bind('Boston has 45,339 inhabitants. The market is on Saturday.', [item], about).claims;
  assert.equal(claim.text, 'Boston (Lincolnshire) has 45,339 inhabitants.');
  assert.match(claim.signs.join(), /"Boston, Lincolnshire": is it the one that is looked for/);
  // The bare words of the page do not show which Boston it is.
  const town = bind('The town has 45,339 inhabitants. The market is on Saturday.', [{ ...item, value: '61,000',
    claim: 'Boston has 61,000 inhabitants.' }], about);
  assert.deepEqual([town.claims.length, town.refused.length], [0, 1]);
  const unnamed = bind('The town has 45,339 inhabitants. The market is on Saturday.', [{ ...item,
    claim: 'The town has 45,339 inhabitants.' }], about);
  assert.equal(unnamed.claims[0].text, 'Boston (Lincolnshire): The town has 45,339 inhabitants.');
  const asked = { ...about, question: 'How many people live in Boston, Lincolnshire?' };
  assert.equal(bind('Boston has 45,339 inhabitants. The market is on Saturday.', [item], asked).claims[0].text,
    item.claim);
});

test('a title that names several things gives nobody a full name', () => {
  const said = (/** @type {string} */ title, /** @type {string} */ text, question = 'Does Rill run on Linux?') => {
    const about = { question, slots: [slot('S1.1', 'whether it runs on Linux', { kind: 'explanation' })],
      page: { title } };
    return bind(text, [{ slot: 'S1.1', claim: 'Rill runs on Linux.', says: 'Rill runs' }], about).claims[0];
  };
  const alone = 'Rill runs on Linux. It is small.';
  for (const title of ['Rill, BrookDB, Weir', 'Rill, Brook and Weir compared', 'Rill, BrookDB']) {
    assert.equal(said(title, alone).text, 'Rill runs on Linux.', title);
  }
  const two = said('Rill, Brook', 'Rill runs on Linux. Brook runs on Windows.');
  assert.deepEqual([two.text, two.signs.filter((sign) => /same name/.test(sign))], ['Rill runs on Linux.', []]);
  // The first word of a question belongs to no name.
  assert.equal(said('Rill (text editor)', alone).text, 'Rill runs on Linux.');
  assert.equal(said('Rill (Editor)', alone, 'Is Rill good, and does it run on Linux?').text,
    'Rill (Editor) runs on Linux.');
});

test('a statement about what was asked for, from lines about a neighbour, is not replaced by its quotation', () => {
  const about = { question: 'What does a room at the Hotel Merian cost?', slots: [slot('S1.1',
    'price of a room at the Hotel Merian', { kind: 'number' })],
    page: { title: 'Rooms in Holm' } };
  const item = { slot: 'S1.1', claim: 'A room at the Hotel Merian costs 950 euros.', value: '95', unit: 'euros',
    says: '95 euros' };
  const other = bind('# Pension Lotte\n\nA room costs 95 euros. Dogs are welcome.', [item], about);
  assert.deepEqual([other.claims.length, other.refused.length], [0, 1]);
  const own = bind('# Hotel Merian\n\nA room costs 95 euros. Dogs are welcome.', [item], about);
  assert.deepEqual([own.claims.length, own.claims[0].isQuote], [1, true]);
});

test('a keyword puts a thing on the list and answers no other point', () => {
  const text = 'The newest version of quarry on npm is 2.0.1, published on 2026-08-02.\n\n'
    + 'The makers of quarry gave it the keywords "jobs, queue, mongodb".';
  const about = { question: 'Which npm packages are job queues, and do they need MongoDB?', page: { title: 'quarry',
    url: 'https://registry.npmjs.org/quarry', live: true, kind: 'package', class: 'data' },
    slots: [slot('S1.1', 'name of an npm package that is a job queue', { kind: 'list' }),
      slot('S1.2', 'whether the package needs MongoDB', { kind: 'yes or no', of: 'S1.1' }),
      slot('S1.3', 'keywords of the package', { kind: 'explanation', of: 'S1.1' })] };
  const claim = 'The makers of quarry gave it the keywords "jobs, queue, mongodb".';
  const of = (id, more = {}) => ({ slot: id, thing: 'quarry', claim, says: 'keywords', ...more });
  const { claims, refused } = bind(text, [of('S1.1'), of('S1.2', { value: 'yes' }), of('S1.3')], about);
  assert.deepEqual(claims.map((one) => one.slot), ['S1.1', 'S1.3']);
  assert.match(refused[0].why, /a keyword only says/);
  const beside = bind(text, [{ ...of('S1.2', { value: 'yes' }), says: ['newest version', 'keywords'] }], about);
  assert.ok(beside.claims.every(({ quote }) => !quote.includes('keywords')), 'nor beside another sentence');
});
