// @ts-check
/**
 * The project on a site that is in use: before the migrations of each feature run, every table that the earlier features
 * made has rows. They must succeed, and afterwards no row and no column may be gone. The same holds for a start.
 * What could not be tried is a line `NOTE: …` in the report, for whoever reads the result of the step.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadFeatures } from '../../lib/features.js';
import { createApp } from '../../src/app.js';
import { startOnStoredData, tryOnStoredData } from './stored-data.js';

test('every feature can be added to a site that is in use, and nothing stored is lost', async (t) => {
  const features = await loadFeatures();
  const { problems, notes } = tryOnStoredData(features);
  if (problems.length === 0) {
    const started = await startOnStoredData(features, createApp);
    problems.push(...started.problems);
    notes.push(...started.notes);
  }
  for (const note of notes) t.diagnostic(`NOTE: ${note.replace(/\s+/g, ' ')}`);
  assert.ok(problems.length === 0, `${problems.length} thing(s) would damage a site in use:\n${problems.join('\n')}`);
});
