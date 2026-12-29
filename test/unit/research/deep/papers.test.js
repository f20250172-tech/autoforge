/** Withdrawn papers: which DOI is looked up, and what an answer changes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ForgeError } from '../../../../src/core/errors.js';
import { checkPapers, doiOf } from '../../../../src/research/deep/papers.js';
import { claimOf, createDesk, documentOf } from './desk.js';

test('a DOI comes from a doi.org address or stands alone', () => {
  for (const text of ['https://doi.org/10.1234/Moss.1', 'http://dx.doi.org/10.1234/moss.1', '10.1234/moss.1',
    'doi: 10.1234/moss.1', 'https://doi.org/10.1234%2Fmoss.1']) {
    assert.equal(doiOf(text), '10.1234/moss.1', text);
  }
  for (const text of ['', 'https://news.example/about/10.1234/moss.1', 'see 10.1234/moss.1', '10.12/x', '%zz',
    'https://doi.org.evil.example/10.1234/moss.1']) assert.equal(doiOf(text), '', text);
});

/** @param {import('node:test').TestContext} t @param {Function[]} answers one source for each */
function papers(t, answers) {
  const asked = [];
  const sources = answers.map((answer, i) => ({
    id: `cap.c${i}.ask`, role: 'research.check', title: `Register ${i}`, goodFor: ['science'], hosts: [], schema: null,
    limits: { pauseMs: 0, perDay: null }, timeoutMs: 1_000, built: false,
    call: async (input) => { asked.push([i, input.id]); return answer(input); },
  }));
  const { study, steps } = createDesk(t, { sources });
  study.documents = [
    documentOf('P1', 'Moss helps.', { doi: '10.1234/a' }), documentOf('P2', 'Moss harms.', { doi: '10.1234/b' }),
    documentOf('P3', 'Moss grows.'), documentOf('P4', 'Moss helps still.', { doi: '10.1234/a' }),
  ];
  study.claims = [claimOf('C1', 'P1', 'Moss helps.'), claimOf('C2', 'P2', 'Moss harms.', { support: 'no' }),
    claimOf('C3', 'P3', 'Moss grows.')];
  return { study, asked, steps };
}
const marks = ({ documents }) => documents.map(({ page }) => page.warning);

test('only papers that carry a claim are looked up, each of them once', async (t) => {
  const { study, asked, steps } = papers(t, [() => ({ state: 'withdrawn', date: '2024-03' })]);
  await checkPapers(study, 80);
  await checkPapers(study, 85);
  assert.deepEqual([asked, steps.length], [[[0, '10.1234/a']], 1]);
  assert.deepEqual(marks(study), ['withdrawn', '', '', '']);
  assert.deepEqual([study.documents[0].page.date, study.documents[0].page.dateFrom], ['2024-03', 'Register 0']);
});

test('"missing" and a failure mean that this source does not know it: the next one is asked', async (t) => {
  const { study, asked } = papers(t, [() => ({ state: 'missing' }), () => { throw new ForgeError('down'); },
    () => ({ state: 'found' }), () => ({ state: 'withdrawn' })]);
  await checkPapers(study, 80);
  assert.deepEqual(asked.map(([i]) => i), [0, 1, 2]);
  assert.deepEqual(marks(study), ['', '', '', '']);
});

test('an archive of web pages has the same role and is not asked about a paper', async (t) => {
  const { study, asked } = papers(t, [() => { throw new Error('knows only addresses'); }, () => ({ state: 'found' })]);
  study.sources[0].schema = { type: 'object', properties: { url: { type: 'string' } } };
  study.sources[1].schema = { type: 'object', properties: { id: { type: 'string' }, url: { type: 'string' } } };
  await checkPapers(study, 80);
  assert.deepEqual(asked, [[1, '10.1234/a']]);
  assert.equal(study.uses.size, 1);
});
