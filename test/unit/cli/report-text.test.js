// @ts-check
/** The report of a deep research in a window of the terminal. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { displayWidth } from '../../../src/cli/output.js';
import { isDeepReport, reportLines } from '../../../src/cli/report-text.js';

const REPORT = String.raw`## Answer

The tower is **41 metres** tall [1][2]. Its lamp is called \[Old\] \*Tom\* and needs ${'`lamp off`'} [1].

## What we did not find

- **number of visitors in a year:** We searched for “Kesra Point visitors”, “Kesra Point lighthouse tickets sold in a year”.

## The evidence

| No. | What it says | Word for word | Source | Kind and date |
|---|---|---|---|---|
| 1 | The tower is 41 metres tall. | “The tower is 41 metres tall and has 198 steps, which visitors may climb.” | [Light \| Office \[main\]](https://lights.example/a_b) (lights.example) | official source, 3 May 2020 |
| 2 | (as quoted) (the quotation covers this only in part) | “Height: 41 \| 198” | A page without an address | unknown kind of site, no date. Same text: a.example |
| 3 | (as quoted) | “灯台は高い” | [Sea](https://sea.example/) (sea.example) | study, 2019 |

## How this was made

- **Pages:** 3 read; 1 could not be read: [walks.example](https://walks.example/x) (it took too long)
`;

/** @param {string} markdown @param {number} width */
const shown = (markdown, width) => reportLines(markdown, width).map(({ text }) => text).join('\n');

test('every quotation is an entry of its own, without the signs of Markdown', () => {
  assert.equal(shown(REPORT, 200).split('The evidence\n')[1], `
[1] The tower is 41 metres tall.
    “The tower is 41 metres tall and has 198 steps, which visitors may climb.”
    Light | Office [main] (lights.example), official source, 3 May 2020
    https://lights.example/a_b

[2] (the quotation covers this only in part)
    “Height: 41 | 198”
    A page without an address, unknown kind of site, no date. Same text: a.example

[3] “灯台は高い”
    Sea (sea.example), study, 2019
    https://sea.example/

How this was made

- Pages: 3 read; 1 could not be read: walks.example <https://walks.example/x> (it took too long)`);
  assert.match(shown(REPORT, 200), /^Answer\n\nThe tower is 41 metres tall \[1\]\[2\]\. Its lamp is called \[Old\] \*Tom\* and needs `lamp off` \[1\]\.\n/);
  assert.deepEqual(reportLines(REPORT, 80).filter(({ style }) => style === 'bold').map(({ text }) => text),
    ['Answer', 'What we did not find', 'The evidence', 'How this was made']);
});

test('a German report is shown in the same way', () => {
  const german = [
    ['Answer', 'Antwort'], ['What we did not find', 'Was wir nicht gefunden haben'], ['The evidence', 'Die Belege'],
    ['How this was made', 'Wie dieser Bericht entstand'], ['(as quoted)', '(wie zitiert)'],
    ['| No. | What it says | Word for word | Source | Kind and date |',
      '| Nr. | Was es sagt | Wort für Wort | Quelle | Art und Datum |'],
  ].reduce((text, [english, words]) => text.replaceAll(english, words), REPORT);
  assert.equal(isDeepReport(german), true);
  assert.equal(shown(german, 200).split('Die Belege\n')[1].split('Wie dieser')[0],
    shown(REPORT, 200).split('The evidence\n')[1].split('How this')[0]);
});

test('no line is wider than the window, and what follows stands below the text of its entry', () => {
  for (const width of [40, 60, 97]) {
    for (const { text } of reportLines(REPORT, width)) assert.ok(displayWidth(text) <= width, `${width}: ${text}`);
  }
  assert.match(shown(REPORT, 50), /\n- number of visitors in a year: We searched for\n {2}“Kesra Point visitors”/);
  assert.match(shown(REPORT, 50), /\n {4}“The tower is 41 metres tall and has 198\n {4}steps, which visitors may climb\.”/);
  // A long line is hard to read in a very wide window too, but an address stays in one piece.
  const url = `https://a.example/${'x'.repeat(150)}`;
  const long = shown(`## How this was made\n\n${'word '.repeat(60)}\n\n| Name | A |\n|---|---|\n| n | ${url} |`, 300);
  assert.ok(long.split('\n').every((line) => line.length <= 100 || line.includes(url)));
});

test('another table becomes a list of what it names, and hostile text cannot control the terminal', () => {
  const list = '| Name | What the sources say | Independent sources |\n|---|---|---|\n| Nordhuk | It is 41 metres tall. [1] | 2 |\n| Sandkap \x1b[2J | It is 23 metres tall. [2] | 1 |';
  assert.equal(shown(list, 80), [
    '- Nordhuk', '  What the sources say: It is 41 metres tall. [1]', '  Independent sources: 2', '',
    '- Sandkap', '  What the sources say: It is 23 metres tall. [2]', '  Independent sources: 1',
  ].join('\n'));
  assert.equal(shown('', 80), '');
});

test('an answer of a shorter research is no deep report', () => {
  assert.equal(isDeepReport(REPORT), true);
  assert.equal(isDeepReport('## Answer\n\nIt is tall [1]. How this was made is not known.'), false);
});
