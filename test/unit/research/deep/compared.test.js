/** Sentences that compare things have to say where the comparison holds. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { comparisonIn, conditionsOf, unlimited } from '../../../../src/research/deep/compared.js';

/** @param {string} text @param {object} [more] @returns {any} */
const claim = (text, more = {}) => ({ id: 'C1', text, quote: text, context: '', lang: 'en', ...more });
/** @param {RegExp} why @param {string} text @param {any[]} own */
const refused = (why, text, ...own) => assert.match(unlimited(text, own), why, text);
/** @param {string} text @param {any[]} own */
const passes = (text, ...own) => assert.equal(unlimited(text, own), '', text);

const FAST = 'Compressors at their fast settings';

test('what compares, and what only looks so', () => {
  for (const text of [
    'Packa has the highest ratio.', 'It is faster than Shrinko.', 'It has a higher ratio than Shrinko.',
    'It needs more memory than that.', 'It is the most expensive lamp.', 'Packa ist am schnellsten.',
    'Es hat die höchste Dichte.', 'Es ist schneller als Shrinko.', 'Es hat eine höhere Dichte als Shrinko.',
    'Es braucht mehr Speicher als Shrinko.',
  ]) assert.notEqual(comparisonIn(text), '', text);
  for (const text of [
    'It has more than 500 seats.', 'Most people like it.', 'It is one of the largest mills.',
    'It was used rather than sold.', 'The latest version is 3.2.', 'Es besteht aus Holz.',
    'Mehr als 500 Leute kamen.', 'Er arbeitete als Lehrer.', 'Sie kam später als Gast.',
    'It takes at least two days.', 'Der größte Teil ist aus Holz.', 'Anyone older than 18 may enter.',
  ]) assert.equal(comparisonIn(text), '', text);
});

test('a condition is found in the heading, in the sentence before and in the name of a row', () => {
  const found = (/** @type {string} */ quote, context = '') =>
    conditionsOf({ quote, context }).map(({ words }) => words);
  assert.deepEqual(found('The ratio is 2.1.', `Packers\n${FAST}\nAll of them ran at level 3.`),
    ['fast settings', 'level 3']);
  assert.deepEqual(found('Name | Ratio [...] shrinko 1.1.0 -1 | 2.883'), ['-1']);
  assert.deepEqual(found('Name | Ratio\npacka --fast=3 | 2.1'), ['--fast=3']);
  assert.deepEqual(found('Der Lack trocknet in 3 Stunden.', 'Trockenzeit bei 20 °C\nIm Sparmodus dauert es länger.'),
    ['bei 20 °C', 'Sparmodus']);
  assert.deepEqual(found('It is 2,469 m above sea level.', 'Settings\nChange the settings of your browser'), []);
  assert.deepEqual(found('Temperature | -5 | 7'), []);
});

test('a comparison names the condition of its claims, or says that it holds for what was compared', () => {
  const own = ['Packa has a ratio of 2.1.', 'Shrinko has a ratio of 1.9.']
    .map((text) => claim(text, { context: FAST }));
  refused(/“highest” compares things that were measured under a condition: “Compressors at their fast settings”/,
    'Packa has the highest ratio.', ...own);
  refused(/higher ratio than/, 'Packa has a higher ratio than Shrinko.', ...own);
  refused(/höhere Dichte als/, 'Packa erreicht eine höhere Dichte als Shrinko.', ...own);
  passes('With fast settings, Packa has the highest ratio.', ...own);
  passes('In the settings compared there, Packa has the highest ratio.', ...own);
  passes('In den dort verglichenen Einstellungen erreicht Packa die höchste Dichte.', ...own);
  passes('Packa has a ratio of 2.1, and Shrinko one of 1.9.', ...own);
  refused(/condition/, 'Packa is faster compared with Shrinko and has the highest ratio.', ...own);
});

test('the highest needs a limit when only the numbers say so', () => {
  const own = [claim('Lohm has 12 mills.'), claim('Varde has 9 mills.')];
  refused(/No statement says “most mills”|No statement says “the most”/, 'Lohm has the most mills.', ...own);
  passes('Of the two towns, Lohm has the most mills.', ...own);
  passes('Lohm has more mills than Varde.', ...own);
  passes('Lohm has the most mills.', claim('No town has more mills than Lohm.'), claim('Lohm has the most mills.'));
  passes('Das nützlichste Werkzeug ist der Hobel.', claim('The most useful tool is the plane.'));
});
