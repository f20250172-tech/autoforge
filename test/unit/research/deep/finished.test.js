/** The last look at joined sentences: what a yes is worth when the model says it to everything. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmFinished } from '../../../../src/research/deep/finished.js';
import { briefFor, createDesk, slot } from './desk.js';

/**
 * @param {import('node:test').TestContext} t
 * @param {string} text the joined sentence
 * @param {string[]} lines the statements behind it
 * @param {Array<[string, string]>} pieces of the answer: what the sentence says, and what the statements say about it
 * @param {string} [question]
 * @returns {Promise<boolean>} whether the sentence may stand there after a yes with these reasons
 */
async function passes(t, text, lines, pieces, question = 'What is it like there?') {
  const facts = pieces.map(([claim, quote]) => ({ claim, quote, same: true }));
  const answer = { pairs: [{ pair: 1, facts, covered: true }] };
  const brief = briefFor(question, [slot('S1.1', 'what it is like')]);
  const { study } = createDesk(t, { answers: [answer, answer], brief });
  const claims = lines.map((_, i) => `C${i + 1}`);
  const [[sentence]] = await confirmFinished(study, [{
    drafts: [{ text, claims, ok: true, problems: [], signs: [] }],
    statements: new Map(lines.map((line, i) => [claims[i], { text: line, line }])),
  }]);
  return sentence.ok;
}

const INNS = ['A room at the Heron costs 60 euros.', 'A room at the Plover costs 85 euros.'];

test('a right sentence passes, taken apart in the way in which real models do it', async (t) => {
  assert.equal(await passes(t, 'You pay 60 euros for a room at the Heron and 85 euros for one at the Plover.', INNS, [
    ['You pay 60 euros for a room at the Heron', INNS[0]], ['85 euros for one at the Plover', INNS[1]],
  ]), true);
  const version = ['The newest version of tideline on npm is 4.0.2, published on 2026-11-05.',
    'The licence of tideline 4.0.2 is MIT.'];
  assert.equal(await passes(t, 'Version 4.0.2 of tideline was published on 5 November 2026, and its licence is MIT.',
    version, [['Version 4.0.2 of tideline', 'The newest version of tideline on npm is 4.0.2'],
      ['published on 5 November 2026', 'published on 2026-11-05'], ['its licence is MIT', version[1]]]), true);
  assert.equal(await passes(t, 'Der Eintritt im Moorbad kostet 7 Euro und im Seebad 1.100 Euro.',
    ['Admission to the Moorbad costs 7 euros.', 'Admission to the Seebad costs 1,100 euros.'], [
      ['Der Eintritt im Moorbad kostet 7 Euro', 'Admission to the Moorbad costs 7 euros'],
      ['im Seebad 1.100 Euro', 'Admission to the Seebad costs 1,100 euros']]), true);
});

test('the whole sentence as its own reason shows nothing', async (t) => {
  const wrong = 'A room costs 60 euros at the Heron and 85 euros at the Plover, since the view is better.';
  assert.equal(await passes(t, wrong, INNS, [[wrong, INNS.join('\n')]]), false);
  assert.equal(await passes(t, wrong, INNS, [[wrong, INNS[0]]]), false);
});

test('a yes that says nothing about one of the statements does not count', async (t) => {
  const wrong = 'A room at the Heron costs 60 euros, like at the Plover.';
  assert.equal(await passes(t, wrong, INNS, [['A room at the Heron costs 60 euros', INNS[0]]]), false);
});

test('a piece with another number than the statement that it names is not the same, whoever says so', async (t) => {
  const both = 'Both inns charge 60 euros for a room.';
  assert.equal(await passes(t, both, INNS,
    [['a room at the Heron costs 60 euros', INNS[0]], ['a room at the Plover costs 60 euros', INNS[1]]]), false);
  assert.equal(await passes(t, both, INNS,
    [['a room at the Heron costs 60 euros', INNS[0]],
      ['a room at the Plover costs 60 euros', 'A room at the Plover costs 60 euros.']]), false, 'a made-up quotation');
  // Here every word stands in the statements, and only the number tells that it is wrong.
  assert.equal(await passes(t, 'A room costs 60 euros at the Heron and at the Plover.', INNS,
    [['A room costs 60 euros at the Heron', INNS[0]], ['A room costs 60 euros at the Plover', INNS[1]]]), false);
});

test('a detail or a reason that hangs on a statement about something else is not the same', async (t) => {
  const pool = ['The Moorbad is open until 20:00.', 'The Moorbad is heated.'];
  const open = /** @type {[string, string]} */ (['The Moorbad is open until 20:00', pool[0]]);
  assert.equal(await passes(t, 'The Moorbad is open until 20:00, because it is heated.', pool,
    [open, ['because it is heated', pool[1]]]), false);
  assert.equal(await passes(t, 'The Moorbad is open until 20:00 and is heated, and children swim free.', pool,
    [open, ['is heated', pool[1]], ['children swim free', pool[0]]]), false);
  assert.equal(await passes(t, 'The Moorbad is open until 20:00, and it is a heated one.', pool,
    [open, ['it is a heated one', pool[1]]]), true);
});

test('a piece with words of its own needs more of the statement than the words of the question', async (t) => {
  const question = 'What does a room at the Heron and at the Plover cost, and is the Heron open?';
  const plover = /** @type {[string, string]} */ (['a room at the Plover costs 85 euros', INNS[1]]);
  assert.equal(await passes(t, 'Dogs sleep free at the Heron, and a room at the Plover costs 85 euros.', INNS,
    [['Dogs sleep free at the Heron', INNS[0]], plover], question), false);
  assert.equal(await passes(t, 'The Heron is dearer than the Plover.', INNS,
    [['The Heron is dearer', INNS[0]], ['than the Plover', INNS[1]]], question), false);
  // Nothing but words of the question is the answer to a yes or no.
  assert.equal(await passes(t, 'The Heron is open, and a room at the Plover costs 85 euros.',
    ['The Heron is open.', INNS[1]], [['The Heron is open', 'The Heron is open.'], plover], question), true);
});
