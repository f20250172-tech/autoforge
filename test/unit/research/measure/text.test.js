// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { quoteOf, splitSentences } from '../../../../src/research/deep/sentences.js';
import { plain, quoteIn, wordsIn } from '../../../../src/research/measure/text.js';

/** @param {boolean} expected @param {Array<[string, string, string]>} cases what it is, the quotation, the page */
function check(expected, cases) {
  for (const [name, quote, page] of cases) assert.equal(quoteIn(quote, page), expected, name);
}

test('a quotation is compared word for word, but not by its markup', () => {
  const page = 'The bridge is **2,310 metres** long\u2014so the \u201croads office\u201d says[3]. It is red.';
  check(true, [['markup', 'The bridge is 2,310 metres long-so the "roads office" says', page]]);
  check(false, [
    ['another word', 'The bridge is 2,310 metres wide', page], ['nothing', '', page], ['only a gap', '...', page],
  ]);
});

test('other ways of writing the same are accepted', () => {
  check(true, [
    ['guillemets', 'He said \u00bbhello\u00ab to us', 'He said "hello" to us'],
    ['French guillemets', 'He said "hello" to us', 'He said \u00ab hello \u00bb to us'],
    ['an umlaut as two signs', 'the tower of K\u00f6nigsau', 'the tower of Ko\u0308nigsau'],
    ['a soft hyphen', 'the lighthouse is high', 'the light\u00adhouse is high'],
    ['a zero-width space', 'the lighthouse is high', 'the light\u200bhouse is high'],
    ['joined letters', 'the first office', 'the \ufb01rst office'],
    ['a footnote before the full stop', 'is 41 metres high. It is old', 'is 41 metres high[1]. It is old'],
    ['a footnote with two numbers', 'is 41 metres high. It is old', 'is 41 metres high [1, 2]. It is old'],
    ['a link in Markdown', 'built by Tolm in 1890', 'built by [Tolm](https://x.example/tolm) in 1890'],
    ['a link with its address in the text', 'built by Tolm in 1890', 'built by Tolm (https://x.example/tolm) in 1890'],
    ['an entity', 'Smith & Sons built it', 'Smith &amp; Sons built it'],
    ['a tag inside a word', 'the old tower', 'the <b>o</b>ld tower'],
    ['a formula that looks like a tag', 'then 5 mg is enough', 'if a <b then 5 mg is enough, c> d'],
    ['a square metre', 'an area of 41 m\u00b2', 'an area of 41 m2'],
  ]);
});

test('a raised digit is not a normal one', () => {
  check(true, [
    ['two ways to raise it', 'about 10^6 years', 'about 10\u2076 years'],
    ['the tag of a raised digit', 'about 10\u2076 years', 'about 10<sup>6</sup> years'],
  ]);
  check(false, [
    ['ten to the sixth is not 106', 'about 10\u2076 years', 'about 106 years'],
    ['and the other way round', 'about 106 years', 'about 10\u2076 years'],
  ]);
});

test('a number is never cut in two', () => {
  check(false, [
    ['the minus', '5 °C in January', 'The mean is -5 °C in January.'],
    ['the typographic minus', '5 °C in January', 'The mean is \u22125 °C in January.'],
    ['thousands with a comma', '310 metres long', 'The bridge is 2,310 metres long.'],
    ['thousands with a space', '310 metres long', 'The bridge is 2 310 metres long.'],
    ['thousands with a thin space, at the end', 'The bridge is 2', 'The bridge is 2\u2009310 metres long.'],
    ['a fraction', '10 people came', 'Only 1/10 people came.'],
    ['a power', 'is 4.7 x 10', 'is 4.7 x 10^18 metres'],
    ['a raised power', 'is 4.7 x 10', 'is 4.7 x 10\u00b9\u2078 metres'],
    ['the factor in front of a power', '10^18 metres in all', 'It is 4.7 × 10^18 metres in all.'],
    ['a decimal', '4 metres', '2.4 metres'],
    ['the word behind it', 'It cost 4', 'It cost 4 million crowns.'],
    ['the start of a range', '20 people came', 'About 10-20 people came.'],
    ['a range with a longer dash and spaces', '20 mg a day', 'Take 10 \u2013 20 mg a day.'],
    ['a range of years', '1936 it was closed', '1932-1936 it was closed'],
    ['a limit', '5 mg a day is safe', 'Less is better: < 5 mg a day is safe.'],
    ['a limit at the start of the page', '5 mg a day is safe', '\u2265 5 mg a day is safe.'],
    ['a limit with a currency', '$5 a month', 'It costs <$5 a month.'],
  ]);
  check(true, [
    ['cells of a table are no thousands', '310 | 1931', '| 12 | 310 | 1931 |'],
    ['the end of a range is there', 'was closed in 1932', 'It was closed in 1932-1936'],
    ['a version and its date are no range', '2031-05-17 with a new door', 'Version 1.2 - 2031-05-17 with a new door'],
    ['nor is an arrow a limit', '5 metres since May', 'It went from 4 -> 5 metres since May'],
    ['a range that is a link', 'about 10 [...] - 20 people', '[about 10](https://x.example/a) - 20 people'],
  ]);
});

