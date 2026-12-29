/** How much a page promises before it is read. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { note } from '../../../../src/research/deep/candidates.js';
import { briefFor } from './desk.js';

test('a site called like a town gets no better place, one called like the program that is asked for does', () => {
  const scoreOf = (/** @type {string} */ question, /** @type {string} */ field, /** @type {string} */ name) => {
    const brief = briefFor(question, []);
    for (const part of brief.parts) part.fields = [field];
    const study = /** @type {any} */ ({ candidates: new Map(), brief });
    const url = `https://${name}.example/`;
    note(study, /** @type {any} */ ({ id: 'web', title: 'Web search' }), { query: 'water', slots: ['S1.1'] },
      [{ title: 'Water', url, snippet: '' }]);
    return study.candidates.get(url).score;
  };
  const town = 'Is the water in Fennwick safe to drink?';
  assert.equal(scoreOf(town, 'general', 'fennwick'), scoreOf(town, 'general', 'tolm'));
  const program = 'Which licence does the program Plume have?';
  assert.ok(scoreOf(program, 'software', 'plume') > scoreOf(program, 'software', 'tolm'));
});
