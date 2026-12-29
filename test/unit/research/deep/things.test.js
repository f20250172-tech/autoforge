/** Which thing of a list a statement is about: names come from pages and models, and both write what they like. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindClaims, mergeClaims } from '../../../../src/research/deep/claims.js';
import { splitSentences } from '../../../../src/research/deep/sentences.js';
import { answerIn, canBeName, sortRows, thingsOf } from '../../../../src/research/deep/things.js';
import { briefFor, claimOf, documentOf, slot } from './desk.js';

const LIST = slot('S1.1', 'name of an open source program that turns notes into a website', { kind: 'list' });
const LICENCE = slot('S1.2', 'software licence of the program', { kind: 'name', of: 'S1.1', label: 'Licence' });
const CHANGE = slot('S1.3', 'date of the last change', { kind: 'date', of: 'S1.1', label: 'Last change' });
const brief = briefFor('Which open source programs turn notes into a website, and which licence does each have?',
  [LIST, LICENCE, CHANGE]);
const repository = (id, name) => documentOf(id, 'x', {
  kind: 'repository', title: `${name}: a program`, url: `https://github.com/${name}`, class: 'maker',
}).page;
const web = (id, title = `Page ${id}`) => documentOf(id, 'x', { title }).page;

/** @param {any[]} claims @param {any[]} pages */
const things = (claims, pages) => Object.fromEntries(thingsOf(brief, claims, pages));
const rows = (claims, pages) => sortRows(brief, mergeClaims(claims, pages, brief), claims, pages).rows;

test('a price beside the name of another thing goes to no row, unless the checking call confirms it', () => {
  const price = slot('S1.2', 'price of a day ticket', { kind: 'number', of: 'S1.1', label: 'Ticket' });
  const pools = briefFor('Which pools in Fennwick have a sauna, and what does a day ticket cost?',
    [slot('S1.1', 'names of pools with a sauna', { kind: 'list' }), price]);
  const rowOf = (/** @type {string} */ text, more = {}) => {
    const { page } = documentOf('P1', text, { title: 'Northbath - pools of Fennwick' });
    const sentences = splitSentences(text);
    // Read by the real code, so that this fails as well when its doubts get other words.
    const { claims } = bindClaims({ page, text, sentences, brief: pools, nextId: 1, items: [
      { slot: 'S1.1', sentences: [1], claim: 'The Northbath has a sauna.', thing: 'Northbath' },
      { slot: 'S1.2', sentences: [sentences.length], claim: 'A day ticket costs 9 euros.', value: '9',
        unit: 'euros' }] });
    assert.deepEqual(claims.map(({ thing }) => thing), ['Northbath', 'Northbath']);
    return thingsOf(pools, claims.map((claim) => ({ ...claim, support: 'all', ...more })), [page]).get('C2');
  };
  const beside = 'The Northbath has a sauna. The Harbour Pool is next door. A day ticket costs 9 euros.';
  assert.equal(rowOf(beside), '', 'nobody said that it is about the Northbath');
  assert.equal(rowOf(beside, { isShortRight: false }), '');
  assert.equal(rowOf(beside, { isShortRight: true }), 'Northbath');
  assert.equal(rowOf('The Northbath has a sauna. It is open all year. A day ticket costs 9 euros.'), 'Northbath');
});

test('a date, a number, a licence, an address or a "yes" is no name of a thing', () => {
  for (const no of ['EUPL-1.2', 'Apache-2.0', 'MIT', 'MIT License', 'GPL-3.0-or-later', 'the Unlicense', '2026-12-25',
    '25 December 2026', 'December 2026', '3 months', '41 metres', '1.4', 'yes', 'No', 'unknown', '',
    'https://example.org/x']) assert.equal(canBeName(no), false, no);
  for (const yes of ['Zola', 'getzola/zola', 'Python 3', 'mdblog.rs', 'Nordhuk', '11ty', 'Mitten', 'Apache Lucene',
    'BSDiff', 'Notes 2']) assert.equal(canBeName(yes), true, yes);
});

