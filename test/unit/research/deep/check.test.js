/** The second look at every claim, and what becomes of one that is not covered. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkClaims, quoteUnchecked } from '../../../../src/research/deep/check.js';
import { isQuoteFrom } from '../../../../src/research/quotes.js';
import { bindClaims } from '../../../../src/research/deep/claims.js';
import { briefFor, createDesk, documentOf, slot } from './desk.js';
import { pairsIn } from './world.js';

const TEXT = '# Marbeck Viaduct\n\nThe viaduct is 2,310 metres long. Trains use it daily. It was opened in June 1987.';
const LONG = { slot: 'S1.1', sentences: [2], claim: 'The viaduct has a length of 2,310 metres.' };
const all = { covered: true, notCovered: [] };
const part = (...notCovered) => ({ covered: false, notCovered });
const verdicts = (...list) => ({ pairs: list.map((verdict, i) => ({ pair: i + 1, ...verdict })) });

/**
 * @param {import('node:test').TestContext} t
 * @param {object[]} items as the model gives them
 * @param {any[]} answers
 * @param {object} [options]
 */
async function check(t, items, answers, { size, calls = 9 } = {}) {
  const brief = briefFor('How long is the Marbeck Viaduct?', [slot('S1.1', 'length of the viaduct'),
    slot('S1.2', 'opening of the viaduct')]);
  const world = createDesk(t, { answers, brief, size });
  const document = documentOf('P1', TEXT, { title: 'Marbeck Viaduct' });
  world.study.documents = [document];
  world.study.claims = items.flatMap((item, i) => bindClaims({
    items: [item], page: document.page, text: TEXT, sentences: document.units, brief, nextId: i + 1,
  }).claims);
  assert.equal(world.study.claims.length, items.length);
  await checkClaims(world.study, { key: 'deep:check', calls, percent: 80 });
  for (const { quote } of world.study.claims) {
    for (const piece of quote.split(' [...] ')) assert.ok(isQuoteFrom(piece, TEXT), piece);
  }
  return { ...world, claims: world.study.claims };
}

test('a claim that is covered stays as it is; the call sees quote, context and claim', async (t) => {
  const { claims, asked } = await check(t, [LONG], [verdicts(all)]);
  assert.deepEqual([claims[0].support, claims[0].text], ['all', LONG.claim]);
  const [pair] = pairsIn(asked[0].prompt);
  assert.deepEqual([pair.claim, pair.quote.trim()], [LONG.claim, 'The viaduct is 2,310 metres long.']);
  assert.match(pair.page, /Marbeck Viaduct/);
});

test('ten pairs in one call, the points in turn', async (t) => {
  const first = ['So', 'Yes', 'Here', 'Now', 'Well', 'Thus', 'Also', 'Indeed', 'Then', 'Oh', 'Still', 'Again'];
  const items = first.map((word, i) => ({ ...LONG, slot: i < 4 ? 'S1.1' : 'S1.2',
    claim: `${word}, the viaduct is 2,310 metres long.` }));
  const { asked } = await check(t, items, [verdicts(...items.slice(0, 10).map(() => all)), verdicts(all, all)]);
  assert.deepEqual(asked.map(({ prompt }) => pairsIn(prompt).length), [10, 2]);
  assert.deepEqual(pairsIn(asked[0].prompt).map(({ claim }) => claim.split(',')[0]).slice(0, 5),
    ['So', 'Well', 'Yes', 'Thus', 'Here']);
});

test('a claim that is mostly not covered is dropped and listed', async (t) => {
  const { claims, study } = await check(t, [LONG], [verdicts(part('The viaduct has a length of 2,310 metres'))]);
  assert.equal(claims[0].support, 'no');
  assert.deepEqual(study.dropped, ['the quotation does not say it']);
});

