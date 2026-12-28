import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSentences, replaceRefused } from '../../../../src/research/deep/writing-check.js';

/** @param {string} id @param {string} text @param {object} [more] */
const claim = (id, text, more = {}) => /** @type {any} */ ({ id, slot: 'S1.1', text, quote: text, page: 'P1', sentences: [1], isQuote: false, support: 'all', ...more });
const CLAIMS = [
  claim('C1', 'The plant in Brevik made 1.2 million tonnes of glass in 2022.', { quote: 'In 2022, Nordglas made 1,203,456 tonnes at its plant in Brevik.' }),
  claim('C2', 'Marta Lind has run the plant since 3 May 2019.'),
  claim('C3', 'The plant does not burn coal.'),
  claim('C4', 'Sales in Sweden rose by 14 percent.', { quote: 'The report says that Sweden bought 14.3 percent more.' }),
  claim('C5', 'Ergebnis der Prüfung', { quote: 'Die Fabrik verbraucht 5 Megawatt Strom.' }),
];
const CONTEXT = {
  question: 'Is Nordglas the largest maker of glass in Europe, with 40 plants?',
  pages: /** @type {any[]} */ ([{ id: 'P1', url: 'https://www.reuters.com/a', title: 'Glass in Telemark', date: '2024-06-07' }]),
};
/** @param {string} text @param {unknown} [claims] */
const check = (text, claims = ['C1']) => checkSentences(/** @type {any} */ ([{ text, claims }]), CLAIMS, CONTEXT)[0];
/** @param {string} text @param {string[]} [claims] */
const passes = (text, claims) => assert.deepEqual(check(text, claims).problems, [], text);
/** @param {string} text @param {string[]} claims @param {RegExp} why */
const refused = (text, claims, why) => {
  const { ok, problems } = check(text, claims);
  assert.equal(ok, false, text);
  assert.match(problems.join('\n'), why);
};

test('a sentence needs a claim that exists', () => {
  passes('The plant made 1.2 million tonnes of glass.');
  refused('The plant made glass.', [], /names no statement/);
  refused('The plant made glass.', ['C99', 'constructor'], /names no statement/);
  assert.deepEqual(check('The plant made glass.', ['C1', 'C99', 'c1 ', '[C2]', 3]).claims, ['C1', 'C2', 'C3']);
  assert.deepEqual(check('The plant made glass.', null).claims, []);
});

test('marks that the model wrote into the text are taken out, and count', () => {
  const checked = check('The plant made glass [C1], run by Marta Lind (C2) [3].', []);
  assert.equal(checked.text, 'The plant made glass, run by Marta Lind.');
  assert.deepEqual(checked.claims, ['C1', 'C2', 'C3']);
});

test('a number has to be in the claims, their quotes or the question', () => {
  passes('It made 1,200,000 tonnes in 2022.');
  passes('It made 1,203,456 tonnes.');
  passes('Nordglas has 40 plants, and one of them made about 1.2 million tonnes.');
  passes('The two sources agree that it made glass.', ['C1', 'C2']);
  refused('It made 1.3 million tonnes.', ['C1'], /number 1\.3 million tonnes .*C1/);
  refused('It made glass in 2023.', ['C1'], /number 2023/);
  refused('Sales rose by 14 percent.', ['C1'], /number 14 percent/);
  refused('It made twelve kinds of glass.', ['C1'], /number twelve/);
  refused('Three plants made glass.', ['C1'], /number Three/);
});

test('a number with another unit is another number', () => {
  passes('Sales rose by 14 percent.', ['C4']);
  refused('Sales rose for 14 days.', ['C4'], /number 14 days/);
});

test('a date has to be known as far as it is said', () => {
  passes('She has run it since May 2019.', ['C2']);
  passes('She started on 2019-05-03.', ['C2']);
  refused('She has run it since 4 May 2019.', ['C2'], /date 4 May 2019/);
  refused('She has run it since June 2019.', ['C2'], /date June 2019/);
  refused('It made glass until 7 June 2024.', ['C1'], /7 June 2024/, 'the day of the page is not what the page says');
});

test('a name has to be known; from the source it may also be the site or the title', () => {
  passes('The plant is run by Marta Lind.', ['C2']);
  passes('According to Reuters, the plant in Telemark made glass.');
  passes('In Europe the Swedish market grew.', ['C4']);
  refused('In Europe the Danish market grew.', ['C4'], /name Danish/);
  passes('The plant belongs to Nordglas.');
  refused('The plant is run by Olaf Berg.', ['C2'], /name Olaf.*\n?.*name Berg/s);
  refused('The plant in Oslo made glass.', ['C1'], /name Oslo/);
});

test('"May" is a month where one is known, and no name at the start', () => {
  passes('May is when Marta Lind began.', ['C2']);
  passes('She began in May.', ['C2']);
  refused('It opened in May.', ['C1'], /name May/);
});

test('the first word of a sentence is a name only when the sources use it as one', () => {
  passes('Production reached 1.2 million tonnes.');
  passes('However, glass was made.');
  refused('Sweden made 1.2 million tonnes.', ['C1'], /name Sweden/);
  passes('Sweden bought more.', ['C4']);
});

test('in German every noun has a capital, so names are not checked there', () => {
  passes('Die Fabrik verbraucht 5 Megawatt und das Glas ist teuer.', ['C5']);
  refused('Die Fabrik verbraucht 6 Megawatt.', ['C5'], /number 6 Megawatt/);
});

test('words in quotation marks have to be the words of the source', () => {
  passes('It says that “Nordglas made 1,203,456 tonnes at its plant” in 2022.');
  passes('It is a so-called "glass plant".');
  refused('It says that “Nordglas made exactly 1,203,456 tonnes at its plant”.', ['C1'], /quotation marks/);
});

test('a "not" is neither lost nor added', () => {
  passes('The plant burns no coal.', ['C3']);
  passes('The plant does not burn coal, and it made glass.', ['C1', 'C3']);
  refused('The plant burns coal.', ['C3'], /"not"/);
  refused('The plant did not make glass.', ['C1'], /"not"/);
});

test('an empty sentence is refused, and what is no list has no sentences', () => {
  refused(' ', ['C1'], /empty/);
  refused(/** @type {any} */ (null), ['C1'], /empty/);
  assert.deepEqual(checkSentences(/** @type {any} */ (null), CLAIMS, CONTEXT), []);
});

test('a refused sentence is replaced by its claims, each of them once', () => {
  const claims = [...CLAIMS, claim('C6', 'It is run by hand', { isQuote: true })];
  const checked = checkSentences([
    { text: 'The plant made 1.2 million tonnes of glass.', claims: ['C1'] },
    { text: 'It made 9 tonnes and is run by Marta Lind.', claims: ['C1', 'C2', 'C6'] },
    { text: 'It is the best.', claims: [] },
  ], claims, CONTEXT);
  assert.deepEqual(replaceRefused(checked, claims), [
    { text: 'The plant made 1.2 million tonnes of glass.', claims: ['C1'] },
    { text: 'Marta Lind has run the plant since 3 May 2019.', claims: ['C2'] },
    { text: '“It is run by hand”', claims: ['C6'] },
  ]);
});
