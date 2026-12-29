/** What stands around a quotation and takes it back. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { doubtsAt } from '../../../../src/research/deep/doubts.js';
import { splitSentences } from '../../../../src/research/deep/sentences.js';

const SAID = 'The bell weighs 14 tonnes.';
/** @param {string} text */
const about = (text) => {
  const units = splitSentences(text);
  return doubtsAt(units, [units.findIndex((unit) => /14 (?:tonnes|Tonnen)/.test(unit.text)) + 1]);
};
const under = (/** @type {string} */ heading) => `# The bell\n\nIt hangs in the tower.\n\n## ${heading}\n\n${SAID}`;

test('the next sentence, a label or the heading can say that it is wrong', () => {
  for (const text of [
    `${SAID} That is wrong.`, `${SAID} This number is a mistake from an old guide.`, `${SAID} However, this is not true.`,
    'Die Glocke wiegt 14 Tonnen. Das stimmt so nicht.', 'Die Glocke wiegt 14 Tonnen. Diese Angabe ist falsch.',
    'Myth 3: The bell weighs 14 tonnes.', under('Popular misconceptions'), under('Verbreitete Irrtümer'),
  ]) assert.equal(about(text).isTakenBack, true, text);
});

test('what speaks of something else takes nothing back', () => {
  for (const text of [
    SAID, `${SAID} It was cast in 1801.`, `${SAID} That is not wrong, but it leaves out the clapper.`,
    `${SAID} The older figure of 9 tonnes is wrong.`, `${SAID} This is not true of the small bell.`,
    'Die Glocke wiegt 14 Tonnen. Das ist nicht wenig.',
    under('Myths and facts'), under('Myths of the Greeks'), under('Mistakes to avoid'),
  ]) assert.equal(about(text).isTakenBack, false, text);
});

test('the sentence behind is that of the same part of the page', () => {
  assert.equal(about(`${SAID} It was cast in 1801.`).after, 'It was cast in 1801.');
  assert.equal(about(`${SAID}\n\n## Mass times\n\nEvery Sunday.`).after, '');
  assert.deepEqual(doubtsAt([], [3]), { after: '', isTakenBack: false });
});