test('covered in part: the sentence that is missing is added, and judged again', async (t) => {
  const item = { slot: 'S1.2', sentences: [4], claim: 'The viaduct, which trains use daily, was opened in June 1987.' };
  const { claims, asked } = await check(t, [item], [verdicts(part('trains use daily')), verdicts(all)]);
  assert.equal(claims[0].support, 'all');
  assert.match(claims[0].quote, /Trains use it daily/);
  assert.equal(asked.length, 2);
});

test('covered in part: shortened once; what is still too much becomes the quote', async (t) => {
  const item = { ...LONG, claim: 'The viaduct is 2,310 metres long and very beautiful.' };
  const short = { pairs: [{ pair: 1, claim: 'The viaduct is 2,310 metres long.' }] };
  const good = await check(t, [item], [verdicts(part('very beautiful')), short, verdicts(all)]);
  assert.deepEqual([good.claims[0].text, good.claims[0].support], ['The viaduct is 2,310 metres long.', 'all']);

  const other = { pairs: [{ pair: 1, claim: 'The length of the viaduct is 2,310 metres.' }] };
  const bad = await check(t, [item], [verdicts(part('very beautiful')), other, verdicts(part('2,310'))]);
  assert.equal(bad.claims[0].isQuote, true);
  assert.equal(bad.asked.length, 3);
  // A small run has no call for the correction.
  const small = await check(t, [item], [verdicts(part('very beautiful'))], { size: 'small' });
  assert.deepEqual([small.claims[0].isQuote, small.asked.length], [true, 1]);
});

test('a shortened claim that says something new is not taken', async (t) => {
  const item = { ...LONG, claim: 'The viaduct is 2,310 metres long and very beautiful.' };
  const { claims } = await check(t, [item],
    [verdicts(part('very beautiful')), { pairs: [{ pair: 1, claim: 'The viaduct is 9,000 metres long.' }] }]);
  assert.equal(claims[0].isQuote, true);
  assert.ok(!claims[0].text.includes('9,000'));
});

test('an answer that contradicts itself is no verdict; what nobody confirmed becomes a quote', async (t) => {
  const { claims, asked, study } = await check(t, [LONG],
    [verdicts({ covered: true, notCovered: ['a length'] }), verdicts(part('the elephant'))]);
  assert.deepEqual([claims[0].support, asked.length], ['not asked', 2]);
  quoteUnchecked(study);
  assert.equal(claims[0].isQuote, true);
});

test('no more calls than allowed, and the same sentence for two points is judged for each of them', async (t) => {
  const { asked } = await check(t, [LONG], ['x', 'x', 'x'], { calls: 1 });
  assert.equal(asked.length, 1);
  const twins = await check(t, [LONG, { ...LONG, slot: 'S1.2' }], [verdicts(all, part(LONG.claim))]);
  assert.deepEqual([twins.asked.length, twins.claims.map(({ support }) => support)], [1, ['all', 'no']]);
  assert.match(twins.asked[0].prompt, /Looked for: length of the viaduct\n[^]*Looked for: opening of the viaduct/);
});

/* ───────────── the words of the page ───────────── */

const TOWER = briefFor('How high is the Orm Tower?', [slot('S1.1', 'height of the Orm Tower', { kind: 'number' }),
  slot('S1.2', 'opening of the Orm Tower')]);
const HIGH = { slot: 'S1.1', sentences: [1], claim: 'The Orm Tower is 99 metres high.', value: '99', unit: 'metres' };

/**
 * @param {import('node:test').TestContext} t
 * @param {string} text of the page
 * @param {any[]} answers
 * @param {{ items?: object[], page?: object, calls?: number }} [options]
 */
async function look(t, text, answers, { items = [HIGH], page = {}, calls = 9 } = {}) {
  const world = createDesk(t, { answers, brief: TOWER });
  const document = documentOf('P1', text, { title: 'Orm Tower', ...page });
  world.study.documents = [document];
  world.study.claims = bindClaims({
    items, page: document.page, text, sentences: document.units, brief: TOWER, nextId: 1,
  }).claims;
  assert.equal(world.study.claims.length, items.length);
  await checkClaims(world.study, { key: 'deep:check', calls, percent: 80 });
  quoteUnchecked(world.study);
  return { ...world, claims: world.study.claims };
}