test('on a page about one program every statement is about that program, whatever the model calls it', () => {
  const claims = [
    claimOf('C1', 'P1', 'mossworks/plume turns notes into a website.', { thing: 'mossworks/plume' }),
    claimOf('C2', 'P1', 'mossworks/plume has the licence EUPL-1.2.', { thing: 'EUPL-1.2' }),
    claimOf('C3', 'P1', 'It was changed on 25 December 2026.', { thing: '2026-12-25' }),
    claimOf('C4', 'P1', 'The licence is EUPL-1.2.', { slot: 'S1.2', value: 'EUPL-1.2', thing: 'EUPL-1.2' }),
    claimOf('C5', 'P1', 'It works like Fernpress.', { thing: 'Fernpress' }),
  ];
  assert.deepEqual(things(claims, [repository('P1', 'mossworks/plume')]), {
    C1: 'mossworks/plume', C2: 'mossworks/plume', C3: 'mossworks/plume', C4: 'mossworks/plume', C5: 'Fernpress',
  });
});

test('one program with three spellings is one thing, two of the same name are two', () => {
  const claims = [
    claimOf('C1', 'P1', 'mossworks/plume turns notes into a website.', { thing: 'mossworks/plume' }),
    claimOf('C2', 'P2', 'Plume makes a website of notes.', { thing: 'Plume' }),
    claimOf('C3', 'P3', 'The licence of plume.js is MIT.', { slot: 'S1.2', thing: 'plume.js', value: 'MIT' }),
    claimOf('C4', 'P4', 'anna/quill turns notes into a website.', { thing: 'anna/quill' }),
    claimOf('C5', 'P5', 'berta/quill turns notes into a website.', { thing: 'berta/quill' }),
    claimOf('C6', 'P2', 'Quill is another one.', { thing: 'Quill' }),
  ];
  const pages = ['P1', 'P2', 'P3', 'P4', 'P5'].map((id) => web(id));
  assert.deepEqual(things(claims, pages), {
    C1: 'mossworks/plume', C2: 'mossworks/plume', C3: 'mossworks/plume',
    C4: 'anna/quill', C5: 'berta/quill', C6: 'Quill',
  });
});

test('a name in a register belongs to the project that the register calls its home, and to no copy of it', () => {
  // A copy in another programming language has the same name on the site for code.
  const entry = (/** @type {string} */ home) => ({ ...documentOf('P1', 'x', {
    kind: 'package', title: 'plume-press 2.0.0 (npm)', url: 'https://www.npmjs.com/package/plume-press', class: 'data',
  }).page, ...(home && { home }) });
  const claims = [
    claimOf('C1', 'P1', 'plume-press turns notes into a website.', { thing: 'plume-press' }),
    claimOf('C2', 'P2', 'mona/plume_press_rs is a copy in Rust that turns notes into a website.',
      { thing: 'mona/plume_press_rs' }),
  ];
  const pages = (/** @type {string} */ home) => [entry(home), repository('P2', 'mona/plume_press_rs')];
  assert.deepEqual(things(claims, pages('mossworks/press')), { C1: 'plume-press', C2: 'mona/plume_press_rs' });
  assert.equal(things(claims, pages('mona/plume_press_rs')).C1, 'mona/plume_press_rs', 'this one is its home');
  assert.equal(things(claims, pages('')).C1, 'plume-press', 'without a home nobody says that the two belong together');
});

test('two packages of a register are two things, however alike their names are', () => {
  const entry = (/** @type {string} */ id, /** @type {string} */ name) => documentOf(id, 'x', {
    kind: 'package', title: `${name} 1.0.0 (npm)`, url: `https://www.npmjs.com/package/${name}`, class: 'data' }).page;
  const reads = (/** @type {string} */ id, /** @type {string} */ page, /** @type {string} */ thing) =>
    claimOf(id, page, `${thing} turns notes into a website.`, { thing });
  const claims = [reads('C1', 'P1', 'sheetly'), reads('C2', 'P2', 'program-sheetly'), reads('C3', 'P3', 'Sheetly'),
    reads('C4', 'P4', 'anna/sheetly')];
  // "Program" is a word of the question and says nothing in a name that a person wrote. In a register it does.
  assert.deepEqual(things(claims, [entry('P1', 'sheetly'), entry('P2', 'program-sheetly'), web('P3'),
    repository('P4', 'anna/sheetly')]), { C1: 'sheetly', C2: 'program-sheetly', C3: 'sheetly', C4: 'anna/sheetly' });
});

