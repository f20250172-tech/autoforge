import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeClaims } from '../../../../src/research/deep/claims.js';
import { coverageOf, nextStep } from '../../../../src/research/deep/coverage.js';

/** @param {object} [fields] */
const briefWith = (fields = {}) => /** @type {any} */ ({
  question: 'How many?', today: '2026-12-15',
  parts: [{ id: 'S0', question: 'How many?', slots: [] }, { id: 'S1', question: 'How many?', slots: [{ id: 'S1.1', ask: 'how many', kind: 'number', key: true, maxAgeMonths: null, ...fields }] }],
});
/**
 * One claim per page. @param {Array<object>} pages @param {object} [slot] @param {(i: number) => object} [claim]
 */
function look(pages, slot = {}, claim = () => ({ value: '5' })) {
  const full = /** @type {any[]} */ (pages.map((page, i) => ({
    id: `P${i + 1}`, url: `https://site${i + 1}.example/`, class: 'unknown', origin: `P${i + 1}`, date: '2026-10-01', warning: '', ...page,
  })));
  const claims = /** @type {any[]} */ (full.map((page, i) => ({ id: `C${i + 1}`, slot: 'S1.1', text: `Text number ${i}`, page: page.id, support: 'all', signs: [], ...claim(i) })));
  const brief = briefWith(slot);
  return coverageOf(brief, mergeClaims(claims, full, brief), full, claims)[0];
}

test('without anything a point is empty', () => {
  assert.deepEqual(look([]), { slot: 'S1.1', state: 'empty', why: 'Nothing was found.', groups: [], key: true, claims: 0, origins: 0 });
});

test('one source of a reliable kind fills a point', () => {
  for (const kind of ['authority', 'study', 'data', 'maker', 'reference']) assert.equal(look([{ class: kind }]).state, 'filled', kind);
  assert.equal(look([{ class: 'study' }]).why, 'Supported by a study. No second independent source was found.');
});

test('one source of another kind does not', () => {
  for (const kind of ['press', 'community', 'shop', 'unknown']) assert.equal(look([{ class: kind }]).state, 'thin', kind);
  assert.equal(look([{ class: 'community' }]).why, 'Not certain: only one source says it, a comment or a forum post.');
});

test('two independent sources fill a point, copies do not', () => {
  const two = look([{ class: 'press' }, { class: 'unknown' }]);
  assert.deepEqual([two.state, two.origins, two.claims], ['filled', 2, 2]);
  assert.equal(two.why, 'As far as we can tell, two independent sources say the same. None of them is an official source, a study or the maker.');
  const copies = look([{ class: 'press' }, { class: 'press', origin: 'P1' }, { class: 'press', origin: 'P1' }]);
  assert.deepEqual([copies.state, copies.origins], ['thin', 1]);
  assert.equal(copies.why, 'Not certain: three pages say it, but they go back to one source, a news report.');
  assert.match(look([{ class: 'maker' }, { class: 'study' }]).why, /two independent sources say the same, among them a study and the maker or operator\.$/);
  const strong = look([{ class: 'press' }, { class: 'authority' }, { class: 'press' }]);
  assert.equal(strong.why, 'Well supported: as far as we can tell, three independent sources say the same, among them an official source.');
});

test('two sources that say different things do not support each other', () => {
  const state = look([{ class: 'press' }, { class: 'press' }], {}, (i) => ({ value: String(5 + i) }));
  assert.deepEqual([state.state, state.origins, state.claims, state.groups], ['thin', 1, 2, ['G1', 'G2']]);
});

test('for an explanation every source counts, because nobody says it with the same words', () => {
  const own = (/** @type {number} */ i) => ({ text: `An explanation of its own ${'abc'[i]}` });
  assert.equal(look([{ class: 'press' }, { class: 'press' }], { kind: 'explanation' }, own).state, 'filled');
  assert.equal(look([{ class: 'press' }, { class: 'press', origin: 'P1' }], { kind: 'explanation' }, own).state, 'thin');
  assert.equal(look([{ class: 'press' }, { class: 'study' }], { kind: 'explanation' }, own).why,
    'As far as we can tell, two independent sources write about this, among them a study. A single statement may still '
      + 'rest on only one of them.', 'not "well supported": they may say different things');
});

