/** Searching and opening pages: which sources get a query, which pages are read, and what counts as a copy. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ForgeError, ValidationError } from '../../../../src/core/errors.js';
import { gatherPages } from '../../../../src/research/deep/pages.js';
import { firstQueries, nextQueries, searchAll, searchWaiting } from '../../../../src/research/deep/search.js';
import { READER, WEB } from '../../../../src/research/deep/sources.js';
import { briefFor, claimOf, createDesk, slot } from './desk.js';

const QUERY = { query: 'moss tea sickness', slots: ['S1.1'] };
const hit = (url, more = {}) => ({ url, title: `Moss tea at ${url}`, snippet: 'moss tea', ...more });
const WHO = ['Sailors', 'Nurses', 'Farmers', 'Bakers', 'Miners', 'Divers'];
const textOf = (url) => `Moss tea is described at ${url}. ${WHO
  .map((who, i) => `${who} near ${url} drank ${i + 2} cups of ${url.length + i} kinds.`).join(' ')}`;

/** @param {string} id @param {Function} call @param {object} [more] */
const source = (id, call, more = {}) => ({
  id, role: 'research.search', title: id, goodFor: ['general'], hosts: [], schema: null,
  limits: { pauseMs: 0, perDay: null }, timeoutMs: 1_000, built: false, call: async (input) => call(input), ...more,
});
/** @returns {any} */
function softwareBrief() {
  const brief = briefFor('What does Mossy need to run?', [slot('S1.1', 'version'), slot('S1.2', 'memory')]);
  for (const part of brief.parts) part.fields = ['software', 'general'];
  return brief;
}
const results = (...list) => () => ({ results: list });
const reader = (open) => source(READER, ({ url }) => open(url), { role: 'research.read', everySite: true });
const asPage = (url) => ({ url, title: `Page of ${url}`, text: textOf(url), contentType: 'text/plain' });

const urlsOf = (documents) => documents.map(({ page }) => page.url.replace('https://', ''));

test('a query goes to the web and to the tools for its field, and one that must rest is not asked again', async (t) => {
  const asked = [];
  const tool = (id, goodFor, call = results()) =>
    source(id, (input) => { asked.push(`${id} ${input.query}`); return call(input); }, { goodFor });
  const limited = () => { throw new ForgeError('429', { details: { errorName: 'RateLimited' } }); };
  const brief = briefFor('Does moss tea help?', [slot('S1.1', 'effect of moss tea')]);
  brief.parts[1].fields = ['health', 'general'];
  const { study, steps } = createDesk(t, { brief, sources: [
    tool(WEB, ['general']), tool('health', ['health']), tool('code', ['software']), tool('all', ['general'], limited),
  ] });
  const second = { query: 'moss tea trial', slots: ['S1.1'] };
  assert.equal(await searchAll(study, [QUERY, second], 1), true);
  assert.deepEqual(asked, [`${WEB} ${QUERY.query}`, `health ${QUERY.query}`, `all ${QUERY.query}`,
    `${WEB} ${second.query}`, `health ${second.query}`]);
  assert.equal(new Set(steps).size, steps.length);
});

/** Sources that write down what they are asked. */
function noted() {
  const asked = [];
  const tool = (id, more = {}, call = () => ({ results: [] })) => source(id, (input) => {
    asked.push(`${id}: ${input.query}`);
    return call(input);
  }, { goodFor: ['software'], ...more });
  return { asked, tool };
}

test('a source that finds only what has every word gets few, and fewer when it finds nothing', async (t) => {
  const { asked, tool } = noted();
  const { study, steps } = createDesk(t, { brief: softwareBrief(), sources: [
    tool('strict', { asks: 'few words' }), tool('words'),
    tool('lucky', { asks: 'few words' }, () => ({ results: [hit('https://a.example/')] })),
  ] });
  await searchAll(study, [{ query: 'lightweight job queue Redis alternative Python', slots: ['S1.1'] }], 1);
  assert.deepEqual(asked.sort(), ['lucky: job Redis Python', 'strict: Redis Python', 'strict: job Redis Python',
    'words: lightweight job queue Redis alternative Python']);
  assert.deepEqual(steps.filter((key) => key.includes('strict')),
    ['deep:r1:search:1:strict', 'deep:r1:search:1:strict:fewer']);
});

test('few words: the name of a package that the plan names is always one of them', async (t) => {
  const { asked, tool } = noted();
  const { study } = createDesk(t, { brief: softwareBrief(), sources: [tool('strict', { asks: 'few words' })] });
  study.packages = [{ name: 'mossy', version: '5', place: 'npm' }];
  await searchAll(study, [{ query: 'Node.js Python minimum memory mossy', slots: ['S1.1'] }], 1);
  assert.deepEqual(asked, ['strict: Node.js mossy', 'strict: mossy']);
});

