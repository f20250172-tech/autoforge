/** What a run knows: only what it can show. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { keepQuoted } from '../../../../src/research/deep/study.js';
import { briefFor, claimOf, createDesk, documentOf, slot } from './desk.js';

test('a stored statement whose words stand on another page than the one it names is left out', (t) => {
  const { study } = createDesk(t, { brief: briefFor('How old is the pier?', [slot('S1.1', 'age of the pier')]) });
  study.documents.push(documentOf('P1', 'The pier of Kelp is old. It was built in 1874. Boats still land there.'),
    documentOf('P2', 'The lighthouse was built in 1902.'));
  const quoted = (id, page, quote) => claimOf(id, page, quote, { quote });
  study.claims.push(
    quoted('C1', 'P1', 'It was built in 1874.'),
    quoted('C2', 'P1', 'The pier of Kelp is old. [...] Boats still land there.'),
    // The pages of the run had other numbers when the model was asked.
    quoted('C3', 'P2', 'It was built in 1874.'),
    quoted('C4', 'P2', 'The lighthouse was built in 1902. [...] It is old.'),
    quoted('C5', 'P7', 'It was built in 1874.'),
  );
  keepQuoted(study, 5);
  assert.equal(study.claims.length, 5, 'they were looked at before');
  keepQuoted(study);
  assert.deepEqual(study.claims.map(({ id }) => id), ['C1', 'C2']);
  assert.equal(study.dropped.length, 3, 'and the report counts them');
});
