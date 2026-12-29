/** Two facts that changed places between two things. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { exchangedIn } from '../../../../src/research/deep/exchanged.js';
import { claimOf } from './desk.js';

/** @param {string} text @param {string[]} facts */
const pairs = (text, facts, lang = 'en') =>
  exchangedIn(text, facts.map((fact, i) => claimOf(`C${i + 1}`, 'P1', fact, { lang })))
    .map(({ thing, figure }) => `${thing}: ${figure}`);

const WEIGHT = ['The Tern 4 weighs 11 kg.', 'The Skua 2 weighs 13 kg.'];
const HISTORY = ['The mill was built in 1790.', 'The mill burned down in 1911.'];
const FERRY = ['Im Sommer fährt die Fähre 14-mal am Tag.', 'Im Winter fährt die Fähre 3-mal am Tag.'];
const DAYS = ['Version 3.1 of Osprey was published on 4 May 2026.',
  'Version 2.8 of Plover was published on 9 May 2026.'];

test('a figure that stands beside the other thing is found', () => {
  for (const text of ['The Tern 4 weighs 13 kg and the Skua 2 weighs 11 kg.',
    'At 13 kg the Tern 4 is no heavyweight, and 11 kg is what the Skua 2 weighs.',
    'The Tern 4 and the Skua 2 weigh 13 kg and 11 kg.']) {
    assert.deepEqual(pairs(text, WEIGHT), ['Tern: 13 kg', 'Skua: 11 kg'], text);
  }
  assert.deepEqual(pairs('The mill was built in 1911 and burned down in 1790.', HISTORY),
    ['built: 1911', 'burned: 1790']);
  assert.equal(pairs('Die Fähre fährt im Sommer 3-mal und im Winter 14-mal am Tag.', FERRY, 'de').length, 2);
  assert.equal(pairs('Osprey was published on 9 May 2026 and Plover on 4 May 2026.', DAYS).length, 2);
});

test('the same facts in any other order are right, and what is not plain is left to the last look', () => {
  for (const text of ['The Tern 4 weighs 11 kg, the Skua 2 weighs 13 kg.',
    'The Skua 2 (13 kg) is heavier than the Tern 4 (11 kg).',
    'The Tern 4 and the Skua 2 weigh 11 kg and 13 kg.', 'With 11 kg the Tern 4 is lighter than the Skua 2 with 13 kg.',
    // One figure stands before its thing and one behind it: no order that a rule could read.
    'The Tern 4 weighs 11 kg, against 13 kg for the Skua 2.', 'The Tern 4 weighs 13 kg.',
    'Both the Tern 4 and the Skua 2 weigh more than 10 kg.']) assert.deepEqual(pairs(text, WEIGHT), [], text);
  assert.deepEqual(pairs('Built in 1790, the mill burned down in 1911.', HISTORY), []);
  assert.deepEqual(pairs('The mill burned down in 1911; it had been built in 1790.', HISTORY), []);
  assert.deepEqual(pairs('Im Winter fährt die Fähre 3-mal am Tag, im Sommer 14-mal.', FERRY, 'de'), []);
  assert.deepEqual(pairs('Osprey 3.1 was published on 4 May 2026 and Plover 2.8 on 9 May 2026.', DAYS), []);
});

test('statements in another language than the sentence say nothing about the places', () => {
  const claims = [claimOf('C1', 'P1', 'Das Tern 4 wiegt 11 kg und ist sehr leicht.', { lang: 'de' }),
    claimOf('C2', 'P1', WEIGHT[1])];
  assert.deepEqual(exchangedIn('The Tern 4 weighs 13 kg and the Skua 2 weighs 11 kg.', claims), []);
});