test('an index or a mark that is not on the page changes the text', () => {
  check(false, [
    ['an index', 'the value of a[1] is 7', 'the value of a[0] is 7'],
    ['a number in brackets', 'dose [5] mg', 'dose [50] mg'],
    ['the content of what only looks like a tag', 'x <b 900> metres', 'x <b 41> metres'],
  ]);
  check(true, [['the same mark', 'It is 41 metres[2] high', 'It is 41 metres[2] high']]);
});

/* ───────────── gaps ───────────── */

const PAGE = 'The tower was built in the year 1890. It is old. About 900 people visit it in a week. '
  + 'It is 41 metres high and made of stone.';

test('a quotation may leave something out between two pieces that say something', () => {
  for (const gap of ['...', '[...]', '\u2026', '[\u2026]', '(...)', '(\u2026)']) {
    check(true, [[gap, `The tower was built ${gap} It is 41 metres high`, PAGE]]);
  }
  check(false, [
    ['the order counts', 'It is 41 metres high [...] The tower was built in', PAGE],
    ['pieces of three words', 'The tower was built in [...] 41 metres high', PAGE],
    ['a sentence put together', 'The tower ... is ... 900 ... metres high', PAGE],
    ['three gaps', 'The tower was built [...] About 900 people visit [...] It is 41 metres [...] and made of stone',
      PAGE],
  ]);
});

test('a gap does not hide a "not"', () => {
  check(false, [
    ['far apart', 'The drug ... cures the disease',
      'The drug does not work, and no study says that it cures the disease.'],
    ['long pieces', 'The office says that it is [...] safe to use in winter',
      'The office says that it is not safe to use in winter.'],
  ]);
});

test('the pieces of a quotation stand near each other', () => {
  const [first, second] = ['The tower was built of stone', 'It is 41 metres high'];
  const quote = `${first} [...] ${second}`;
  const words = (/** @type {number} */ count) => 'Something else happened there. '.repeat(count);
  check(true, [
    ['near', quote, `${first}.\n\n${words(20)}\n\n${second}.`],
    ['one paragraph', quote, `${first}. ${words(100)}${second}.`],
    // The first place is too far away, the second is not.
    ['the second place counts too', quote, `${first}.\n\n${words(100)}\n\n${first}.\n\n${second}.`],
  ]);
  check(false, [['another paragraph, far away', quote, `${first}.\n\n${words(100)}\n\n${second}.`]]);
});

test('what the bot quotes is real: rows of a small table, and links whose address it leaves out', () => {
  const page = '| Built | 1890 |\n|---|---|\n| Owner | [Coast office](https://coast.example/office) |\n'
    + '| Height | 41 m |\n\nThe [tower](https://coast.example/tower) is\n'
    + 'made of [granite](https://coast.example/granite "stone") and brick.';
  const units = splitSentences(page);
  for (const { n, text } of units) assert.equal(quoteIn(quoteOf(page, units, [n]).quote, page), true, text);
  const { quote } = quoteOf(page, units, [3]);
  assert.equal(quote, 'Built | 1890 [...] Height | 41 m');
  assert.equal(quoteIn('Built | 1890 [...] Height | 42 m', page), false);
  assert.equal(quoteIn('Built | 1890 [...] 41 m', page), false, 'half a row is no row');
});

/* ───────────── the words that a judge copied ───────────── */

test('a judge may leave out marks, signs of a list and lines of a table, but no word', () => {
  const report = '## Height\n\nThe lighthouse is 41 metres high [1]. It is old [2].\n\n1. Height: 41 metres [1, 2]\n'
    + '2. Age: 158 years\n\n| Name | Height |\n|---|---|\n| Skarholm | 41 metres [1] |';
  for (const words of [
    'The lighthouse is 41 metres high.', 'The lighthouse is 41 metres high. It is old.',
    '## Height The lighthouse is 41 metres high', 'Height: 41 metres Age: 158 years',
    'Height: 41 metres 2. Age: 158 years', 'Name Height Skarholm 41 metres', 'Skarholm, 41 metres',
    '| Skarholm | 41 metres [1] |', '"The lighthouse is 41 metres"',
  ]) assert.equal(wordsIn(words, report), true, words);
  for (const words of [
    'The lighthouse is 42 metres high', 'The lighthouse ... It is old', 'The lighthouse is high',
    'Skarholm 1 metres', '',
  ]) assert.equal(wordsIn(words, report), false, words);
});

test('a long page or a strange one takes no long time', () => {
  for (const text of [`${' '.repeat(50_000)}x`, '<a '.repeat(20_000), '<!--'.repeat(5000), '|-'.repeat(20_000),
    '['.repeat(50_000), '[a]('.repeat(20_000), '*'.repeat(50_000), '1 310'.repeat(20_000)]) {
    const start = process.cpuUsage().user;
    plain(text);
    assert.ok(process.cpuUsage().user - start < 2_000_000, text.slice(0, 5));
  }
});