test('without a name of its own a statement belongs to the one known thing that it names itself', () => {
  const claims = [
    claimOf('C1', 'P1', 'Plume turns notes into a website.', { thing: 'Plume' }),
    claimOf('C2', 'P1', 'Plume Pro turns notes into a website.', { thing: 'Plume Pro' }),
    claimOf('C3', 'P2', 'The licence of Plume Pro is MIT.', { slot: 'S1.2', value: 'MIT' }),
    claimOf('C4', 'P2', 'The licence is MPL-2.0.', { slot: 'S1.2', value: 'MPL-2.0', context: 'About Plume\nPlume' }),
    claimOf('C5', 'P2', 'The licence is ISC.', { slot: 'S1.2', value: 'ISC', context: 'About licences' }),
  ];
  assert.deepEqual(things(claims, [web('P1'), web('P2')]),
    { C1: 'Plume', C2: 'Plume Pro', C3: 'Plume Pro', C4: '', C5: '' }, 'nobody checked that the heading is meant');
});

test('a row for each thing, with the facts about it from every source; a fact without a thing makes none', () => {
  const claims = [
    claimOf('C1', 'P1', 'mossworks/plume turns notes into a website.', { thing: 'mossworks/plume' }),
    claimOf('C2', 'P2', 'The licence of Plume is EUPL-1.2.', { slot: 'S1.2', thing: 'Plume', value: 'EUPL-1.2' }),
    claimOf('C3', 'P3', 'Fernpress turns notes into a website and has the licence MIT.', { thing: 'Fernpress' }),
    claimOf('C4', 'P3', 'The licence is Apache-2.0.', { slot: 'S1.2', value: 'Apache-2.0' }),
    claimOf('C5', 'P3', 'Rush turns notes into a website.', { thing: 'Rush' }),
    claimOf('C6', 'P2', 'The licence of Sedge is MIT.', { slot: 'S1.2', thing: 'Sedge', value: 'MIT' }),
  ];
  const found = rows(claims, [repository('P1', 'mossworks/plume'), web('P2'), web('P3')]);
  assert.deepEqual(found.map(({ name, claims: ids, cells }) => [name, ids, Object.fromEntries(cells)]).map(
    ([name, ids, cells]) =>
      [name, ids, Object.entries(cells).map(([id, cell]) => [id, cell.claims, cell.groups.length])]), [
    ['mossworks/plume', ['C1'], [['S1.2', ['C2'], 1]]],
    // What the statement for another point says is not "not found".
    ['Fernpress', ['C3'], [['S1.2', ['C3'], 0]]],
    ['Rush', ['C5'], []],
  ]);
});

test('two programs with one licence are two statements, and their dates do not contradict each other', () => {
  const claims = ['Plume', 'Fernpress'].flatMap((name, i) => [
    claimOf(`C${3 * i + 1}`, `P${i + 1}`, `${name} turns notes into a website.`, { thing: name }),
    claimOf(`C${3 * i + 2}`, `P${i + 1}`, 'The licence is MIT.', { slot: 'S1.2', thing: name, value: 'MIT' }),
    claimOf(`C${3 * i + 3}`, `P${i + 1}`, `The last change was in 202${i}.`,
      { slot: 'S1.3', thing: name, value: `202${i}` }),
  ]);
  const groups = mergeClaims(claims, [web('P1'), web('P2')], brief);
  assert.deepEqual(groups.filter(({ slot: id }) => id === 'S1.2').map(({ thing, claims: ids }) => [thing, ids]),
    [['Plume', ['C2']], ['Fernpress', ['C5']]]);
  assert.equal(groups.length, 6);
});

