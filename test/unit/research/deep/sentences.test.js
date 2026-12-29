import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { tidy } from '../../../../src/research/deep/markup.js';
import { GAP, contextOf, numbered, quoteOf, splitSentences } from '../../../../src/research/deep/sentences.js';
import { isQuoteFrom } from '../../../../src/research/quotes.js';

/** Made-up pages of several kinds: an encyclopaedia, a German article, a README, other scripts, odd forms. */
const FOLDER = new URL('../../../fixtures/research/pages/', import.meta.url);
const PAGES = new Map(fs.readdirSync(FOLDER).map((name) => [name, fs.readFileSync(new URL(name, FOLDER), 'utf8')]));

/** @param {string} page */
const texts = (page) => splitSentences(page).map(({ text }) => text);

test('ordinary sentences, with marks inside quotation marks and brackets', () => {
  assert.deepEqual(texts('It rained. "Why?" she asked. "Go home." He went (at last). Then it stopped!'), [
    'It rained.', '"Why?" she asked.', '"Go home."', 'He went (at last).', 'Then it stopped!',
  ]);
});

test('abbreviations, initials, decimals, versions and addresses do not end a sentence', () => {
  for (const one of [
    'Dr. Smith and J. H. Farrow measured 3.5 mm, i.e. more than Prof. Jones et al. had.',
    'See Fig. 3 and No. 7 in vol. 2, e.g. Tables 1 and 2.',
    'Version v1.2.3 is at https://example.org/a.b?c=1.2 since Jan. 5, 2024.',
    'The U.S. Weather Office uses approx. 5 clocks vs. Three before.',
    'Der Tunnel wurde am 9. April 1987 eröffnet, z. B. für Züge des 20. Jahrhunderts.',
    'Er kostete rd. 1,2 Mrd. Kronen und ist ca. 14 km lang.',
    'It is the longest in the country (as of May 2020).',
  ]) assert.deepEqual(texts(one), [one]);
});

test('an abbreviation at the end of a sentence does end it', () => {
  assert.deepEqual(texts('He lives in the U.S. The rest is unknown.'), ['He lives in the U.S.', 'The rest is unknown.']);
  assert.deepEqual(texts('They took vitamin D. The others did not.'), ['They took vitamin D.', 'The others did not.']);
  assert.deepEqual(texts('It is 210 m. Behind it lies a lake.'), ['It is 210 m.', 'Behind it lies a lake.']);
  assert.deepEqual(texts('The answer is 28. This was in 1998. Nobody knew.'),
    ['The answer is 28.', 'This was in 1998.', 'Nobody knew.']);
});

test('a lost space between two sentences', () => {
  assert.deepEqual(texts('It was 0.48 (95% CI 0.35 to 0.64).Thirty trials followed.Most were small. Use Intl.Segmenter or node.js here.'), [
    'It was 0.48 (95% CI 0.35 to 0.64).', 'Thirty trials followed.', 'Most were small.', 'Use Intl.Segmenter or node.js here.',
  ]);
});

test('footnote marks belong to the sentence before and are not shown', () => {
  const page = 'It grew by 4%.<sup>[2]</sup><sup>[3]</sup> Later it fell.[4][5] About 1 part in 10<sup>10</sup> was lost.[6][citation needed]';
  assert.deepEqual(texts(page), ['It grew by 4%.', 'Later it fell.', 'About 1 part in 10^10 was lost.']);
});

test('wrapped lines are joined, short lines stand alone', () => {
  const page = 'This line of running text was wrapped by hand at some\nwidth and goes on here.\n\nHome\nAbout us\nContact';
  assert.deepEqual(texts(page),
    ['This line of running text was wrapped by hand at some width and goes on here.', 'Home', 'About us', 'Contact']);
});