test('a claim that is word for word is looked at with the question, the title and the next sentence', async (t) => {
  const { claims, asked } = await look(t, 'The Orm Tower is 99 metres high. Many guides copy this number.',
    [verdicts({ ...all, trap: 'none' })]);
  assert.deepEqual([claims[0].support, claims[0].isQuote, asked.length], ['all', false, 1]);
  for (const shown of [/How high is the Orm Tower\?/, /Page: Orm Tower/, /Next sentence of the page: Many guides copy/,
    /Looked for: height/]) {
    assert.match(asked[0].prompt, shown);
  }
});

test('what the page calls wrong, or what is about another thing of the same name, is left out', async (t) => {
  for (const [trap, why] of [['called wrong', 'the page itself calls it wrong'], ['other thing',
    'it is about another thing than the one asked for']]) {
    const { claims, study } = await look(t, 'The Orm Tower is 99 metres high. Nobody has measured that.',
      [verdicts({ ...all, trap })]);
    assert.deepEqual([claims[0].support, study.dropped], ['no', [why]]);
  }
  const worded = await look(t, 'The Orm Tower is 99 metres high. Nobody has measured that.', [verdicts({ ...all,
    trap: 'called wrong' })],
    { items: [{ ...HIGH, claim: 'The height of the Orm Tower is 99 metres.' }] });
  assert.equal(worded.claims[0].support, 'no', 'in other words too');
});

test('without a call the next sentence decides: "that is wrong" takes the claim back', async (t) => {
  const wrong = await look(t, 'The Orm Tower is 99 metres high. That is wrong.', [], { calls: 0 });
  assert.deepEqual([wrong.claims[0].support, wrong.study.dropped], ['no', ['the page itself calls it wrong']]);
  const quoted = await look(t, 'The Orm Tower is 99 metres high. That is wrong.', [], { calls: 0, items: [{ ...HIGH,
    claim: '' }] });
  assert.equal(quoted.claims[0].support, 'no', 'a bare quotation as well');
  const silent = await look(t, 'The Orm Tower is 99 metres high. That is wrong.', [verdicts(all)]);
  assert.equal(silent.claims[0].support, 'no', 'the model did not say whether it is a trap');
  const sure = await look(t, 'The Orm Tower is 99 metres high. That is wrong.', [verdicts({ ...all, trap: 'none' })]);
  assert.equal(sure.claims[0].support, 'all', 'who understands the page goes before the rule');
  const right = await look(t, 'The Orm Tower is 99 metres high. That is a lot.', [], { calls: 0 });
  assert.equal(right.claims[0].support, 'all');
});

test('the words of the page ride along with the others, and have a call of their own only when alone', async (t) => {
  const lines = Array.from({ length: 12 }, (_, i) => `In ${1980 + i} the Orm Tower was ${50 + i} metres high.`);
  const own = lines.map((claim, i) => ({ slot: 'S1.1', sentences: [i + 1], claim }));
  const other = { slot: 'S1.2', sentences: [1], claim: 'The height of the Orm Tower in 1980 was 50 metres.' };
  const beside = await look(t, lines.join(' '), [verdicts(...Array(10).fill(all))],
    { items: [other, ...own.slice(0, 11)] });
  assert.deepEqual(beside.asked.map(({ prompt }) => pairsIn(prompt).length), [10]);
  assert.ok(beside.claims.every(({ support }) => support === 'all'), 'the others say what the page says');
  const alone = await look(t, lines.join(' '), [verdicts(...Array(10).fill(all))], { items: own });
  assert.deepEqual(alone.asked.map(({ prompt }) => pairsIn(prompt).length), [10], 'one call, not two');
});

test('a plain fact of a register needs no call', async (t) => {
  const { claims, asked } = await look(t, 'The Orm Tower is 99 metres high.', [], { page: { live: true } });
  assert.deepEqual([claims[0].support, asked.length], ['all', 0]);
});

