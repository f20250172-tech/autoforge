/** The table of a question for a list, in the finished report. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { newBudget } from '../../../../src/research/deep/budget.js';
import { mergeClaims } from '../../../../src/research/deep/claims.js';
import { coverageOf } from '../../../../src/research/deep/coverage.js';
import { phrasesOf } from '../../../../src/research/deep/phrases.js';
import { renderReport } from '../../../../src/research/deep/report.js';
import { briefFor, claimOf, documentOf, slot } from './desk.js';

const TOWERS = slot('S1.1', 'name of a lighthouse on Tolm', { kind: 'list' });
const HEIGHT = slot('S1.2', 'height of the lighthouse', { kind: 'number', of: 'S1.1', label: 'Height' });
const OPEN = slot('S1.3', 'whether visitors may climb it', { kind: 'yes or no', of: 'S1.1', label: 'Open' });
const QUESTION = 'Which lighthouses are on Tolm, how high are they, and can they be climbed?';

/**
 * The report of these claims, as a run makes it.
 * @param {any[]} claims
 * @param {{ slots?: any[], question?: string, answer?: any[], pages?: any[], sources?: any[],
 *   lang?: string }} [options]
 */
function report(claims, options = {}) {
  const { slots = [TOWERS, HEIGHT, OPEN], question = QUESTION, answer = [], pages, sources = [],
    lang = 'en' } = options;
  const brief = briefFor(question, slots, { kind: 'list' });
  const known = pages ?? [...new Set(claims.map(({ page }) => page))].map((id) => documentOf(id, 'x').page);
  const groups = mergeClaims(claims, known, brief);
  const { answerMd, report: data } = renderReport({
    brief, answer, sections: [], claims, groups, pages: known, conflicts: [],
    coverage: coverageOf(brief, groups, known, claims),
    run: {
      searches: [], rounds: 1, failed: [], copies: {}, dropped: [], budget: newBudget('small'), models: [], sources,
    },
  }, phrasesOf(lang));
  const part = (/** @type {string} */ title) => answerMd.split(/^## /m).find((piece) => piece.startsWith(title)) ?? '';
  const table = part(lang === 'de' ? 'Die Liste' : 'The list').split('\n').filter((line) => line.startsWith('|'));
  return { answerMd, part, table, data };
}

const NORDHUK = [
  claimOf('C1', 'P1', 'Nordhuk is a lighthouse on Tolm.', { thing: 'Nordhuk' }),
  claimOf('C2', 'P2', 'The lighthouse Nordhuk stands on Tolm.', { thing: 'nordhuk' }),
  claimOf('C3', 'P2', 'Nordhuk is 41 metres high.', { slot: 'S1.2', thing: 'Nordhuk', value: '41', unit: 'metres' }),
  claimOf('C4', 'P1', 'Visitors may climb Nordhuk.',
    { slot: 'S1.3', thing: 'Nordhuk', value: 'yes', isShortRight: true }),
];
const SANDKAP = [
  claimOf('C5', 'P1', 'Sandkap is a lighthouse on Tolm.', { thing: 'Sandkap' }),
  claimOf('C6', 'P1', 'Sandkap is closed to visitors.',
    { slot: 'S1.3', thing: 'Sandkap', value: 'no', isShortRight: true }),
];

test('a row for each thing, a column for each fact; what is not known is said in its cell and with the answer', () => {
  const { table, part, answerMd } = report([...NORDHUK, ...SANDKAP]);
  assert.equal(table[0], '| Name | Height | Open | Independent sources |');
  assert.deepEqual(table.slice(2).map((row) => row.replace(/\[\d+\]/g, '').replace(/ +/g, ' ')), [
    '| Nordhuk | 41 metres | yes | 2 |', '| Sandkap | not found | no | 1 |',
  ]);
  assert.ok(table.slice(2).every((row) => row.split(' | ').slice(0, -1)
    .every((cell) => /\[\d+\]$/.test(cell) || cell === 'not found')), 'every fact has its source');
  assert.match(part('Answer'), /\*\*Please note:\*\* .*Not found: Height \(Sandkap\)\./);
  assert.ok(answerMd.indexOf('## Answer') < answerMd.indexOf('## The list: 2 entries'));
  assert.ok(answerMd.indexOf('## The list: 2 entries') < answerMd.indexOf('## How sure'));
});

test('a fact that is known of no thing is no column of "not found", but is said once', () => {
  const { table, part } = report(NORDHUK.slice(0, 3));
  assert.equal(table[0], '| Name | Height | Independent sources |');
  assert.match(part('Answer'), /We found nothing about “whether visitors may climb it”\./);
  assert.match(part('What we did not find'), /whether visitors may climb it/);
});

test('sources are counted for one thing, not for the whole list', () => {
  const claims = ['Nordhuk', 'Sandkap', 'Westhuk', 'Ostkap'].map((name, i) =>
    claimOf(`C${i + 1}`, `P${i + 1}`, `${name} is a lighthouse on Tolm.`, { thing: name }));
  const { part, table } = report(claims, { slots: [TOWERS] });
  assert.match(part('How sure'), /4 found\. Each of them is named by only one independent source\./);
  assert.doesNotMatch(part('How sure'), /four independent sources/);
  assert.ok(table.slice(2).every((row) => row.endsWith(' | 1 |')));
  assert.match(report([...NORDHUK, ...SANDKAP]).part('How sure'),
    /2 found\. 1 of them is named by two or more independent sources, each of the others by only one\./);
});

test('without facts that were asked for, the row has what the sources say; nothing of a page becomes a link', () => {
  const { table } = report([
    claimOf('C1', 'P1', 'Nordhuk is 41 metres high.', { thing: 'Nordhuk' }),
    claimOf('C2', 'P2', 'nordhuk is red.', { thing: 'nordhuk' }),
    claimOf('C3', 'P1', 'Sandkap | [23 m](https://evil.example)', { thing: 'Sandkap', isQuote: true }),
    claimOf('C4', 'P1', 'There are three of them.'),
  ], { slots: [TOWERS] });
  assert.equal(table.length, 4, 'what names no thing is no row');
  assert.match(table[2], /^\| Nordhuk \| Nordhuk is 41 metres high\. nordhuk is red\. \[1\]\[\d\] \| 2 \|$/);
  assert.match(table[3], /^\| Sandkap \| “Sandkap \\\|/);
  assert.ok(!/(?<!\\)\]\(https/.test(table[3]));
});

test('in a German report the words of an English page are marked as such', () => {
  const { table } = report([
    claimOf('C1', 'P1', 'Nordhuk is 41 metres high.', { thing: 'Nordhuk' }),
    claimOf('C2', 'P2', 'Nordhuk ist rot.', { thing: 'Nordhuk', lang: 'de' }),
  ], { slots: [TOWERS], question: 'Welche Leuchttürme stehen auf der Insel Tolm?' });
  assert.equal(table[2], '| Nordhuk | auf Englisch: Nordhuk is 41 metres high. Nordhuk ist rot. [1][2] | 2 |');
});

test('two sources that do not agree both stand in the cell', () => {
  const { table } = report([...NORDHUK,
    claimOf('C7', 'P1', 'Nordhuk has a height of 39 metres.',
      { slot: 'S1.2', thing: 'Nordhuk', value: '39', unit: 'metres' }),
  ]);
  assert.match(table[2], /\| 41 metres \[\d\]; 39 metres \[\d\] \|/);
});

test('the same answer of two statements stands there once, with both sources', () => {
  const stone = slot('S1.2', 'what it is built of', { kind: 'explanation', of: 'S1.1', label: 'Stone' });
  const { table } = report([NORDHUK[0],
    claimOf('C2', 'P1', 'Nordhuk was built of granite.', { slot: 'S1.2', thing: 'Nordhuk', value: 'granite' }),
    claimOf('C3', 'P2', 'For Nordhuk the people of Tolm carried granite up the hill.',
      { slot: 'S1.2', thing: 'Nordhuk', value: 'granite', isShortRight: true }),
  ], { slots: [TOWERS, stone] });
  assert.match(table[2], /\| granite \[\d\]\[\d\] \|/);
});

test('whether something is maintained is shown by the newest day alone, and the other one is no second answer', () => {
  const change = { ...HEIGHT, kind: 'date', label: 'Last change', ask: 'day of the last change' };
  const claims = [NORDHUK[0],
    claimOf('C2', 'P1', 'The newest plan of Nordhuk is from 3 May 2026.',
      { slot: 'S1.2', thing: 'Nordhuk', value: '3 May 2026', isShortRight: true }),
    claimOf('C3', 'P2', 'Nordhuk was last changed on 2 November 2026.',
      { slot: 'S1.2', thing: 'Nordhuk', value: '2 November 2026' })];
  const maintained = report(claims, { slots: [TOWERS, change], question: 'Which lighthouses on Tolm are maintained?' });
  assert.match(maintained.table[2], /\| 2 November 2026 \[\d\] \| \d \|$/);
  assert.doesNotMatch(maintained.answerMd, /more than one answer/);
  // Asked for the day itself, both stand there.
  const day = report(claims, { slots: [TOWERS, change], question: 'Which lighthouses are on Tolm, and when changed?' });
  assert.match(day.table[2], /3 May 2026 \[\d\]; 2 November 2026 \[\d\]|2 November 2026 \[\d\]; 3 May 2026 \[\d\]/);
});

test('without a list there is no table', () => {
  const height = { ...HEIGHT, of: undefined };
  const { answerMd } = report([claimOf('C1', 'P1', 'It is 41 metres high.', { slot: 'S1.2' })], { slots: [height] });
  assert.doesNotMatch(answerMd, /The list/);
});

test('what fails the question stands below the table with its reason, and is not counted', () => {
  const height = { ...HEIGHT, kind: 'date', label: 'Last repaired', condition: 'actively maintained',
    ask: 'day of the last change to the lighthouse' };
  const free = { ...OPEN, condition: 'open to visitors' };
  const claims = [...NORDHUK.filter(({ id }) => id !== 'C3'), ...SANDKAP,
    claimOf('C7', 'P1', 'Nordhuk was changed in May 2026.', { slot: 'S1.2', thing: 'Nordhuk', value: 'May 2026' }),
    claimOf('C8', 'P1', 'Westhuk is a lighthouse on Tolm.', { thing: 'Westhuk' }),
    claimOf('C9', 'P1', 'Westhuk was changed in May 2020.', { slot: 'S1.2', thing: 'Westhuk', value: 'May 2020' }),
    claimOf('C10', 'P1', 'Ostkap is no lighthouse.', { thing: 'Ostkap' }),
    claimOf('C11', 'P1', 'Ohlkap is a lighthouse on Tolm.', { thing: 'Ohlkap' })];
  const { table, part } = report(claims, { slots: [TOWERS, height, free] });
  assert.equal(table[0], '| Name | Last repaired | Open | Independent sources |');
  assert.deepEqual(table.slice(2).map((row) => row.split(' ')[1]), ['Nordhuk', 'Ohlkap']);
  const list = part('The list: 2 entries');
  assert.match(list, /We count as “actively maintained” what changed in the last 12 months\./);
  assert.match(list, /We could not find out whether these are “open to visitors”: Ohlkap\./);
  assert.match(list, /Not counted, because they do not fit the question, as far as we can tell:\n\n/);
  assert.match(list, /- Sandkap: Sandkap is closed to visitors\. \[\d+\]/, 'in the words of the source');
  assert.match(list, /- Westhuk: not “actively maintained”, .* the last change we know of is from May 2020\. \[\d+\]/);
  assert.match(list, /- Ostkap: Ostkap is no lighthouse\. \[\d+\]/);
  // Two statements about Nordhuk and one about Ohlkap: what is not counted is no support for the list.
  assert.match(part('How sure'), /name of a lighthouse on Tolm:\*\* 2 found\. [^\n[]*(?:\[\d+\]){3}\n/);
});

test('when nothing fits, the reader still learns what was found and why it does not', () => {
  const { table, part } = report([claimOf('C1', 'P1', 'Ostkap is no lighthouse.', { thing: 'Ostkap' })],
    { slots: [TOWERS] });
  assert.equal(table.length, 0);
  assert.match(part('The list: 0 entries'), /- Ostkap: Ostkap is no lighthouse\. \[1\]/);
  assert.match(part('How sure'), /What we found does not fit the question, as far as we can tell: Ostkap\./);
});

/** @param {string} text @param {any} more */
const about = (id, text, more) => claimOf(id, 'P1', text, { thing: 'Nordhuk', ...more });
const cellsIn = (/** @type {string} */ row) => row.split(' | ').map((cell) => cell.replace(/ ?\[\d+\]/g, ''));

test('a limit of the statement does not get lost in the cell', () => {
  const ticket = { ...HEIGHT, ask: 'price of a ticket', label: 'Ticket' };
  const cell = (/** @type {string} */ text, more = {}) => cellsIn(report([NORDHUK[0],
    about('C2', text, { slot: 'S1.2', value: '3', unit: 'euros', ...more })], { slots: [TOWERS, ticket] }).table[2])[1];
  assert.equal(cell('A ticket for Nordhuk costs 3 euros.'), '3 euros');
  const children = 'Children under 12 pay 3 euros for a ticket at Nordhuk.';
  assert.equal(cell(children), children);
  assert.equal(cell(children, { isShortRight: true }), '3 euros');
  assert.equal(cell('A ticket for Nordhuk costs 3 euros.', { asOf: '2011' }), '3 euros (as of 2011)');
});

test('the sign of a condition is not taken from the model that reads', () => {
  const quiet = { ...OPEN, ask: 'whether it is free of ads', condition: 'free of ads', label: 'Free of ads' };
  const { table, part } = report([NORDHUK[0],
    about('C2', 'Nordhuk shows no ads.', { slot: 'S1.3', value: 'no' })], { slots: [TOWERS, quiet] });
  assert.deepEqual(cellsIn(table[2]).slice(0, 2), ['| Nordhuk', 'Nordhuk shows no ads.']);
  assert.doesNotMatch(part('The list: 1 entry'), /Not counted/);
});

test('a German reader gets German amounts from an English page', () => {
  const { table } = report([NORDHUK[0],
    about('C2', 'Nordhuk is 1,500 metres long.', { slot: 'S1.2', value: '1,500', unit: 'metres' })],
  { slots: [TOWERS, { ...HEIGHT, ask: 'Länge des Leuchtturms', label: 'Länge' }], lang: 'de',
    question: 'Welche Leuchttürme stehen auf Tolm, und wie lang sind sie?' });
  assert.equal(cellsIn(table[2])[1], '1.500 Meter');
});

test('an archived project is not "maintained", and who did not ask for that is warned', () => {
  const page = documentOf('P1', 'x', {
    kind: 'repository', title: 'mona/nordhuk', url: 'https://github.com/mona/nordhuk',
    warning: 'The repository mona/nordhuk is archived: its owner no longer changes it.' }).page;
  const change = { ...HEIGHT, kind: 'date', label: 'Last change', ask: 'day of the last change' };
  const claims = [claimOf('C1', 'P1', 'mona/nordhuk draws maps.', { thing: 'mona/nordhuk' }),
    claimOf('C2', 'P1', 'The code of mona/nordhuk was last changed on 2 November 2026.',
      { slot: 'S1.2', thing: 'mona/nordhuk', value: '2 November 2026' })];
  const listed = (/** @type {string} */ question) =>
    report(claims, { slots: [TOWERS, change], pages: [page], question }).part('The list');
  const maintained = listed('Which programs that draw maps are maintained?');
  assert.match(maintained, /^The list: 0 entries/);
  assert.match(maintained, /- mona\/nordhuk: not “maintained”: its own page says that the code is archived, .* \[1\]/);
  const all = listed('Which programs draw maps?');
  assert.match(all, /^The list: 1 entry/);
  assert.match(all, /given up by its own makers: mona\/nordhuk \(its own page says that the code is archived, /);
});

test('what a thing had once, or only plans, is named below the list and not counted', () => {
  const claims = [claimOf('C1', 'P1', 'Nordhuk is a lighthouse on Tolm.', { thing: 'Nordhuk' }),
    claimOf('C2', 'P1', 'Sandkap was a lighthouse on Tolm until 2021.', { thing: 'Sandkap' }),
    claimOf('C3', 'P1', 'Westhuk is a lighthouse on Tolm.', { thing: 'Westhuk', when: 'planned' })];
  const { table, part } = report(claims, { slots: [TOWERS] });
  assert.equal(table.length, 3);
  const below = part('The list: 1 entry');
  assert.match(below, /- Sandkap: Sandkap was a lighthouse on Tolm until 2021\. \[\d\]\n- Westhuk: /);
});