test('headings, list items and code keep apart, and code is not split at full stops', () => {
  const page = '# Title\nIntro one. Intro two.\n\n- First item. It goes on\n  in a second line.\n- Second\n\n'
    + '```js\na.b(); // No. It is not.\nc();\n\nd();\n```\nEnd.';
  const units = splitSentences(page);
  assert.deepEqual(units.map(({ kind, text }) => [kind, text]), [
    ['heading', '# Title'], ['text', 'Intro one.'], ['text', 'Intro two.'], ['item', '- First item.'],
    ['item', 'It goes on in a second line.'], ['item', '- Second'], ['code', 'a.b(); // No. It is not. ⏎ c();'],
    ['code', 'd();'], ['text', 'End.'],
  ]);
  assert.equal(quoteOf(page, units, [2]).heading, 'Title');
});

test('table rows know the row with the names of the columns', () => {
  const page = 'Before.\n\n| Year | Jun | Dec |\n| --- | --- | --- |\n| 1972 | +1 | +1 |\n| 1973 | 0 | +1 |\n\nAfter.';
  const units = splitSentences(page);
  assert.deepEqual(units.map(({ kind, text, head }) => [kind, text, head]), [
    ['text', 'Before.', undefined], ['row', 'Year | Jun | Dec', undefined], ['row', '1972 | +1 | +1', 2],
    ['row', '1973 | 0 | +1', 2], ['text', 'After.', undefined],
  ]);
  const { quote, text, numbers } = quoteOf(page, units, [4]);
  assert.equal(quote, `Year | Jun | Dec${GAP}1973 | 0 | +1`);
  assert.equal(text, `Year | Jun | Dec${GAP}1973 | 0 | +1`);
  assert.deepEqual(numbers, [2, 4]);
  assert.equal(quoteOf(page, units, [3]).text, 'Year | Jun | Dec\n1972 | +1 | +1', 'the guard reads rows as lines');
});

test('numbers the page does not have are named, and neighbours become one passage', () => {
  const page = 'One is\nhere. Two is **here**. Three is here.';
  assert.deepEqual(quoteOf(page, splitSentences(page), [2, 1, 1, 9, 0, 9]), {
    quote: 'One is here. Two is **here**.', text: 'One is here. Two is here.', heading: '', numbers: [1, 2], unknown: [9, 0],
  });
  assert.equal(quoteOf(page, splitSentences(page), [Number.NaN, 1.5, -1]).quote, '');
});

test('a link address or an image leaves a gap in the quote, and none in what the model read', () => {
  const page = 'See [the manual](https://x.example/a_(b)) for ![a plan](p.png) more.';
  const { quote, text } = quoteOf(page, splitSentences(page), [1]);
  assert.equal(text, 'See the manual for more.');
  assert.equal(quote, `See [the manual]${GAP}for${GAP}more.`);
});

test('other scripts: sentences end where their marks stand', () => {
  assert.deepEqual(texts('これは一つ目です。これは二つ目です。終わり'), ['これは一つ目です。', 'これは二つ目です。', '終わり']);
  assert.deepEqual(texts('هل ما زال مستخدما؟ نعم، كل يوم.'), ['هل ما زال مستخدما؟', 'نعم، كل يوم.']);
});

test('a line of signs below a heading makes it one, and below anything else it only divides', () => {
  const page = 'LZ4\n===\n\nBenchmarks\n-------\n\nIt is fast.\n\nA paragraph of\ntwo lines\n---\nNext.\n\n- point\n---\n\nEnd.\n\n'
    + '---\nMore.\n\nName | Value\n--- | ---\nA | 1';
  assert.deepEqual(splitSentences(page).map(({ kind, text }) => `${kind}: ${text}`), [
    'heading: LZ4', 'heading: Benchmarks', 'text: It is fast.', 'text: A paragraph of two lines', 'text: Next.',
    'item: - point', 'text: End.', 'text: More.', 'row: Name | Value', 'row: A | 1']);
  assert.deepEqual(splitSentences('---\ntitle: One\n---\nText.').map(({ kind }) => kind), ['text', 'text'], 'a head of data');
});

test('a description from a register stays whole, also when it has several sentences', () => {
  const facts = ['The newest version of bree on npm is 9.2.4.',
    'The description of bree on npm is "Bree is a job scheduler. Say "go".Built for speed! Made for you.".',
    'The licence of bree on npm is MIT.'];
  assert.deepEqual(splitSentences(facts.join(' ')).map(({ text }) => text), facts);
  // Without its end it is cut like any other text.
  assert.equal(splitSentences('The description of x is "One. Two. Three.').length, 3);
});