const QUEUES = briefFor('Which job queues for Node.js are there?', [
  slot('S1.1', 'name of a job queue for Node.js', { kind: 'list' }),
  slot('S1.2', 'licence', { of: 'S1.1', kind: 'name' }),
], { kind: 'list' });
const ENTRY = 'The newest version of dock on npm is 1.2.0, published on 2026-09-01.\n\n'
  + 'The licence of dock on npm is MIT.\n\n'
  + 'The description of dock on npm is "Print the queue of your office printer".';

test('whether an entry of a register is what was asked for has to be read, with its description', async (t) => {
  const world = createDesk(t, { brief: QUEUES, answers: [{ pairs: [{ pair: 1, ...all, trap: 'none' }],
    answers: [{ pair: 1, words: '', answer: 'no', limit: '', when: 'now' }] }] });
  const document = documentOf('P1', ENTRY, { title: 'dock', url: 'https://registry.npmjs.org/dock', live: true,
    kind: 'package', class: 'data' });
  world.study.documents = [document];
  world.study.claims = bindClaims({
    items: [{ slot: 'S1.1', thing: 'dock', sentences: [1],
      claim: 'The newest version of dock on npm is 1.2.0, published on 2026-09-01.' },
      { slot: 'S1.2', thing: 'dock', sentences: [2], claim: 'The licence of dock on npm is MIT.', value: 'MIT' }],
    page: document.page, text: ENTRY, sentences: document.units, brief: QUEUES, nextId: 1,
  }).claims;
  await checkClaims(world.study, { key: 'deep:check', calls: 9, percent: 80 });
  const { claims } = world.study;
  assert.equal(world.asked.length, 1);
  assert.match(world.asked[0].prompt, /Print the queue of your office printer/);
  assert.equal(pairsIn(world.asked[0].prompt).length, 1, 'the licence needs none');
  assert.deepEqual(claims.map(({ support, isShortRight }) => [support, isShortRight]), [['all', false], ['all',
    undefined]]);
});

test('the description of an entry alone does not put it on the list', async (t) => {
  const world = createDesk(t, { brief: QUEUES, answers: [{ pairs: [{ pair: 1, ...all, trap: 'none' }],
    answers: [{ pair: 1, words: '', answer: 'not said', limit: '', when: 'now' }] }] });
  const document = documentOf('P1', ENTRY, { title: 'dock', url: 'https://registry.npmjs.org/dock', live: true,
    kind: 'package', class: 'data' });
  world.study.documents = [document];
  world.study.claims = bindClaims({
    items: [{ slot: 'S1.1', thing: 'dock', sentences: [3], claim: document.units[2].text }],
    page: document.page, text: ENTRY, sentences: document.units, brief: QUEUES, nextId: 1,
  }).claims;
  await checkClaims(world.study, { key: 'deep:check', calls: 9, percent: 80 });
  assert.deepEqual([world.asked.length, world.study.claims[0].isShortRight], [1, false]);
});

test('words that only the title has are put to the call once more, and the code does not overrule it', async (t) => {
  const brief = briefFor('How high is the tower of Paris?', [slot('S1.1', 'height of the tower of Paris',
    { kind: 'number' })]);
  const text = 'The tower was opened in 1993. It is 20 metres high. A red hat sits on it.';
  const refuse = verdicts({ ...part('in Paris'), trap: 'none' });
  const world = createDesk(t, { answers: [refuse, refuse], brief });
  const document = documentOf('P1', text, { title: 'Tower of Paris, Texas' });
  world.study.documents = [document];
  world.study.claims = bindClaims({
    items: [{ slot: 'S1.1', sentences: [2], claim: 'The tower in Paris is 20 metres high.', value: '20',
      unit: 'metres' }],
    page: document.page, text, sentences: document.units, brief, nextId: 1,
  }).claims;
  assert.equal(world.study.claims.length, 1);
  await checkClaims(world.study, { key: 'deep:check', calls: 9, percent: 80 });
  assert.equal(world.asked.length, 2);
  assert.match(world.asked[1].prompt, /Look at the page title "Tower of Paris, Texas[^"]*": is the claim covered/);
  const [claim] = world.study.claims;
  assert.ok(claim.support === 'no' || claim.isQuote, 'it is never shown as covered');
});

