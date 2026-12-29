// @ts-check
/** Quotations that leave something out: what the bot really builds passes, and what changes the meaning does not. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { quoteOf, splitSentences } from '../../../../src/research/deep/sentences.js';
import { quoteIn } from '../../../../src/research/measure/text.js';

const PAGE = `# Marbeck Viaduct

It carries the coast road over the valley. The viaduct is 2,310 metres long. It stands on 22 piers of granite. In 1931
it was painted red for the first time. It does not have a rail for trains. The road is open to everybody all year.

## Size

- Length: 2,310 m
- Not measured since 1990
- Height: 41 m
  above the river
- Width: 12 m

## Costs

The first plan said something else. Building it cost four million crowns.

| Year | Cars | Accidents |
|---|---|---|
| 1931 | 200 | none |
| 1950 | 900 | 2 |
| 1970 | 5,000 | 9 |
| 1990 | 12,000 | 4 |

Opened
------

1. Road: 1931
2. Path: 1932
   - Closed: 1960

\`\`\`
walk --slow

run --fast
\`\`\`
`;
const UNITS = splitSentences(PAGE);
/** @param {string} start @returns {number} the number of the unit that starts so */
const numberOf = (start) => {
  const unit = UNITS.find(({ text }) => text.replace(/^[#\-\d. ]+(?=\p{L})/u, '').startsWith(start));
  assert.ok(unit, `the page has no unit "${start}"`);
  return unit.n;
};
/** @param {string[]} starts @returns {string} what the bot quotes when its model names these units */
const quoted = (...starts) => quoteOf(PAGE, UNITS, starts.map(numberOf)).quote;

test('what the bot builds from whole units is real, however short they are and however many', () => {
  const rows = UNITS.filter(({ text }) => /^\|? ?(?:1931|1970)/.test(text)).map(({ n }) => n);
  assert.equal(rows.length, 2);
  for (const [name, quote] of [
    ['a short heading and a sentence further below', quoted('Marbeck Viaduct', 'The viaduct is')],
    ['two short points', quoted('Length', 'Width')],
    ['a heading and a point', quoted('Size', 'Width')],
    ['a title and a heading below it', quoted('Marbeck Viaduct', 'Costs')],
    ['four sentences', quoted('It carries', 'It stands', 'It does not', 'The road is')],
    ['a sentence with "not" is left out as a whole', quoted('In 1931', 'The road is')],
    ['two rows of a table, with its head', quoteOf(PAGE, UNITS, rows).quote],
    ['a heading that is underlined, and points with numbers', 'Opened [...] Path: 1932 [...] Closed: 1960'],
    ['lines of code', 'walk --slow [...] run --fast'],
    ['a point over two lines', 'Length: 2,310 m [...] Height: 41 m above the river [...] Width: 12 m'],
  ]) {
    assert.match(quote, /\[\.\.\.\]/, `${name}: something is left out`);
    assert.equal(quoteIn(quote, PAGE), true, `${name}: ${quote}`);
  }
});

test('any two units with one left out between them are real, unless this hides a heading', () => {
  for (const { n, under } of UNITS.slice(0, -2)) {
    const last = UNITS[n + 1];
    const { quote } = quoteOf(PAGE, UNITS, [n, last.n]);
    // The bot does not know the heading "Opened", because it is underlined with "-". So its quotation hides it.
    // "Road [...] Closed" hides that it is the path that is closed.
    const hidesHeading = (last.under !== under && last.under !== n && last.kind !== 'heading')
      || (n < numberOf('Opened') && last.n > numberOf('Opened')) || last.n === numberOf('Closed');
    assert.equal(quoteIn(quote, PAGE), !hidesHeading, quote);
  }
});

test('a piece of a unit still needs four words', () => {
  for (const quote of [
    'Marbeck [...] The viaduct is 2,310 metres long', 'Size [...] 41 m', 'Length [...] Width: 12 m',
    'Length: 2,310 m [...] Height: 41 m', 'It carries [...] It stands on 22 piers', '1931 | 200 [...] 900 | 2',
  ]) assert.equal(quoteIn(quote, PAGE), false, quote);
});

test('a short heading may not stand over what belongs to another one', () => {
  const page = '# Tolmin\n\n## Side effects\n\n- Nausea\n- Dizzy feeling\n\n## Helps against\n\n- Headache\n\n'
    + 'It works against a cold within one day.\n\nNot allowed:\n\n- Alcohol\n\nAllowed:\n\n- Coffee\n\n'
    + '1. Children:\n\n   half a pill\n2. Adults:\n\n   two pills';
  for (const quote of [
    'Side effects [...] Dizzy feeling', 'Side effects [...] Helps against [...] Headache', 'Nausea [...] Dizzy feeling',
    'Helps against [...] It works against a cold within one day.', 'Not allowed: [...] Allowed: [...] Coffee',
    'Tolmin [...] Side effects', 'Children: [...] Adults: two pills',
  ]) assert.equal(quoteIn(quote.replaceAll(' [...] Side effects', ' [...] Nausea'), page), true, quote);
  for (const quote of [
    'Side effects [...] Headache', 'Side effects [...] Nausea [...] Headache', 'Nausea [...] Headache',
    'Side effects [...] It works against a cold within one day.', 'Dizzy feeling [...] It works against a cold',
    'Not allowed: [...] Coffee', 'Children: [...] two pills',
  ]) assert.equal(quoteIn(quote, page), false, quote);
});

test('a longer heading may not do it either, and nor may the first row of another table', () => {
  const page = '## What the medicine is good for\n\nIt is sold everywhere.\n\n## What you have to look out for\n\n'
    + 'Many people get a headache from it.\n\nName | Price in crowns\nTolmin | 12\nHalmin | 14\n\n'
    + 'Name | Weight in grams\nTolmin | 3\nHalmin | 4';
  assert.equal(quoteIn('What you have to look out for [...] Name | Price in crowns [...] Halmin | 14', page), true);
  assert.equal(quoteIn('Name | Price in crowns [...] Name | Weight in grams [...] Halmin | 4', page), true);
  assert.equal(quoteIn('What the medicine is good for [...] Many people get a headache from it.', page), false);
  assert.equal(quoteIn('Name | Price in crowns [...] Halmin | 4', page), false);
});

test('a heading is near to all that stands below it', () => {
  const many = 'Somebody was there and saw it.\n\n'.repeat(100);
  const page = `## Height\n\n${many}It is 41 metres high.\n\n## Age\n\nOld.`;
  assert.equal(quoteIn('Height [...] It is 41 metres high.', page), true);
  assert.equal(quoteIn('Height [...] Old.', page), false);
});

test('inside of a sentence no "not" is left out, however long the left out part is', () => {
  for (const no of [
    'not', 'never', 'nicht', 'niemals', 'kaum', 'nichts', 'hardly', 'failed to', 'without', 'keinen', 'unable to',
    'weder', 'no longer', 'is said by everybody who was there in all these long years not to be',
  ]) {
    const page = `The new medicine in this trial ${no} help against a cold in winter. Then it was over.`;
    assert.equal(quoteIn('The new medicine in this trial [...] help against a cold in winter.', page), false, no);
    assert.equal(quoteIn('It began. [...] help against a cold in winter.', `It began. ${page}`), false, `${no}, start`);
    assert.equal(quoteIn('The new medicine in this trial [...] Then it was over.', page), false, `${no}, end`);
  }
  const page = 'The new medicine, as they say, helps against a cold in winter.';
  assert.equal(quoteIn('The new medicine, [...] helps against a cold in winter.', page), false, 'three words');
  assert.equal(quoteIn('The new medicine, as they [...] helps against a cold in winter.', page), true);
});

test('a full stop that ends no sentence does not make a left out "not" harmless', () => {
  const page = 'The bridge was built by Dr. Halm did not say so. Mr. Tolm said it was closed.';
  assert.equal(quoteIn('The bridge was built by Dr. [...] Tolm said it was closed.', page), false);
});

test('a sign between two pieces is something, too', () => {
  const page = 'The best dose of this medicine is < 5 mg a day for children.';
  assert.equal(quoteIn('The best dose of this medicine is [...] 5 mg a day for children.', page), false);
});

test('a page that has "..." itself can be quoted, also with something left out', () => {
  const page = '# Files\n\nIn a pattern, `[...]` is a class. Write `[!...]` for all others (since version 9).';
  assert.equal(quoteIn('Files [...] Write `[!...]` for all others (since version 9).', page), true);
  assert.equal(quoteIn('Files [...] Write `[!...]` for all others (since version 8).', page), false);
});

test('a link over the end of a line does not hide the units behind it', () => {
  const page = '# Tolm\n\n* It is [very\n  old](https://x.example/old), they say.\n'
    + '* Height: [41\n  m](https://x.example/m)\n* Made of stone';
  assert.equal(quoteIn('Tolm [...] Height: 41 m', page), true);
  assert.equal(quoteIn('It is very old, they say. [...] Made of stone', page), true);
});

test('gaps on a long or strange page take no long time', () => {
  const start = process.cpuUsage().user;
  for (const page of [
    'a not b '.repeat(60_000), '- 5\n'.repeat(60_000), 'a | b\n'.repeat(40_000), '# a\n\nb\n\n'.repeat(30_000),
    '[a\n'.repeat(40_000), 'It is a. '.repeat(40_000),
  ]) {
    quoteIn('a not b a [...] b [...] a [...] zz', page);
    quoteIn('5 [...] 5 [...] 5 [...] 5 [...] 5 [...] a', page);
    quoteIn('a [...] b [...] a [...] b [...] a [...] It is a', page);
  }
  // It is about 1 second. The limit is for slow machines: reading the page again for each try took minutes.
  assert.ok(process.cpuUsage().user - start < 20_000_000);
});