test('nobody is asked the same thing twice in a run, and what it said counts for the second query too', async (t) => {
  const { asked, tool } = noted();
  const { study } = createDesk(t, { brief: softwareBrief(), sources: [
    tool('strict', { asks: 'few words' }, () => ({ results: [hit('https://a.example/')] })),
  ] });
  await searchAll(study, [{ query: 'Mossy Node.js version', slots: ['S1.1'] }], 1);
  const { score } = study.candidates.get('https://a.example/');
  await searchAll(study, [{ query: 'Mossy Node.js requirements', slots: ['S1.2'] }], 2);
  assert.deepEqual(asked, ['strict: Mossy Node.js']);
  const { slots, queries, score: after } = study.candidates.get('https://a.example/');
  assert.deepEqual([slots, queries, after], [['S1.1', 'S1.2'], ['Mossy Node.js version', 'Mossy Node.js requirements'],
    score]);
});

test('the few words come from the planned queries, and from the question when there are none', async (t) => {
  const { asked, tool } = noted();
  const whole = { query: 'What does Mossy need to run', slots: [] };
  const { study } = createDesk(t, { brief: softwareBrief(), sources: [tool('strict', { asks: 'few words' })] });
  await searchAll(study, [whole, { query: 'Mossy Deno', slots: ['S1.1'] }], 1);
  assert.deepEqual(asked, ['strict: Mossy Deno']);
  await searchAll(study, [whole], 2);
  assert.deepEqual(asked.slice(1), ['strict: Mossy']);
});

test('a source with a version for each language is asked for the one of the question', async (t) => {
  const seen = [];
  const schema = { type: 'object', properties: { query: {}, language: { enum: ['en', 'de'] } } };
  const books = source('books', (input) => { seen.push(input.language); return { results: [] }; }, { schema });
  const { study } = createDesk(t, { brief: briefFor('Wie hoch ist der Turm von Tolm?', [slot('S1.1', 'Höhe')]),
    sources: [books] });
  const queries = ['Wie hoch ist der Turm von Tolm', 'height of the tower of Tolm', 'Turm Tolm'];
  await searchAll(study, queries.map((query, i) => ({ query, slots: i === 0 ? [] : ['S1.1'] })), 1);
  assert.deepEqual(seen, ['de', 'en', undefined], 'when nobody can tell, the tool decides');
});

test('a question that a source refuses is not put to it again in this round, and stands in the log', async (t) => {
  let calls = 0;
  const picky = source('picky', () => {
    calls++;
    throw new ValidationError('Invalid input: query is too long');
  });
  const { study, said } = createDesk(t, { sources: [picky] });
  await searchAll(study, [QUERY, { query: 'moss tea trial', slots: ['S1.1'] }], 1);
  assert.equal(calls, 1);
  assert.ok(said.some((line) => line.startsWith('picky could not be asked, because our question')));
  assert.deepEqual([study.uses.get('picky').calls, study.uses.get('picky').problem],
    [0, 'could not be asked, because our question did not have the form that it needs']);
});

test('what a source had no time for is asked later in the round, and what stays undone is counted', async (t) => {
  const asked = [];
  const slow = source('slow', ({ query }) => {
    asked.push(query);
    return { results: [hit(`https://s.example/${asked.length}`)] };
  },    { limits: { pauseMs: 60_000, perDay: null } });
  const { study, steps, clock } = createDesk(t, { sources: [slow] });
  const queries = ['moss tea sickness', 'moss tea trial', 'moss tea price']
    .map((query) => ({ query, slots: ['S1.1'] }));
  await searchAll(study, queries, 1);
  assert.deepEqual([asked, study.waiting.length], [['moss tea sickness'], 2]);
  assert.deepEqual([study.uses.get('slow').skipped, study.uses.get('slow').problem], [2, ''], 'a pause is no problem');
  clock.advance(61_000);
  await searchWaiting(study, 'deep:r1:later', 26);
  assert.deepEqual([asked, study.waiting.length], [['moss tea sickness', 'moss tea trial'], 1]);
  assert.equal(study.uses.get('slow').skipped, 1);
  clock.advance(61_000);
  await searchWaiting(study, 'deep:r1:last', 26);
  assert.deepEqual([asked.length, study.waiting.length, study.uses.get('slow').skipped], [3, 0, 0]);
  assert.equal(new Set(steps).size, steps.length, 'every search has a key of its own');
});

