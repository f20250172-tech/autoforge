/** The numbers behind a sentence: few, the best, and each at its place. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { newCiter } from '../../../../src/research/deep/marks.js';
import { claimOf, documentOf } from './desk.js';

/**
 * @param {Array<{ thing?: string, texts: string[], classes?: string[], origins?: string[] }>} statements each with
 *   one claim on a page of its own for every text
 */
function citer(statements) {
  const claims = [];
  const pages = [];
  const groups = statements.map(({ thing, texts, classes = [], origins = [] }, i) => {
    const ids = texts.map((text, at) => {
      const n = claims.length + 1;
      pages.push(documentOf(`P${n}`, text, {
        ...(classes[at] && { class: classes[at] }), ...(origins[at] && { origin: origins[at] }),
      }).page);
      claims.push(claimOf(`C${n}`, `P${n}`, text));
      return `C${n}`;
    });
    return { id: `G${i + 1}`, slot: 'S1.1', lead: ids[0], claims: ids, origins: 1, classes: [], newest: null, thing };
  });
  const made = newCiter(/** @type {any} */ ({ claims, pages, groups }));
  return { ...made, all: claims.map(({ id }) => id), quotes: () => made.evidence.map(({ quote }) => quote) };
}
const marks = (/** @type {string} */ text) => text.match(/\[\d+\]/g)?.length ?? 0;

test('one statement of seventeen sources shows four, the best of them, and the others stay in the evidence', () => {
  const texts = Array.from({ length: 17 }, (_, i) => `Text ${'abcdefghijklmnopq'[i]}`);
  const classes = texts.map((_, i) => (i === 11 ? 'authority' : i === 5 ? 'study' : 'community'));
  const { sentence, numbers, all, quotes } = citer([{ texts, classes }]);
  const shown = sentence({ text: 'Moss is green.', claims: all });
  assert.equal(shown, 'Moss is green [1][2][3][4].');
  for (const wanted of ['Text a', 'Text l', 'Text f']) assert.ok(quotes().includes(wanted), wanted);
  assert.equal(numbers(all).length, 17);
});

test('copies of one text are not shown as further sources', () => {
  const { sentence, all } = citer([{ texts: ['Text a', 'Text b', 'Text c'], origins: ['P1', 'P1', 'P1'] }]);
  assert.equal(sentence({ text: 'Moss is green.', claims: all }), 'Moss is green [1].');
});

test('in a sentence about several things each has its own source behind its name', () => {
  const { sentence, all, quotes } = citer([
    { thing: 'mossworks/plume', texts: ['Plume is a program.'] },
    { thing: 'Plume Pro', texts: ['Plume Pro is one too.'] },
    { thing: 'Fern_press', texts: ['Fern_press is one.', 'So is Fern_press.', 'Fern_press again.'] },
  ]);
  assert.equal(sentence({ text: 'Three programs do it: Plume, Plume Pro and Fern_press!', claims: all }),
    'Three programs do it: Plume [1], Plume Pro [2] and Fern_press [3][4]!');
  assert.deepEqual(quotes(),
    ['Plume is a program.', 'Plume Pro is one too.', 'Fern_press is one.', 'So is Fern_press.']);
});

test('what belongs to no name in the sentence stands at its end', () => {
  const { sentence, all } = citer([
    { thing: 'Plume', texts: ['a'] }, { thing: 'Sedge', texts: ['b'] }, { thing: 'Rush', texts: ['c'] },
  ]);
  assert.equal(sentence({ text: 'Plume and Sedge are free.', claims: all }), 'Plume [1] and Sedge [2] are free [3].');
  const none = citer(Array.from({ length: 7 }, (_, i) => ({ thing: `Thing ${'abcdefg'[i]}`, texts: [`Text ${i}`] })));
  assert.equal(marks(none.sentence({ text: 'Seven programs do it.', claims: none.all })), 4);
});

test('what proves a number of the sentence is always shown', () => {
  const heights = [41, 23, 17, 35, 29, 12];
  const { sentence, all } = citer(heights.map((height) => ({ texts: [`It is ${height} metres high.`] })));
  const text = `The heights are ${heights.join(', ')} metres.`;
  assert.equal(marks(sentence({ text, claims: all })), 6);
});

test('a sentence that rests on nothing is not shown', () => {
  assert.equal(citer([]).sentence({ text: 'So it is.', claims: ['C9'] }), '');
});
