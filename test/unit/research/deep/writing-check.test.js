import assert from 'node:assert/strict';
import test from 'node:test';
import { checkSentences, replaceRefused } from '../../../../src/research/deep/writing-check.js';

/** @param {string} id @param {string} text @param {object} [more] */
const claim = (id, text, more = {}) => /** @type {any} */ ({
  id, slot: 'S1.1', text, quote: text, context: '', page: 'P1', sentences: [1], isQuote: false, support: 'all', ...more,
});
const CLAIMS = [
  claim('C1', 'The plant in Brevik made 1.2 million tonnes of glass in 2022.', { quote: 'In 2022, Nordglas made 1,203,456 tonnes at its plant in Brevik.' }),
  claim('C2', 'Marta Lind has run the plant since 3 May 2019.'),
  claim('C3', 'The plant does not burn coal.'),
  claim('C4', 'Sales in Sweden rose by 14 percent.', { quote: 'The report says that Sweden bought 14.3 percent more.' }),
  claim('C5', 'Ergebnis der Prüfung', { quote: 'Die Fabrik verbraucht 5 Megawatt Strom.' }),
  claim('C6', 'The plant needs the tolm3 library and a QX-99 controller.'),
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
  assert.deepEqual(check('The plant made glass, is run by Marta Lind and does not burn coal.',
    ['C1', 'C99', 'c1 ', '[C2]', 3]).claims, ['C1', 'C2', 'C3']);
  assert.deepEqual(check('The plant made glass.', null).claims, []);
});

test('marks that the model wrote into the text are taken out, and count', () => {
  const checked = check('The plant made glass [C1], run by Marta Lind (C2), and does not burn coal [3].', []);
  assert.equal(checked.text, 'The plant made glass, run by Marta Lind, and does not burn coal.');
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
  refused('It opened in May.', ['C1'], /date May/);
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

test('a German compound with a technical name is that name', () => {
  passes('Die Anlage braucht die tolm3-Bibliothek und einen QX-99-Regler.', ['C6']);
  passes('Die Anlage braucht die TOLM3-Bibliothek.', ['C6']);
  refused('Die Anlage braucht die tolm4-Bibliothek.', ['C6'], /name tolm4-Bibliothek/);
  refused('Die Anlage braucht einen QX-98-Regler.', ['C6'], /name QX-98-Regler/);
  refused('Die Anlage braucht tolm3-5.', ['C6'], /name tolm3-5/);
});

test('a comparison has to say where it holds, and may use the numbers of the condition', () => {
  const context = 'Glass and steel at 20 °C';
  const claims = [
    claim('C1', 'The glass bends by 4 mm.', { context }), claim('C2', 'The steel bends by 9 mm.', { context }),
  ];
  const [plain, limited] = checkSentences([
    { text: 'The steel bends more easily than the glass.', claims: ['C1', 'C2'] },
    { text: 'At 20 °C, the steel bends more easily than the glass.', claims: ['C1', 'C2'] },
  ], claims, CONTEXT);
  assert.match(plain.problems.join(), /measured under a condition: “Glass and steel at 20 °C”/);
  assert.deepEqual(limited.problems, []);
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
  refused('The plant never made glass.', ['C1'], /"not"/);
});

test('a "not" that may only be another way of saying it is a question for the last look', () => {
  // "Runs on wind alone" may well mean that no coal is burnt. Code cannot tell.
  const { ok, signs } = check('The plant runs on wind.', ['C3']);
  assert.deepEqual([ok, signs], [true, ['"not": only one side has a "not". Do the statements still say the same?']]);
  assert.equal(check('The plant burns no coal.', ['C3']).signs, undefined);
});

test('two facts that changed places are refused, although every figure and name is known', () => {
  const claims = [claim('C1', 'The Tern 4 weighs 11 kg.'), claim('C2', 'The Skua 2 weighs 13 kg.')];
  const [wrong, right] = checkSentences([
    { text: 'The Tern 4 weighs 13 kg and the Skua 2 weighs 11 kg.', claims: ['C1', 'C2'] },
    { text: 'The Skua 2 weighs 13 kg and the Tern 4 weighs 11 kg.', claims: ['C1', 'C2'] },
  ], claims, { question: 'How heavy are they?', pages: [] });
  assert.deepEqual([wrong.ok, wrong.problems[0]],
    [false, '“Tern” and “13 kg” stand together here, and in none of C1, C2.']);
  assert.deepEqual([right.ok, right.problems], [true, []]);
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

test('a claim that has nothing to do with the sentence proves nothing there', () => {
  const claims = [claim('C1', 'The dishwasher needs 9 litres of water.'),
    claim('C2', 'The dishwasher has a blue door.'),
    claim('C3', 'It takes 9 litres for each run of the dishwasher.'), claim('C4', 'Das Gerät hat eine blaue Tür.')];
  const one = (/** @type {string} */ text, /** @type {string[]} */ ids) =>
    checkSentences([{ text, claims: ids }], claims, { question: 'How much water does it need?', pages: [] })[0];
  const found = one('A dishwasher needs 9 litres of water.', ['C1', 'C2', 'C3']);
  assert.deepEqual([found.ok, found.claims, found.apart], [true, ['C1', 'C3'], ['C2']]);
  // Nobody can tell from the words: another language, a sentence about all of them, or no word of any claim.
  assert.deepEqual(one('A dishwasher needs 9 litres of water.', ['C1', 'C4']).claims, ['C1', 'C4']);
  assert.deepEqual(one('Both statements are about the dishwasher and its water.', ['C1', 'C2']).claims, ['C1', 'C2']);
  assert.deepEqual(one('The machine is a dishwasher.', ['C1', 'C2']).claims, ['C1', 'C2']);
  assert.deepEqual(one('The dishwasher needs 9 litres of water and has a blue door.', ['C1', 'C2']).claims,
    ['C1', 'C2']);
});

test('what a sentence was said to rest on and does not say stands behind it, unless another sentence says it', () => {
  const claims = [claim('C1', 'The machine needs 9 litres.'), claim('C2', 'The door is blue.'),
    claim('C3', 'The hose is long.'), claim('C4', 'The lamp is red.')];
  const good = (/** @type {string} */ text, /** @type {string[]} */ ids, /** @type {string[]} */ apart) =>
    ({ ok: true, text, claims: ids, problems: [], apart });
  assert.deepEqual(replaceRefused([good('It needs 9 litres.', ['C1'], ['C2'])], claims).map(({ text }) => text),
    ['It needs 9 litres.', 'The door is blue.']);
  const both = [good('It needs 9 litres.', ['C1'], ['C2']), good('A blue door.', ['C2'], [])];
  assert.deepEqual(replaceRefused(both, claims)
    .map(({ text }) => text), ['It needs 9 litres.', 'A blue door.']);
  assert.equal(replaceRefused([good('It needs 9 litres.', ['C1'], ['C2', 'C3', 'C4'])], claims).length, 3);
});