test('a long pause is told to whoever watches, only the longest of one query', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tool = (id, pauseMs) => source(id, results(), { limits: { pauseMs, perDay: null } });
  const { study, shown, said, clock } = createDesk(t, { sources: [
    tool(WEB, 0), tool('short', 1_000), tool('ten', 10_000), tool('seven', 7_000),
  ] });
  let isDone = false;
  const work = searchAll(study, [QUERY, { query: 'moss tea trial', slots: ['S1.1'] }], 1)
    .finally(() => { isDone = true; });
  while (!isDone) {
    await new Promise((resolve) => { setImmediate(resolve); });
    t.mock.timers.tick(500);
    clock.advance(500);
  }
  await work;
  assert.deepEqual(shown, ['Searching 1 of 2: moss tea sickness', 'Searching 2 of 2: moss tea trial',
    'Searching 2 of 2: moss tea trial (waiting 10 seconds, because ten wants a pause between two requests)']);
  assert.equal(said.filter((line) => line.includes('waiting')).length, 0, 'the log needs no line for it');
  assert.deepEqual([...study.uses.values()].map(({ calls, problem }) => [calls, problem]),
    [[2, ''], [2, ''], [2, ''], [2, '']], 'nobody was left out');
});

test('when every source fails, nobody has answered', async (t) => {
  const broken = source(WEB, () => { throw new ForgeError('down'); });
  const { study } = createDesk(t, { sources: [broken] });
  assert.equal(await searchAll(study, [QUERY], 1), false);
  assert.match(study.uses.get(WEB).problem, /could not be used: down/);
});

test('a page that two sources name comes first; a file that no program reads is left out', async (t) => {
  const { study } = createDesk(t, { size: 'small', sources: [
    source(WEB, results(hit('https://a.example/1'), hit('https://b.example/1'), hit('https://c.example/x.pdf'))),
    source('tool', results(hit('https://b.example/1', { date: '2024-05', kind: 'paper' }))), reader(asPage),
  ] });
  await searchAll(study, [QUERY], 1);
  const documents = await gatherPages(study, 1, 9);
  assert.deepEqual(urlsOf(documents), ['b.example/1', 'a.example/1']);
  assert.deepEqual([documents[0].page.date, documents[0].page.dateFrom], ['2024-05', 'the source that found it']);
});

test('at most two pages of one site in a round, and none twice', async (t) => {
  const urls = [1, 2, 3, 4].map((n) => `https://a.example/${n}`);
  const { study } = createDesk(t, { sources: [source(WEB, results(...urls.map((url) => hit(url)))), reader(asPage)] });
  await searchAll(study, [QUERY], 1);
  assert.equal((await gatherPages(study, 1, 9)).length, 2);
  // Found again in the next round, they are still the same pages.
  await searchAll(study, [{ query: 'moss tea sailors', slots: [] }], 2);
  assert.equal((await gatherPages(study, 2, 9)).length, 2);
  assert.equal((await gatherPages(study, 3, 9)).length, 0);
  assert.equal(study.tried.size, 4);
});

test('every part of the question gets a page before one gets a second', async (t) => {
  const brief = briefFor('What about moss and fern?', [slot('S1.1', 'moss')]);
  brief.parts.push({ id: 'S2', question: 'fern', fields: ['general'], slots: [slot('S2.1', 'fern')] });
  const { study } = createDesk(t, { brief, sources: [
    source(WEB, ({ query }) => ({ results: query === 'fern'
      ? [hit('https://z.example/fern', { title: 'x', snippet: '' })]
      : ['a', 'b', 'c'].map((name) => hit(`https://${name}.example/`)) })), reader(asPage),
  ] });
  await searchAll(study, [{ query: 'moss tea', slots: ['S1.1'] }, { query: 'fern', slots: ['S2.1'] }], 1);
  assert.ok(urlsOf(await gatherPages(study, 1, 2)).includes('z.example/fern'));
});

test('the text that a tool delivers is a page of its own, without fetching', async (t) => {
  const url = 'https://doi.org/10.1234/moss';
  const { study, research } = createDesk(t, { sources: [
    source('papers', results(hit(url, { text: textOf(url), kind: 'paper', warning: 'withdrawn' }))),
    reader(() => { throw new ForgeError('must not be asked'); }),
  ] });
  await searchAll(study, [QUERY], 1);
  const [{ page, text }] = await gatherPages(study, 1, 3);
  assert.deepEqual([page.url, page.warning, page.doi, page.class], [url, 'withdrawn', '10.1234/moss', 'study']);
  assert.equal(research.getSource(page.sourceId).text, text);
});

