/** Questions that ask what to choose, and sources that say it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { asksForChoice, judges } from '../../../../src/research/deep/judgement.js';

test('a question for a judgement is told from a question for facts', () => {
  for (const question of [
    'Zod or Valibot: which is the better choice for a small website?', 'Should I replace my gas boiler?',
    'Which is the best library for drawing charts?', 'Is it worth repairing a ten-year-old washing machine?',
    'What database would you recommend?', 'Lohnt sich eine Wärmepumpe im Altbau?', 'Soll ich Zod oder Valibot nehmen?',
    'Welche Bibliothek ist am besten?', 'Was ist besser, Gas oder Strom?', 'Welches Programm ist empfehlenswert?',
  ]) assert.equal(asksForChoice(question), true, question);
  for (const question of [
    'How long is the viaduct?', 'What is the best-known bridge in Fennwick?', 'What is the best time over 100 metres?',
    'Which is better known, the tower or the bridge?', 'Which bridge is the longest?', 'Wie hoch ist der Turm?',
    'Which programs are actively maintained?', 'Wie lautet die beste Zeit über 100 Meter?',
  ]) assert.equal(asksForChoice(question), false, question);
});

test('a source that judges is told from one that states facts', () => {
  for (const text of ['Valibot is better suited for small bundles.', 'The authors recommend the smaller one.',
    'Use Zod if you need many add-ons.', 'Für kleine Seiten ist Valibot geeignet.']) {
    assert.equal(judges(text), true, text);
  }
  for (const text of ['Valibot is 1.4 kB large.', 'Zod was first published in 2020.', 'Zod hat 40.000 Sterne.']) {
    assert.equal(judges(text), false, text);
  }
});