test('a comment is not read, and what stands around it is', () => {
  assert.deepEqual(texts('One.\n\n<!-- Two.\n\nThree. --> Four.\n<!-- a --> Five.\n<!-- never closed\n\nSix.'),
    ['One.', 'Four.', 'Five.', '<!-- never closed', 'Six.']);
});

test('a long page is given in parts that fit', () => {
  const units = splitSentences(Array.from({ length: 50 }, (_, i) => `Sentence number ${i + 1} is here.`).join(' '));
  const first = numbered(units, { maxChars: 300 });
  assert.ok(first.text.length <= 300);
  assert.ok(first.next !== null && numbered(units, { from: first.next, maxChars: 300 }).text.startsWith(`[${first.next}] `));
  assert.equal(numbered(units).next, null);
  assert.deepEqual(numbered([]), { text: '', next: null });
});

test('tidy keeps the words of links and drops their addresses', () => {
  assert.equal(tidy('See [the docs](https://x.example/a_(b)) and **this** `snake_case` > 3 &amp; more (https://y.example/z).'),
    'See the docs and this `snake_case` > 3 & more.');
});

test('the context names the thing: title, heading above, sentence before', () => {
  const page = '# Old Bridge\n\nIt crosses the river. It was opened in 1931.\n\n## Length\n\nIt is 1,280 metres long.\n\n'
    + 'Cars in a day:\n\n| Year | Cars |\n|---|---|\n| 1950 | 2,100 |\n| 1990 | 18,400 |\n';
  const units = splitSentences(page);
  const at = (/** @type {string} */ words) => units.find(({ text }) => text.includes(words))?.n ?? 0;
  assert.equal(contextOf(units, [at('1931')], 'Bridges'), 'Bridges\nOld Bridge\nIt crosses the river.');
  assert.equal(contextOf(units, [at('1,280')], 'Bridges'), 'Bridges\nLength', 'not a sentence of another section');
  assert.equal(contextOf(units, [at('18,400')], ''), 'Length\nCars in a day:', 'for a row the sentence before the table');
  assert.equal(contextOf(units, [99], 'Bridges'), 'Bridges');
  assert.equal(contextOf([], [1]), '');
});

/* ───────────── what holds for every page ───────────── */

/** Every piece of a quote stands in the page, and no context slips in. @param {string} page @param {string} name */
function checkPage(page, name) {
  const units = splitSentences(page);
  units.forEach(({ n, text, start, end }, i) => {
    assert.equal(n, i + 1, name);
    assert.ok(start >= (units[i - 1]?.end ?? 0) && end > start && end <= page.length, `${name} [${n}] stands in order`);
    assert.ok(text !== '' && !text.includes('\n'), `${name} [${n}] is one line`);
  });
  const all = units.map(({ n }) => n);
  // Each alone, neighbours, two with a gap, twelve in any order, all of them.
  const choices = [
    ...all.map((n) => [n]), ...all.map((n) => [n, n + 1]), ...all.map((n) => [n + 3, n]),
    ...all.map((n) => Array.from({ length: 12 }, (_, i) => ((n * 7 + i * 5) % all.length) + 1)), all,
  ];
  for (const numbers of choices) {
    const { quote, text } = quoteOf(page, units, numbers);
    for (const piece of quote.split(GAP)) {
      assert.ok(isQuoteFrom(piece, page), `${name} ${JSON.stringify(numbers.slice(0, 12))}: ${JSON.stringify(piece)}`);
    }
    assert.ok(text !== '', name);
  }
  return units;
}

test('every quote stands in its page, in every kind of page', () => {
  assert.ok(PAGES.size >= 5);
  for (const [name, page] of PAGES) assert.ok(checkPage(page, name).length > 5, name);
});

test('the same with line ends of Windows, without line ends, and cut off at any place', () => {
  for (const [name, page] of PAGES) {
    checkPage(page.replaceAll('\n', '\r\n'), `${name} with CRLF`);
    checkPage(page.replaceAll('\n', ' '), `${name} in one line`);
    for (let at = 1; at < page.length; at += 37) checkPage(page.slice(at, at + 160), `${name} from ${at}`);
  }
});