test('the short answer of a statement about one thing, where the model gave none', () => {
  for (const [text, kind, answer] of [
    ['The licence of anna/plume is MIT.', 'explanation', 'MIT'],
    ['Die Lizenz von Plume ist EUPL-1.2.', 'name', 'EUPL-1.2'],
    ['Plume is 41 metres high.', 'number', '41 metres high'],
    ['The code of anna/plume was last changed on 2026-04-13.', 'date', '2026-04-13'],
    ['Plume was started on 3 May 2020 and last changed on 4 May 2021.', 'date', ''],
    ['Plume turns notes into a website.', 'explanation', ''], ['The licence of Fernpress is MIT.', 'explanation', ''],
    ['Plume is free. It may be sold as well.', 'explanation', ''],
    [`Plume is ${'very '.repeat(20)}old.`, 'explanation', ''],
    // As the entries of registers are worded: with the version, and with the name of the register.
    ['The licence of plume 2.1.0 is MIT.', 'name', 'MIT'],
    [`The description of plume on npm is "Notes ${'and pages '.repeat(9)}for all".`, 'explanation',
      `"Notes ${'and pages '.repeat(9)}for all"`],
  ]) assert.equal(answerIn(text, kind, ['', 'anna/plume']), answer, text);
});

test('what every source calls none of the things asked for, or what fails a condition, is no row', () => {
  const active = { ...CHANGE, condition: 'actively maintained' };
  const wanted = briefFor('Which open source programs turn notes into a website and are actively maintained?',
    [LIST, active]);
  const claims = [
    claimOf('C1', 'P1', 'Plume turns notes into a website.', { thing: 'Plume' }),
    claimOf('C2', 'P1', 'Sedge does not turn notes into a website.', { thing: 'Sedge' }),
    claimOf('C3', 'P1', 'Rush turns notes into a website.', { thing: 'Rush' }),
    claimOf('C4', 'P1', 'Rush was last changed in May 2022.', { slot: 'S1.3', thing: 'Rush', value: 'May 2022' }),
    claimOf('C5', 'P1', 'Reed does not turn notes into a website.', { thing: 'Reed' }),
    claimOf('C6', 'P2', 'Reed makes websites of notes.', { thing: 'Reed' }),
    claimOf('C7', 'P1', 'Fern needs no database and turns notes into a website.', { thing: 'Fern' }),
  ];
  const pages = [web('P1'), web('P2')];
  const { rows: fit, leftOut } = sortRows(wanted, mergeClaims(claims, pages, wanted), claims, pages);
  assert.deepEqual(fit.map(({ name, open }) => [name, ...open]),
    [['Plume', 'S1.3'], ['Reed', 'S1.3'], ['Fern', 'S1.3']],
    'where sources do not agree it stays, and what nobody can tell is open');
  assert.deepEqual(leftOut.map(({ name, claims: ids, why, condition, date }) => [name, ids, why, condition, date]),
    [['Sedge', ['C2'], 'other', '', ''], ['Rush', ['C4'], 'old', 'actively maintained', '2022-05']]);
});

test('whether a thing is one of those asked for is told by the checking call before the words of the page', () => {
  const claims = [
    claimOf('C1', 'P1', 'Plume turns no notes into a website without a click.', { thing: 'Plume', isShortRight: true }),
    claimOf('C2', 'P1', 'Sedge shows notes of birds.', { thing: 'Sedge', isShortRight: false }),
    claimOf('C3', 'P1', 'Reed turned notes into a website until 2021.', { thing: 'Reed' }),
    claimOf('C4', 'P1', 'Rush will turn notes into a website.', { thing: 'Rush', when: 'planned' }),
    claimOf('C5', 'P1', 'Fern turned notes into a website until 2021.', { thing: 'Fern' }),
    claimOf('C6', 'P2', 'Fern turns notes into a website.', { thing: 'Fern' }),
  ];
  const pages = [web('P1'), web('P2')];
  const { rows: fit, leftOut } = sortRows(brief, mergeClaims(claims, pages, brief), claims, pages);
  assert.deepEqual(fit.map(({ name }) => name), ['Plume', 'Fern'], 'one source that says it of today is enough');
  assert.deepEqual(leftOut.map(({ name, why, claims: ids }) => [name, why, ids]),
    [['Sedge', 'other', ['C2']], ['Reed', 'past', ['C3']], ['Rush', 'planned', ['C4']]]);
});

