// @ts-check
/**
 * The migrations of the project on a site that is in use: before those of each feature run, every table that the earlier
 * features made has a row. They must succeed, and afterwards no row and no column may be gone.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadFeatures } from '../../lib/features.js';
import { tryOnStoredData } from './stored-data.js';

test('every feature can be added to a site that is in use, and nothing stored is lost', async (t) => {
  const { problems, notes } = tryOnStoredData(await loadFeatures());
  for (const note of notes) t.diagnostic(note);
  assert.ok(problems.length === 0, `${problems.length} feature(s) would damage a site in use:\n${problems.join('\n')}`);
});