test('where the page itself decides, one source is enough, and the reader is told why', () => {
  const entry = { kind: 'package', class: 'data', title: 'mossy 4.2.0', url: 'https://registry.example/mossy' };
  const state = look([entry], { ask: 'newest version of the package mossy' });
  assert.deepEqual([state.state, state.origins, state.settled], ['filled', 1, true]);
  assert.equal(state.why, 'This comes from the register itself, so one source is enough.');
  const project = { kind: 'repository', class: 'maker', title: 'anna/mossy', url: 'https://github.com/anna/mossy' };
  assert.equal(look([project], { ask: 'licence of mossy' }).why,
    'This comes from the project itself, so one source is enough.');
  // Not for another package, and not for what somebody has to judge.
  for (const ask of ['newest version of the package ferny', 'why mossy 4 is faster', 'how many bugs mossy has']) {
    assert.equal(look([entry], { ask }).settled, undefined, ask);
  }
});

test('of a list every thing counts for itself', () => {
  const list = [{ id: 'S1.1', ask: 'name of a program', kind: 'list', key: true, maxAgeMonths: null },
    { id: 'S1.2', ask: 'licence of the program', kind: 'name', of: 'S1.1', key: true, maxAgeMonths: null }];
  const names = ['Plume', 'Fernpress', 'Rush'];
  const pages = /** @type {any[]} */ (names.map((name, i) => ({
    id: `P${i + 1}`, url: `https://github.com/anna/${name}`, kind: 'repository', class: 'maker', title: `anna/${name}`,
    origin: `P${i + 1}`, date: '2026-10-01', warning: '',
  })));
  const claims = /** @type {any[]} */ (names.flatMap((name, i) => [
    { id: `C${i + 1}`, slot: 'S1.1', text: `${name} is a program.`, thing: name },
    { id: `L${i + 1}`, slot: 'S1.2', text: `The licence of ${name} is MIT.`, thing: name, value: 'MIT' },
  ].map((claim) => ({ ...claim, page: `P${i + 1}`, quote: claim.text, context: '', signs: [], support: 'all' }))));
  const brief = briefWith();
  brief.parts[1].slots = list;
  const states = (/** @type {any[]} */ known) => coverageOf(brief, mergeClaims(known, pages, brief), pages, known);
  const [things, licences] = states(claims);
  assert.deepEqual([things.state, things.origins], ['filled', 1]);
  assert.equal(things.why, '3 found. Each of them is named by only one independent source.');
  assert.deepEqual([licences.state, licences.settled, licences.without], ['filled', true, []]);
  assert.equal(licences.why, 'Found for 3 of 3. This comes from the project itself, so one source is enough.');
  const [, some] = states(claims.filter(({ id }) => id !== 'L2'));
  assert.deepEqual([some.state, some.without], ['filled', ['anna/Fernpress']]);
  assert.equal(step({ coverage: [slot('filled'), { ...slot('filled'), without: ['Rush'] }] }), 'search');
});

test('a yes-or-no point without a yes or no stays open, whoever wrote what was found', () => {
  const point = { kind: 'yes or no', ask: 'whether the tool may be sold on' };
  const licence = look([{ class: 'maker' }, { class: 'data' }], point,
    () => ({ value: undefined, text: 'The licence is AGPL-3.0' }));
  assert.deepEqual([licence.state, licence.undecided, licence.origins, licence.claims], ['thin', true, 0, 2]);
  assert.equal(licence.why, 'Still open: none of the sources we read says yes or no.');
  assert.equal(step({ coverage: [licence] }), 'search', 'another round may bring the answer');
  const said = look([{ class: 'maker' }, { class: 'data' }], point,
    (i) => ({ value: ['yes', ''][i], text: ['It may be sold', 'The licence is AGPL-3.0'][i] }));
  assert.deepEqual([said.state, said.undecided, said.origins], ['filled', undefined, 1], 'the licence is no second yes');
  const now = (/** @type {object} */ claim, question = {}) =>
    look([{ class: 'maker' }], { ...point, ...question }, () => ({ value: 'yes', ...claim }));
  assert.deepEqual(['past', 'planned', 'now'].map((when) => now({ when }).undecided), [true, true, undefined]);
  assert.equal(now({ when: 'past' }, { ask: 'whether the bridge was closed in 2019' }).undecided, undefined,
    'asked about the past');
  const limited = now({ isShortRight: false });
  assert.match(limited.why, /It holds only with the limits that are named there\.$/);
  assert.doesNotMatch(now({}).why, /limits/);
});

test('what stands on a page of an old season is not certain, and the reader is told the year', () => {
  const old = look([{ class: 'maker', date: null }], {}, () => ({ value: '3', asOf: '2011' }));
  assert.deepEqual([old.state, old.why], ['thin', 'Not certain: this comes from a page of the year 2011, and it may have changed since then.']);
  assert.equal(look([{ class: 'maker', date: '2026-12-01' }], { maxAgeMonths: 12 }, () => ({ value: '3', asOf: '2011' })).origins, 0);
  assert.equal(look([{ class: 'maker' }], {}, () => ({ value: '3', asOf: '2025' })).state, 'filled', 'last year is not old');
  const both = look([{ class: 'maker' }, { class: 'press' }], {}, (i) => ({ value: String(3 + i), asOf: ['2011', ''][i] }));
  assert.match(both.why, /only one source says it, a news report/, 'the new statement counts, not the old one');
});

