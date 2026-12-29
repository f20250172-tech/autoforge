import assert from 'node:assert/strict';
import test from 'node:test';
import { factsIn } from '../../../../src/research/deep/facts.js';
import { languageOf } from '../../../../src/research/deep/language.js';
import { compareQuantities } from '../../../../src/research/deep/quantities.js';

/** @param {string} text @param {string | null} [lang] */
const amounts = (text, lang = 'en') => factsIn(text, { lang }).quantities.map((q) =>
  [Number(q.value.toPrecision(12)), q.unit?.measure, q.per || undefined].filter((part) => part !== undefined).join(' '));
/** The first number of a text. @param {string} text @param {string | null} [lang] */
const one = (text, lang = 'en') => factsIn(text, { lang }).quantities[0];
/** @param {string} said @param {string} known @param {string | null} [lang] */
const verdict = (said, known, lang = 'en') => compareQuantities(one(said, lang), one(known, lang));

test('one number in many ways of writing', () => {
  for (const text of ['1,828 trials', '1 828 trials', '1\u202f828 trials', "1'828 trials"]) {
    assert.deepEqual(amounts(text), ['1828'], text);
  }
  assert.deepEqual(amounts('1.2 million people, 10M downloads, $5m, 3k stars'), ['1200000', '10000000', '5000000 usd', '3000']);
  assert.deepEqual(amounts('twenty-seven ships, two hundred and five ships, a hundred ships, a million ships, two dozen ships'),
    ['27', '205', '100', '1000000', '24']);
  assert.deepEqual(amounts('three and a half times, half a year, 3½ days'), ['3.5 times', '6 months', '302400 time']);
  assert.deepEqual(amounts('siebenundzwanzig Länder, zweihundertfünf Schiffe, das Dreieinhalbfache, anderthalb Jahre', 'de'),
    ['27', '205', '3.5 times', '18 months']);
});

test('the language decides what a comma and a full stop mean', () => {
  assert.deepEqual([one('14,700 km', 'en').value, one('14,700 km', 'de').value], [14_700_000, 14_700]);
  assert.deepEqual([one('35.000 m³', 'en').value, one('35.000 m³', 'de').value], [35_000, 35_000_000]);
  assert.equal(one('1.234.567,8 Euro', 'de').value, 1_234_567.8);
  assert.deepEqual([one('eine Billion Euro', 'de').value, one('one billion euros').value], [1e12, 1e9]);
  // The same digits in two languages.
  assert.equal(compareQuantities(one('14,700 km', 'en'), one('14.700 km', 'de')), 'same');
  assert.equal(compareQuantities(one('14.7 km', 'en'), one('14,700 km', 'de')), 'same');
  assert.equal(compareQuantities(one('14.7 km', 'en'), one('14,700 km', 'en')), 'no');
});

test('where no language is known, both readings are possible and a reader has to look', () => {
  assert.equal(compareQuantities(one('14.7', 'en'), one('| 14,700 |', null)), 'near');
  assert.equal(compareQuantities(one('14,700', 'en'), one('| 14,700 |', null)), 'same');
  assert.equal(compareQuantities(one('14.8', 'en'), one('| 14,700 |', null)), 'no');
});

test('units are recognised and converted, and other units are told apart', () => {
  assert.deepEqual(amounts('2 percent, 3 percentage points, 10x and 5 per cent, 7 ‰'),
    ['2 percent', '3 percentage points', '10 times', '5 percent', '0.7 percent']);
  assert.deepEqual(amounts('5 km², 5 km2, 3 m³ and 2.3 ms/century'), ['5000000 area', '5000000 area', '3000 volume', '0.0023 time months 1200']);
  assert.deepEqual(amounts('1 to 4.5 kWh, and 5, 6 or 7 days'), ['1 energy', '4.5 energy', '432000 time', '518400 time', '604800 time']);
  for (const [said, known, expected] of [
    ['one hour', '3600 seconds', 'same'], ['0.5 km', '500 m', 'same'], ['100 km/h', '62.1 mph', 'same'],
    ['8 ms', '8 seconds', 'unit'], ['8 percentage points', '8%', 'unit'], ['8 percent', '8 days', 'unit'],
    ['2.3 ms per year', '2.3 ms/century', 'unit'], ['5 euros a day', '5 euros a week', 'unit'], ['16 inches', '16 cm', 'unit'],
  ]) assert.equal(verdict(said, known), expected, `${said} / ${known}`);
});

test('what only looks like a unit is none', () => {
  assert.deepEqual(amounts('It opened 5 in all, 16 in (6.3 in), 10 x 20 trays, 3 Gs'), ['5', '16', '0.16002 length', '10', '20', '3']);
  assert.deepEqual(amounts('in her 30s and the 80s'), ['30', '80']);
});

test('a number is rounded only as far as it is written, and never made finer', () => {
  for (const [said, known, expected] of [
    ['about 1.5 times', '1.48 times', 'same'], ['1.5 times', '1.48 times', 'same'], ['1.6 times', '1.48 times', 'no'],
    ['1.48 times', '1.5 times', 'no'], ['about 230 people', '233 people', 'same'], ['about 5 people', '7 people', 'no'],
    ['4 kg', '3.6 kg', 'no'], ['about 4 kg', '3.6 kg', 'no'], ['about 4 kg', '3.8 kg', 'same'],
    ['a third', '33.3%', 'same'], ['a third', '28%', 'no'], ['half', '50 percent', 'same'],
    ['over 200 people', '233 people', 'same'], ['over 200 people', '180 people', 'no'], ['over 200 people', '600 people', 'no'],
    ['under 250 people', '233 people', 'same'], ['1,200 km', '1,203 km', 'same'], ['1,200 km', '1,260 km', 'no'],
  ]) assert.equal(verdict(said, known), expected, `${said} / ${known}`);
});

