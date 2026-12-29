/** Whole runs of the deep research bot in which the sources do something wrong, or have nothing. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ForgeError, TimeoutError } from '../../src/core/errors.js';
import { VIADUCT, WITHDRAWN } from '../unit/research/deep/stories.js';
import { createWorld } from '../unit/research/deep/world.js';

/** @param {string} answerMd @param {string} title */
const section = (answerMd, title) => answerMd.split(/^## /m).find((part) => part.startsWith(title)) ?? '';

const search = (name, run, offers = {}) => ({ name, offers: { role: 'research.search', ...offers }, run });
const result = (url, title, text, more = {}) => ({ title, url, snippet: '', text, ...more });

test('tools: broken, slow, limited and good ones; the text a tool delivers is not fetched', async (t) => {
  const tools = [
    search('broken', async () => { throw new ForgeError('Unexpected token < in JSON'); }),
    search('slow', async () => { throw new TimeoutError('no answer'); }),
    search('limited', async () => {
      throw new ForgeError('429', { code: 'E_CAPABILITY_TOOL', details: { errorName: 'RateLimited', retryAfterMs: 120_000 } });
    }),
    search('confused', async () => ({ results: [{ title: 'no address' }] })),
    search('good', async () => ({ results: [
      { title: 5, url: 'x' },
      result('https://register.example/viaduct', 'Register of bridges', 'Marbeck Viaduct: length 2,310 metres, opened 14 June 1987. Owner: the region of Osterhavn.', { kind: 'data', date: '2026-10-01' }),
    ] })),
  ];
  const story = {
    ...VIADUCT, pages: {},
    facts: [{ says: 'length 2,310 metres', asked: /length/, claim: 'The Marbeck Viaduct has a length of 2,310 metres.', value: '2,310', unit: 'metres' }],
  };
  const world = createWorld(t, story, { tools });
  const { answerMd, citations } = await world.run();
  assert.match(section(answerMd, 'Answer'), /length of 2,310 metres \[1\]/);
  assert.deepEqual([citations[0].tool, citations[0].date, citations[0].kind], ['cap.good.ask', '2026-10-01', 'data']);
  assert.deepEqual(world.web.fetches, []);
  const calls = (name) => world.capabilities.calls.filter((call) => call.name === name).length;
  assert.equal(calls('limited'), 1, 'it rests after "too many requests"');
  assert.equal(calls('broken'), 3, 'and after three failures');
  assert.equal(calls('slow'), 3);
  for (const text of ['limited: not asked any more, because it had got too many requests', 'slow: did not answer in time', 'Unexpected token', 'confused: could not be used']) assert.ok(answerMd.includes(text), text);
});

test('a withdrawn paper has a warning and fills nothing alone', async (t) => {
  const papers = search('papers', async () => ({ results: [
    result('https://doi.org/10.1234/moss.1', 'Moss tea at sea', 'Moss tea reduced sea sickness in 40 sailors who took part in the trial.', { kind: 'paper', date: '2021', id: '10.1234/moss.1' }),
  ] }), { goodFor: ['science'] });
  const check = {
    name: 'notices', offers: { role: 'research.check', goodFor: ['science'] },
    run: async ({ id }) => ({ state: id === '10.1234/moss.1' ? 'withdrawn' : 'missing' }),
  };
  const alone = await createWorld(t, WITHDRAWN, { tools: [papers, check] }).run();
  assert.equal(alone.report.points[0].state, 'thin');
  assert.match(alone.answerMd, /withdrawn/i);
  assert.match(section(alone.answerMd, 'Answer'), /withdrawn/i, 'the answer itself says so');

  const better = search('trials', async () => ({ results: [
    result('https://doi.org/10.1234/moss.2', 'Moss tea, a large trial', 'Moss tea had no effect on sea sickness in 300 passengers of the ferry.', { kind: 'paper', date: '2024' }),
  ] }), { goodFor: ['science'] });
  const both = await createWorld(t, WITHDRAWN, { tools: [papers, better, check] }).run();
  assert.equal(both.report.points[0].state, 'filled');
  assert.match(section(both.answerMd, 'Answer'), /had no effect/);
});

test('nothing found, and nothing that answers: the report says which, and gives no answer', async (t) => {
  const empty = await createWorld(t, { ...VIADUCT, finds: () => [] }).run();
  assert.match(section(empty.answerMd, 'Answer'), /We did not find an answer/);
  assert.doesNotMatch(empty.answerMd, /could not search/);
  assert.deepEqual([empty.citations, empty.sourcesAdded, empty.usedWeb], [[], 0, false]);

  const offline = { ...VIADUCT, finds: () => { throw new ForgeError('No connection.'); } };
  const silent = await createWorld(t, offline).run();
  assert.match(section(silent.answerMd, 'Answer'),
    /We could not search: there was no answer from .+\. So this does not mean that there is no answer/);
  assert.match(section(silent.answerMd, 'What we did not find'),
    /We could not search for it, because no source answered/);
  assert.doesNotMatch(silent.answerMd, /We did not find an answer|Nothing was found/);
  assert.deepEqual(silent.citations, []);

  const off = await createWorld(t, VIADUCT, { research: { webEnabled: false } }).run();
  assert.match(section(off.answerMd, 'Answer'), /Web access is turned off in the settings/);
});