test('the word of the maker is called that, and another value supports nothing', () => {
  assert.equal(look([{ class: 'maker' }]).why, 'The maker or operator itself says this. No independent source was found that confirms it.');
  const entry = { kind: 'package', class: 'data', title: 'mossy 4.2.0', url: 'https://registry.example/mossy' };
  const state = look([entry, { class: 'community' }], { ask: 'newest version of the package mossy', kind: 'explanation' },
    (i) => ({ value: undefined, text: ['The newest version of mossy is 4.2.0', 'mossy 3.1 is pinned here'][i] }));
  assert.deepEqual([state.origins, state.why], [1, 'This comes from the register itself, so one source is enough.']);
});

test('what stands in a register as the description of a thing is the word of its maker', () => {
  const said = (/** @type {string} */ quote) => look([{ class: 'data' }], { kind: 'explanation' }, () => ({ quote })).why;
  assert.match(said('The description of bee on npm is "Never loses a job".'), /^The maker or operator itself says this\./);
  assert.match(said('bee 1.2.0 was published on 2026-10-01.'), /^Supported by a public register or data set\./);
});

test('a fact about each thing of a list that only the makers tell is called their word', () => {
  const pages = /** @type {any[]} */ (['bee', 'wren'].map((name, i) => ({
    id: `P${i + 1}`, url: `https://registry.example/${name}`, kind: 'package', class: 'data', title: `${name} 1.2.0`,
    origin: `P${i + 1}`, date: '2026-10-01', warning: '',
  })));
  const claims = /** @type {any[]} */ (['bee', 'wren'].flatMap((name, i) => [['S1.1', `${name} is a job queue.`],
    ['S1.2', `${name} never loses a job.`]].map(([slot, text], n) => ({ id: `C${i}${n}`, slot, text, thing: name,
    page: `P${i + 1}`, quote: `The description of ${name} on npm is "${text}".`, context: '', signs: [], support: 'all' }))));
  const brief = briefWith();
  brief.parts[1].slots = [{ id: 'S1.1', ask: 'name of a job queue', kind: 'list', key: true, maxAgeMonths: null },
    { id: 'S1.2', ask: 'reliability of the job queue', kind: 'explanation', of: 'S1.1', key: true, maxAgeMonths: null }];
  const [, fact] = coverageOf(brief, mergeClaims(claims, pages, brief), pages, claims);
  assert.equal(fact.why, 'Found for 2 of 2. Each time only the makers say this about their own thing, and nobody else confirms it.');
});

test('a point that needs a recent source is not filled by an old or undated one', () => {
  const recent = { maxAgeMonths: 12 };
  const state = (/** @type {string | null} */ date) => look([{ class: 'maker', date }], recent);
  for (const date of ['2026-01-01', '2025-12-15', '2025-12', '2026', '2025']) assert.equal(state(date).state, 'filled', date);
  for (const date of ['2025-11-30', '2024', null, '2027-05-01']) assert.equal(state(date).state, 'thin', String(date));
  assert.equal(state('2023-03-04').why, 'Not certain: this needs a recent source, and the newest one found is from 4 March 2023.');
  assert.equal(state(null).why, 'Not certain: this needs a recent source, and what was found has no date.');
  assert.equal(look([{ class: 'maker', date: null }]).state, 'filled', 'where age does not matter');
  const mixed = look([{ class: 'press', date: '2026-05-01' }, { class: 'press', date: '2020-05-01' }], recent);
  assert.deepEqual([mixed.state, mixed.origins], ['thin', 1], 'the old one does not count as a second source');
});

test('a withdrawn paper fills nothing', () => {
  const state = look([{ class: 'study', warning: 'withdrawn' }]);
  assert.deepEqual([state.state, state.origins], ['thin', 0]);
  assert.equal(state.why, 'Not certain: the source that says it was withdrawn.');
});

test('what the question takes for granted needs the same support', () => {
  assert.equal(look([{ class: 'press' }], { about: 'premise' }).state, 'thin');
  assert.equal(look([{ class: 'authority' }], { about: 'premise' }).state, 'filled');
});

/** @param {string} state @param {number} [origins] @param {object} [more] */
const slot = (state, origins = state === 'filled' ? 2 : state === 'thin' ? 1 : 0, more = {}) => /** @type {any} */ ({
  slot: 'S1.1', state, origins, claims: origins, key: true, groups: [], why: '', ...more,
});
/** @param {object} input */
const step = (input) => nextStep(/** @type {any} */ ({ size: 'large', round: 1, coverage: [slot('thin')], before: null, used: 10, ...input }));