test('nothing is taken from under another heading to complete a quotation', async (t) => {
  const brief = briefFor('Which pools have a sauna?', [slot('S1.1', 'name of a pool with a sauna', { kind: 'list' })],
    { kind: 'list' });
  const text = '# Northbath\n\nThe pool has a sauna.\n\n# Southbath\n\nThe pool has a slide.';
  const world = createDesk(t, { answers: [verdicts({ ...part('sauna'), trap: 'none' }), verdicts({ ...all,
    trap: 'none' })], brief });
  const document = documentOf('P1', text, { title: 'Pools' });
  world.study.documents = [document];
  world.study.claims = bindClaims({
    items: [{ slot: 'S1.1', thing: 'Southbath', sentences: [4], claim: 'The pool Southbath has a sauna and a slide.' }],
    page: document.page, text, sentences: document.units, brief, nextId: 1,
  }).claims;
  await checkClaims(world.study, { key: 'deep:check', calls: 9, percent: 80 });
  for (const { quote } of world.study.claims) assert.doesNotMatch(quote, /sauna/);
});

test('an answer that contradicts itself keeps what it read for the short answer', async (t) => {
  const brief = briefFor('Is the tower open?', [slot('S1.1', 'whether the tower is open to visitors',
    { kind: 'yes or no' })]);
  const odd = { pairs: [{ pair: 1, covered: false, notCovered: [], trap: 'none' }],
    answers: [{ pair: 1, words: 'closed', answer: 'no', limit: '', when: 'now' }] };
  const text = 'The tower is closed to visitors. Tickets are sold for the museum only.';
  for (const [claim, calls] of [['The tower is closed to visitors.', 1], ['Visitors find the tower closed.', 2]]) {
    const world = createDesk(t, { answers: [odd, odd], brief });
    const document = documentOf('P1', text, { title: 'Orm Tower' });
    world.study.documents = [document];
    world.study.claims = bindClaims({ items: [{ slot: 'S1.1', sentences: [1], claim, value: 'no' }],
      page: document.page, text, sentences: document.units, brief, nextId: 1 }).claims;
    await checkClaims(world.study, { key: 'deep:check', calls: 9, percent: 80 });
    quoteUnchecked(world.study);
    const [found] = world.study.claims;
    assert.deepEqual([world.asked.length, found.text, found.value, found.isShortRight],
      [calls, 'The tower is closed to visitors.', 'no', true]);
    assert.notEqual(found.support, 'no');
  }
});

test('the thing of a row that the claim does not name is shown to the call', async (t) => {
  const brief = briefFor('Which towers are there?', [slot('S1.1', 'towers', { kind: 'list' }), slot('S1.2', 'height',
    { of: 'S1.1', kind: 'number' })], { kind: 'list' });
  const text = '# Orm Tower\n\nIt is 99 metres high and was built by the town.';
  const world = createDesk(t, { answers: [verdicts({ ...all, trap: 'none' })], brief });
  const document = documentOf('P1', text, { title: 'Towers' });
  world.study.documents = [document];
  world.study.claims = bindClaims({
    items: [{ slot: 'S1.2', thing: 'Orm Tower', sentences: [2], claim: 'It is 99 metres high.', value: '99',
      unit: 'metres' }],
    page: document.page, text, sentences: document.units, brief, nextId: 1,
  }).claims;
  await checkClaims(world.study, { key: 'deep:check', calls: 9, percent: 80 });
  assert.match(world.asked[0].prompt, /^Thing: Orm Tower$/m);
});