test('copies are read once and named; what cannot be opened is listed, and others take its place', async (t) => {
  const urls = ['https://a.example/', 'https://b.example/', 'https://c.example/', 'https://d.example/'];
  const same = textOf('one text');
  const { study } = createDesk(t, { sources: [source(WEB, results(...urls.map((url) => hit(url)))), reader((url) => {
    if (url.includes('c.example')) throw new ForgeError(`${url} answered HTTP 404 instead of a page.`);
    return { ...asPage(url), ...(url.includes('d.example') ? {} : { text: same }) };
  })] });
  await searchAll(study, [QUERY], 1);
  const documents = await gatherPages(study, 1, 2);
  assert.deepEqual(urlsOf(documents), ['a.example/', 'd.example/']);
  assert.deepEqual(study.copies, { [documents[0].page.id]: ['https://b.example/'] });
  assert.deepEqual(study.failed, [{ url: 'https://c.example/', why: 'answered HTTP 404 instead of a page' }]);
});

test('the question itself is always searched, then each part in turn', (t) => {
  const brief = briefFor('Does moss tea help sailors?', [slot('S1.1', 'effect on sailors')]);
  const { study } = createDesk(t, { brief });
  const planned = [{ query: 'moss tea effect', slots: ['S1.1'] }, { query: 'moss tea sailors trial', slots: ['S1.1'] },
    { query: 'moss side effects', slots: ['S2.1'] }];
  assert.deepEqual(firstQueries(study, planned, 3).map(({ query }) => query),
    ['Does moss tea help sailors', 'moss tea effect', 'moss side effects']);
});

test('later searches: those of the model for open points, or the open points themselves', async (t) => {
  const brief = briefFor('Does moss tea help sailors?',
    [slot('S1.1', 'effect on sailors'), slot('S1.2', 'price of moss tea')]);
  const coverage = [{ slot: 'S1.1', state: 'filled', why: '' }, { slot: 'S1.2', state: 'empty', why: 'nothing found' }];
  const good = createDesk(t, { brief, answers: [{ queries: [
    { slot: 'S1.1', query: 'filled already' }, { slot: 's1.2', query: 'moss tea price shop' },
    { slot: 'S7', query: 'x y' },
  ] }] });
  assert.deepEqual((await nextQueries(good.study, coverage, 2)).map(({ query }) => query), ['moss tea price shop']);
  const poor = createDesk(t, { brief, answers: ['no idea'] });
  assert.deepEqual((await nextQueries(poor.study, coverage, 2)).map(({ query }) => query), ['price moss tea']);

  // The number of a version belongs to one thing of the question, and an open point may be about the other.
  const two = createDesk(t, { answers: ['no idea'], brief: briefFor(
    'When was Mossy 4.2.0 released, and does Kelp run on Node.js 22?',
    [slot('S1.1', 'whether kelp runs on Windows')]) });
  assert.deepEqual((await nextQueries(two.study, [coverage[1]].map((state) => ({ ...state, slot: 'S1.1' })), 2))
    .map(({ query }) => query), ['Mossy Node.js 22 kelp runs Windows']);
  // An open point that names its package needs no other name of the question beside it.
  const known = createDesk(t, { answers: ['no idea'], brief: two.study.brief });
  known.study.packages = [{ name: 'kelp', version: '', place: 'npm' }];
  assert.deepEqual((await nextQueries(known.study, [{ ...coverage[1], slot: 'S1.1' }], 2)).map(({ query }) => query),
    ['kelp runs Windows']);
});

test('a later search for a list asks for what one thing lacks, and not again for what is settled', async (t) => {
  const brief = briefFor('Which programs turn moss notes into a website?', [
    slot('S1.1', 'name of the program', { kind: 'list' }),
    slot('S1.2', 'software licence of the program', { of: 'S1.1', label: 'Licence' }),
    slot('S1.3', 'newest version of the program', { of: 'S1.1', label: 'Version' }),
  ]);
  const state = (id, more = {}) => ({ slot: id, state: 'filled', why: '', origins: 1, settled: true, ...more });
  const { study, asked } = createDesk(t, { brief, answers: ['no idea', 'no idea'] });
  study.claims = [claimOf('C1', 'P1', 'Sedge turns moss notes into a website.')];
  const missing = [state('S1.1', { settled: false }), state('S1.2', { without: ['anna/fernpress', 'Sedge'] }),
    state('S1.3')];
  assert.deepEqual((await nextQueries(study, missing, 2)).map(({ query, slots }) => [query, ...slots]),
    [['fernpress Licence', 'S1.2'], ['Sedge Licence', 'S1.2']]);
  assert.match(asked[0].prompt, /S1\.2 \| .* not found for: anna\/fernpress, Sedge/);
  // With all facts from the registers themselves only more programs are looked for.
  const known = missing.map(({ without, ...rest }) => rest);
  assert.deepEqual((await nextQueries(study, known, 3)).flatMap(({ slots }) => slots), ['S1.1']);
});