test('nothing readable is lost', () => {
  for (const [name, page] of PAGES) {
    const units = splitSentences(page);
    const between = units.map(({ start }, i) => page.slice(units[i - 1]?.end ?? 0, start)).join('\n')
      .replace(/<!--[\s\S]*?-->/g, '').replace(/[`~]{3,}\w*|\[!NOTE\]/g, '');
    assert.deepEqual(tidy(between).match(/\p{L}{3,}/gu) ?? [], [], name);
  }
});

test('pages with nothing, with one word, and with one endless line', () => {
  for (const empty of ['', ' ', '\n\n\n', '---', '| | |', '…', '```\n```', '<!-- note -->', '![](a.png)', '\0']) {
    assert.deepEqual(splitSentences(empty), [], JSON.stringify(empty));
    assert.deepEqual(quoteOf(empty, [], [1]), { quote: '', text: '', heading: '', numbers: [], unknown: [1] });
  }
  assert.deepEqual(checkPage('Closed', 'one word').map(({ text }) => text), ['Closed']);
  assert.deepEqual(checkPage('7', 'one digit').map(({ text }) => text), ['7']);
  for (const [name, line] of [
    ['words', 'word '.repeat(4000)], ['one word', 'a'.repeat(5000)], ['commas', 'seven, eight, '.repeat(900)],
    ['Chinese', '北桥很长'.repeat(900)], ['a row', `| ${'cell | '.repeat(900)}`], ['a heading', `# ${'word '.repeat(500)}`],
  ]) {
    const units = splitSentences(line);
    assert.ok(units.length >= 5 && units.every(({ text }) => text.length <= 600), `${name}: ${units.length} units`);
    // A word that was cut is no quote. Then there is none, and not half a word.
    for (const { n } of units) {
      const { quote } = quoteOf(line, units, [n]);
      assert.ok(quote === '' ? name === 'one word' || name === 'Chinese' : isQuoteFrom(quote, line), name);
    }
  }
});

/* ───────────── speed ───────────── */

/** @param {string} bad @param {number} [length] */
const fill = (bad, length = 200_000) => bad.repeat(Math.ceil(length / bad.length)).slice(0, length);

test('a page of 200,000 characters is split in well under a second', () => {
  const page = fill([...PAGES.values()].join('\n\n'));
  const started = performance.now();
  const units = splitSentences(page);
  const { quote } = quoteOf(page, units, [5, 6, 100, 400]);
  const took = performance.now() - started;
  assert.ok(units.length > 1000 && quote !== '');
  assert.ok(took < 1000, `${took.toFixed(0)} ms`); // about 80 ms on a free machine
});

test('no page makes it slow', () => {
  const bad = [
    '.', '. ', '...', '?!', '(', ')', '[', ']', '[[', '![', '](', '[a](', '[1]', '[a]', '1', '1 ', '1.', '1,', ' ', '\t', '\n', ' \n', '\r\n',
    '|', '| ', ' | ', '|\n', '| a | b |\n', '-', '- ', '-\n', '--- ', '|-', '=\n', '===\n', '#', '# ', '# a\n', '>', '> ', '\n> ', '<', '<a', '<sup>', '</sup>',
    '<sup>[1]', '<!--', '-->', '<!-- a', '&', '&#1;', '&amp;', '*', '**', '** a', '_', '_a', '`', '```', '```\n', '~~~\n', '"', '“', 'a', 'a ', 'A',
    'A. ', 'a.', 'a.B', 'z. B. ', 'Dr. ', '\n: a', '\\', 'http://', '(http://a ', '。', '「。」', '؟ ', '\u0301', '\0', '😀', '\ud800',
  ];
  for (const piece of bad) {
    const page = fill(piece);
    const started = performance.now();
    const units = splitSentences(page);
    quoteOf(page, units, [1, 2, 3, units.length]);
    contextOf(units, [2]);
    const took = performance.now() - started;
    assert.ok(took < 3000, `${JSON.stringify(piece)}: ${took.toFixed(0)} ms`);
  }
});