test('what the own entry of a thing says about its end comes before the day of its last change', () => {
  const active = { ...CHANGE, condition: 'actively maintained' };
  const wanted = briefFor('Which open source programs turn notes into a website and are actively maintained?',
    [LIST, active]);
  const archived = (/** @type {string} */ name) =>
    `The repository ${name} is archived: its owner no longer changes it.`;
  const pages = [
    { ...repository('P1', 'mossworks/plume'), warning: archived('mossworks/plume') },
    { ...documentOf('P2', 'x', { kind: 'package', title: 'rush 2.0.0 (npm)', url: 'https://npmjs.com/package/rush' })
      .page, home: 'anna/rush' },
    { ...repository('P3', 'anna/rush'), warning: archived('anna/rush') },
    { ...repository('P4', 'berta/reed'), warning: archived('berta/reed') },
  ];
  const claims = [
    claimOf('C1', 'P1', 'mossworks/plume turns notes into a website.', { thing: 'mossworks/plume' }),
    claimOf('C2', 'P1', 'mossworks/plume was last changed on 1 November 2026.',
      { slot: 'S1.3', thing: 'mossworks/plume', value: '1 November 2026' }),
    claimOf('C3', 'P2', 'rush turns notes into a website.', { thing: 'rush' }),
    claimOf('C4', 'P2', 'rush was last changed on 1 November 2026.',
      { slot: 'S1.3', thing: 'rush', value: '1 November 2026' }),
    claimOf('C5', 'P3', 'The licence is MIT.', {}),
    claimOf('C6', 'P2', 'fern turns notes into a website.', { thing: 'fern' }),
  ];
  const sorted = (/** @type {any} */ asked) => sortRows(asked, mergeClaims(claims, pages, asked), claims, pages);
  const { rows: fit, leftOut } = sorted(wanted);
  assert.deepEqual(fit.map(({ name }) => name), ['fern'], 'the entry of another one says nothing about it');
  assert.deepEqual(leftOut.map(({ name, why, state, claims: ids }) => [name, why, state, ids]), [
    ['mossworks/plume', 'ended', 'archived', ['C1']],
    ['anna/rush', 'ended', 'archived', ['C5']], // the register calls P3 the home of its code
  ]);
  // Nobody asked for it: it counts, and the reader is told.
  assert.deepEqual(sorted(brief).rows.map(({ name, ended }) => [name, ended?.state ?? '']),
    [['mossworks/plume', 'archived'], ['anna/rush', 'archived'], ['fern', '']]);
});

test('who asks for packages gets the name that the register has, and not that of the repository', () => {
  const entry = { ...documentOf('P1', 'x', { kind: 'package', title: 'sheetly 1.5.4 (npm)',
    url: 'https://www.npmjs.com/package/sheetly' }).page, home: 'anna/node-sheetly' };
  const claims = [
    claimOf('C1', 'P2', 'anna/node-sheetly turns notes into a website.', { thing: 'anna/node-sheetly' }),
    claimOf('C2', 'P1', 'sheetly turns notes into a website.', { thing: 'sheetly' }),
  ];
  const named = (/** @type {string} */ question) => [...new Set(thingsOf({ ...brief, question }, claims,
    [entry, repository('P2', 'anna/node-sheetly')]).values())];
  assert.deepEqual(named('Which npm packages turn notes into a website?'), ['sheetly']);
  assert.deepEqual(named('Which open source programs turn notes into a website?'), ['anna/node-sheetly']);
});