test('a number without a unit is rounded only for a reader, and not at all behind a name', () => {
  assert.equal(verdict('230 people', '233 people'), 'near');
  assert.equal(verdict('4.5 stars', '4.48 stars'), 'near');
  assert.equal(verdict('It needs Python 3.1', 'It needs Python 3.14'), 'no');
  assert.equal(verdict('It needs Python 3.1', 'It needs Python 3.10'), 'no');
  assert.equal(verdict('version 22', 'version 22.0.0'), 'same');
  assert.equal(verdict('in 2020', 'in 2019'), 'no');
});

test('"over", "up to" and "about" are read, and "no fewer than" is a lower bound', () => {
  for (const text of ['over 70%', 'more than 70%', 'at least 70%', 'no fewer than 70%', 'not less than 70%', '> 70%']) {
    assert.equal(one(text).bound, 'over', text);
  }
  for (const text of ['up to 70%', 'under 70%', 'at most 70%', 'no more than 70%', 'fewer than 70%', '<70%']) {
    assert.equal(one(text).bound, 'under', text);
  }
  assert.equal(one('mindestens 5 Jahre', 'de').bound, 'over');
  assert.equal(one('höchstens fünf Jahre', 'de').bound, 'under');
  for (const text of ['roughly 40 people', '~40 people', 'about $40']) assert.equal(one(text).about, true, text);
  assert.equal(one('The handover 40 people').bound, null);
});

test('another sign is another temperature, and for other measures something to look at', () => {
  assert.equal(verdict('5 °C', '-5 °C'), 'no');
  assert.equal(verdict('It fell by 0.5 mm', 'a change of -0.5 mm'), 'near');
  assert.equal(verdict('It fell by 0.6 mm', 'a change of -0.5 mm'), 'no');
});

test('KB is written for 1000 and for 1024 bytes', () => {
  assert.equal(verdict('16 KB', '16 KiB'), 'same');
  assert.equal(verdict('16 kB', '16 KB'), 'same');
  assert.equal(verdict('17 kB', '16 KB'), 'no');
});

test('names with digits are not amounts, and years are marked', () => {
  const { quantities, codes } = factsIn('GPT-4, Llama-3.2-1B, SHA256, at 21:40 and the 5:2 diet, top-10, v22.0.0, in 2019', { lang: 'en' });
  assert.deepEqual(quantities.map((q) => [q.written, q.year]), [['10', false], ['22.0.0', false], ['2019', true]]);
  assert.deepEqual(codes.map(({ text }) => text), ['GPT-4', 'Llama-3.2-1B', 'SHA256', '21:40', '5:2']);
});

test('a century is known by its number, written as a word too, and "pro" makes a rate', () => {
  assert.equal(verdict('in the 19th century', 'in the nineteenth century'), 'same');
  assert.equal(verdict('im 19. Jahrhundert', 'im neunzehnten Jahrhundert', 'de'), 'same');
  assert.equal(verdict('im einundzwanzigsten Jahrhundert', 'im 20. Jahrhundert', 'de'), 'no');
  assert.deepEqual(amounts('in the last century, the second bridge, two centuries'), ['2400 months']);
  assert.equal(verdict('70 Meilen pro Stunde', '113 km/h', 'de'), 'same');
  assert.deepEqual(amounts('four Pro Bowl players, 4 per day'), ['4', '4 time 86400']);
});

test('small words that are no numbers', () => {
  assert.deepEqual(amounts('one of them, the first half, a third party, a second look, ein Tunnel', null), []);
  assert.deepEqual(amounts('Die Bahn hat ein Problem mit einem Jahr und einer Million Gästen', 'de'), ['12 months', '1000000']);
  assert.deepEqual(amounts('acht Jahre'), [], 'an English text has no German numbers');
});

test('the language of a text', () => {
  for (const [text, expected] of [
    ['Der Tunnel ist die längste Verbindung.', 'de'], ['The tunnel is the longest of them.', 'en'],
    ['Le tunnel est la plus longue des liaisons et il ne ferme pas.', 'fr'], ['| 105 | 1,481 |', null], ['', null],
  ]) assert.equal(languageOf(/** @type {string} */ (text)), expected, String(text));
});

test('a short question has its language, also when it begins with a word that two languages have', () => {
  for (const [text, expected] of [
    ['Was kostet Moos?', 'de'], ['Was kostet Strom in Dresden?', 'de'], ['Seit wann gibt es die neueste Version?', 'de'],
    ['Wer baut Moos?', 'de'], ['Welche Version hat Moos?', 'de'], ['How much does moss cost?', 'en'],
    ['Was it opened in 1987?', 'en'], ['What is moss?', 'en'], ['Wie heeft de toren gebouwd?', null],
  ]) assert.equal(languageOf(/** @type {string} */ (text)), expected, String(text));
});

test('no text makes the reading slow', () => {
  const size = 200_000;
  for (const piece of ['1', '1,', '1 ', '111 ', '111.', '.', '-', ' ', '(', '[', '^', '½', 'one ', 'a-', 'a1.', 'May ', '5 May ', '2019-', 'x', 'ein',
    'half a ', '$', '1:', '~', "'", '\n', '\u00b2', '12 to ']) {
    const text = piece.repeat(Math.ceil(size / piece.length));
    for (const hostile of [text, `a${text}b`, `1${text}1`]) {
      const started = performance.now();
      factsIn(hostile);
      const took = performance.now() - started;
      assert.ok(took < 3000, `${JSON.stringify(piece)}: ${Math.round(took)} ms`);
    }
  }
});