test('there are two rounds, unless everything has independent sources after the first', () => {
  assert.equal(step({}), 'search');
  assert.equal(step({ coverage: [slot('filled', 1)] }), 'search', 'one good source is not enough to stop early');
  assert.equal(step({ coverage: [slot('filled', 1, { settled: true })] }), 'write', 'unless it is the one to decide');
  assert.equal(step({ coverage: [slot('filled'), slot('thin', 1, { key: false })] }), 'search');
  assert.equal(step({ coverage: [slot('filled'), slot('filled')] }), 'write');
  assert.equal(step({ coverage: [] }), 'search');
});

test('after two rounds the search ends when what matters is known', () => {
  assert.equal(step({ round: 2, before: [slot('thin')], coverage: [slot('filled', 1), slot('empty', 0, { key: false })] }), 'write');
  assert.equal(step({ round: 2, before: [slot('empty')], coverage: [slot('thin')] }), 'search');
});

test('a round that brought nothing for an open point is the last', () => {
  assert.equal(step({ round: 2, before: [slot('thin')], coverage: [slot('thin')] }), 'write');
  assert.equal(step({ round: 2, before: [slot('thin')], coverage: [slot('thin', 1, { claims: 4 })] }), 'search', 'more was said');
  assert.equal(step({
    round: 2, before: [slot('thin'), slot('filled', 2, { slot: 'S1.2' })], coverage: [slot('thin'), slot('filled', 5, { slot: 'S1.2' })],
  }), 'write', 'only a point that was closed already gained');
});

test('the last round and the calls that writing needs are limits', () => {
  assert.equal(step({ round: 3, before: [slot('empty')] }), 'write');
  assert.equal(step({ size: 'small', round: 2, before: [slot('empty')] }), 'write');
  assert.equal(step({ used: 58 }), 'search', '60 may be used before writing');
  assert.equal(step({ used: 59 }), 'write', 'one call is no round');
});

test('a point that asks for several things is supported only when each of them is, and says what is missing', () => {
  const ask = 'newest version, licence and number of downloads';
  const known = look([{ class: 'data' }], { ask, kind: 'explanation' },
    () => ({ text: 'Version 4 has the licence MIT.', lang: 'en' }));
  assert.equal(known.state, 'thin');
  assert.equal(known.why, 'Supported by a public register or data set. No second independent source was found. '
    + 'Nothing was found about “number of downloads”.');
  assert.deepEqual(known.lacks, { parts: ['number of downloads'], isSure: true });
  const all = look([{ class: 'data' }], { ask, kind: 'explanation' },
    () => ({ text: 'Version 4 has the licence MIT and 300 downloads a week.', lang: 'en' }));
  assert.deepEqual([all.state, all.lacks], ['filled', undefined]);
});

test('two prices of one thing are not the same answer from two sources', () => {
  const list = [{ id: 'S1.1', ask: 'name of a pool', kind: 'list', key: true, maxAgeMonths: null },
    { id: 'S1.2', ask: 'price of a ticket', kind: 'number', of: 'S1.1', key: true, maxAgeMonths: null }];
  const brief = briefWith();
  brief.parts[1].slots = list;
  const pages = /** @type {any[]} */ (['P1', 'P2'].map((id) => ({
    id, url: `https://${id}.example/`, class: 'unknown', title: '', kind: '', origin: id, date: null, warning: '',
  })));
  const state = (/** @type {string[]} */ prices) => {
    const claims = /** @type {any[]} */ ([['C1', 'S1.1', 'Northbath is a pool.', '', ''],
      ...prices.map((price, i) => [`C${i + 2}`, 'S1.2', `A ticket for Northbath is ${price} euros.`, price, 'euros'])]
      .map(([id, slotId, text, value, unit], i) => ({
        id, slot: slotId, text, value, unit, thing: 'Northbath', page: pages[Math.max(0, i - 1)].id, quote: text,
        context: '', signs: [], support: 'all', lang: 'en',
      })));
    return coverageOf(brief, mergeClaims(claims, pages, brief), pages, claims)[1];
  };
  assert.deepEqual([state(['6', '6']).state, state(['6', '6']).why],
    ['filled', 'Found for 1 of 1. Two or more independent sources say the same each time.']);
  const differing = state(['6', '8']);
  assert.deepEqual([differing.state, differing.origins], ['thin', 1]);
  assert.equal(differing.why,
    'Found for 1 of 1. Only one independent source says it each time. For 1 of them we found more than one answer.');
});
