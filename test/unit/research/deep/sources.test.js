/** Sources of the deep research bot: what counts as one, and how a broken, slow or limited one is treated. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeClock } from '../../../../src/core/clock.js';
import {
  CancelledError, ForgeError, SuspendSignal, TimeoutError, ValidationError,
} from '../../../../src/core/errors.js';
import {
  BASE, READER, WEB, askSource, countClaims, listSources, restoreSources, takes,
} from '../../../../src/research/deep/sources.js';
import { createTestDb } from '../../../helpers/db.js';
import { fakeCapabilities } from './world.js';

const NOON = Date.UTC(2026, 10, 3, 12);
const entry = (n) => ({ title: `Page ${n}`, url: `https://a.example/${n}`, snippet: 'words' });

/** @param {import('node:test').TestContext} t */
function setup(t, { tools = [], webEnabled = true, web = {}, research = {} } = {}) {
  const clock = createFakeClock(NOON);
  const db = createTestDb(clock);
  t.after(() => db.close());
  const services = /** @type {any} */ ({
    db, clock, web, research, capabilities: fakeCapabilities(tools),
    settings: { get: (key) => (key === 'research' ? { webEnabled } : undefined) },
  });
  /** @type {number[]} */
  const slept = [];
  const sleep = async (ms) => { slept.push(ms); clock.advance(ms); };
  return { clock, db, services, slept, deps: { db, clock, sleep } };
}

/** @param {object} [more] */
const source = (call, more = {}) => /** @type {any} */ ({
  id: 'cap.x.ask', role: 'research.search', title: 'X search', goodFor: ['general'], hosts: [], schema: null,
  limits: { pauseMs: 0, perDay: null }, timeoutMs: 1_000, built: false, call, ...more,
});
const works = async () => ({ results: [entry(1)] });
const breaks = async () => { throw new ForgeError('It fell over.'); };
const ASK = { query: 'moss', limit: 5 };

test('sources: what AutoForge has, then tools with a role, the most useful first', (t) => {
  const { services, db } = setup(t, { tools: [
    { name: 'papers', offers: { role: 'research.search', goodFor: ['science'], limits: { pauseMs: 9, perDay: 4 } } },
    { name: 'pages', offers: { role: 'research.read', hosts: ['b.example'] }, projectId: 'p1' },
    { name: 'dice', offers: undefined },
  ] });
  // A tool without a role is no source.
  const { list } = services.capabilities;
  services.capabilities.list = () => list().map((record) => (record.name === 'dice'
    ? { ...record, manifest: { ...record.manifest, tools: [{ name: 'roll' }] } } : record));
  const ids = () => listSources(services).map(({ id }) => id);
  assert.deepEqual(ids(), [WEB, READER, BASE, 'cap.pages.ask', 'cap.papers.ask']);
  const papers = listSources(services).find(({ id }) => id === 'cap.papers.ask');
  assert.deepEqual([papers.limits, papers.built], [{ pauseMs: 9, perDay: 4 }, false]);
  assert.equal(listSources(services)[3].built, true);
  assert.deepEqual([papers.asks, listSources(services)[0].asks], ['words', 'words'], 'without a word about it');

  db.run("INSERT INTO research_sources (tool, calls) VALUES ('cap.papers.ask', 2)");
  countClaims(db, ['cap.papers.ask', 'cap.papers.ask']);
  assert.equal(ids()[3], 'cap.papers.ask');
});

test('sources: how a tool wants to be asked is kept with it', (t) => {
  const { services } = setup(t, { tools: [
    { name: 'register', offers: { role: 'research.search', asks: 'name' } },
    { name: 'strict', offers: { role: 'research.search', asks: 'few words' } },
  ] });
  assert.deepEqual(listSources(services).slice(3).map(({ asks }) => asks), ['name', 'few words']);
});

test('sources: with the web turned off only the own texts are asked', (t) => {
  const { services } = setup(t, {
    webEnabled: false, tools: [{ name: 'papers', offers: { role: 'research.search' } }],
  });
  assert.deepEqual(listSources(services).map(({ id }) => id), [BASE]);
});

test('sources: a tool that is gone when a run goes on answers why', async (t) => {
  const { services, deps } = setup(t);
  const [, , , gone] = restoreSources(services, [...listSources(services), source(works)]);
  const answer = await askSource(gone, ASK, deps);
  assert.equal(answer.ok, false);
  assert.match(answer.message, /^X search could not be used: It is not installed or not turned on any more/);
});

const sumOf = (list) => list.reduce((sum, ms) => sum + ms, 0);

test('asking: the pauses of real sources are waited for, a longer one is not', async (t) => {
  const { deps, slept } = setup(t);
  // Wikipedia wants 6 seconds between two requests, GitHub 7, Stack Exchange 10.
  for (const pauseMs of [6_000, 7_000, 10_000]) {
    slept.length = 0;
    const waited = [];
    const slow = source(works, { id: `cap.${pauseMs}.ask`, limits: { pauseMs, perDay: null } });
    assert.equal((await askSource(slow, ASK, { ...deps, onWait: (ms) => waited.push(ms) })).ok, true);
    assert.deepEqual(waited, [], 'nothing to wait for the first time');
    assert.equal((await askSource(slow, ASK, { ...deps, onWait: (ms) => waited.push(ms) })).ok, true);
    assert.deepEqual([sumOf(slept), waited], [pauseMs, [pauseMs]]);
  }
  slept.length = 0;
  const long = source(works, { id: 'cap.y.ask', limits: { pauseMs: 60_000, perDay: null } });
  await askSource(long, ASK, deps);
  const answer = await askSource(long, ASK, deps);
  // It does not rest: the next query may ask it again.
  assert.deepEqual([answer.ok, answer.why, answer.until, slept.length], [false, 'busy', NOON + 23_000 + 60_000, 0]);
});

test('asking: two runs that ask at the same time keep the pause between them', async (t) => {
  const { deps } = setup(t);
  const polite = source(works, { limits: { pauseMs: 1_000, perDay: null } });
  const waited = [];
  const own = { ...deps, sleep: async () => {}, onWait: (ms) => waited.push(ms) };
  await Promise.all([1, 2, 3].map(() => askSource(polite, ASK, own)));
  assert.deepEqual(waited, [1_000, 2_000]);
});

test('asking: two tools that ask the same host keep the pause of the one that asked last', async (t) => {
  const { deps } = setup(t);
  const hosts = ['api.example.org'];
  const programs = source(works, { id: 'cap.programs.ask', hosts, limits: { pauseMs: 7_000, perDay: null } });
  const reports = source(works, { id: 'cap.reports.ask', hosts, limits: { pauseMs: 13_000, perDay: null } });
  const other = source(works, { id: 'cap.other.ask', hosts: ['b.example.org'], limits: { pauseMs: 9_000, perDay: null } });
  const waited = [];
  for (const tool of [programs, reports, other, programs]) {
    await askSource(tool, ASK, { ...deps, onWait: (ms) => waited.push([tool.id, ms]) });
  }
  assert.deepEqual(waited, [['cap.reports.ask', 7_000], ['cap.programs.ask', 13_000]]);
});

test('asking: whoever waits stops at once when the run is cancelled or paused, and has used up nothing', async (t) => {
  const { deps, db, clock } = setup(t);
  let calls = 0;
  const slow = source(async () => { calls++; return works(); }, { limits: { pauseMs: 10_000, perDay: 5 } });
  await askSource(slow, ASK, deps);
  const countOf = () => db.get('SELECT calls, calls_today FROM research_sources');
  assert.deepEqual({ ...countOf() }, { calls: 1, calls_today: 1 });

  // Cancelled: the signal ends the wait. This is the real sleep.
  const stop = new AbortController();
  const start = performance.now();
  const onWait = () => { setImmediate(() => stop.abort()); };
  await assert.rejects(askSource(slow, ASK, { db, clock, signal: stop.signal, onWait }), CancelledError);
  assert.ok(performance.now() - start < 2_000, 'it did not wait for the 10 seconds');

  // Paused: the signal says nothing, so the run is asked again and again.
  clock.advance(60_000);
  await askSource(slow, ASK, deps);
  let looks = 0;
  const checkpoint = () => { if (++looks === 3) throw new SuspendSignal('paused', { reason: 'paused by request' }); };
  const before = clock.now();
  await assert.rejects(askSource(slow, ASK, { ...deps, checkpoint }), SuspendSignal);
  assert.ok(clock.now() - before < 2_000, `it went on for ${clock.now() - before} ms`);
  assert.equal(calls, 2);
  assert.deepEqual({ ...countOf() }, { calls: 2, calls_today: 2 }, 'a request that was never sent does not count');
});

test('asking: a question in the wrong form is our fault, and the source does not rest for it', async (t) => {
  const { deps, db } = setup(t);
  const strict = source(async () => {
    throw new ValidationError('Invalid input for cap.x.ask: id is not allowed');
  }, { limits: { pauseMs: 0, perDay: 10 } });
  await askSource(source(breaks), ASK, deps);
  for (let n = 0; n < 5; n++) {
    const answer = await askSource(strict, ASK, deps);
    assert.deepEqual([answer.ok, answer.why, answer.until], [false, 'our fault', null]);
    assert.equal(answer.message,
      'X search could not be asked, because our question did not have the form that it needs.');
    assert.match(answer.detail, /id is not allowed/, 'for the log');
  }
  const { failures, rest_until: rest, calls } = db.get('SELECT * FROM research_sources');
  // The failure before was one of the source and still counts.
  assert.deepEqual([failures, rest, calls], [1, null, 1]);
});

test('asking: the number for one day is kept, and the next day begins anew', async (t) => {
  const { deps, clock } = setup(t);
  const rare = source(works, { limits: { pauseMs: 0, perDay: 2 } });
  assert.equal((await askSource(rare, ASK, deps)).ok, true);
  assert.equal((await askSource(rare, ASK, deps)).ok, true);
  const answer = await askSource(rare, ASK, deps);
  assert.deepEqual([answer.why, answer.until], ['resting', Date.UTC(2026, 10, 4)]);
  assert.match(answer.message, /rests until 2026-11-04 00:00 UTC, because it may be asked only 2 times a day/);
  clock.advance(12 * 3_600_000);
  assert.equal((await askSource(rare, ASK, deps)).ok, true);
});

test('asking: after "too many requests" the source rests as long as it says', async (t) => {
  const { deps, clock, db } = setup(t);
  let calls = 0;
  const limited = source(async () => {
    calls++;
    if (calls === 1) {
      throw new ForgeError('Too many.', { details: { errorName: 'RateLimited', retryAfterMs: 120_000 } });
    }
    return works();
  });
  const first = await askSource(limited, ASK, deps);
  assert.deepEqual([first.why, first.until], ['limited', NOON + 120_000]);
  assert.equal((await askSource(limited, ASK, deps)).why, 'resting');
  assert.equal(calls, 1);
  // It is no fault of the source.
  assert.equal(db.get('SELECT failures FROM research_sources').failures, 0);
  clock.advance(120_001);
  assert.equal((await askSource(limited, ASK, deps)).ok, true);
});

test('asking: three failures in a row bring a rest, one more a longer one, a success ends it', async (t) => {
  const { deps, clock } = setup(t);
  const broken = source(breaks);
  const minutes = [];
  for (let n = 0; n < 5; n++) {
    const { why, until } = await askSource(broken, ASK, deps);
    assert.equal(why, 'broken');
    minutes.push(until && (until - clock.now()) / 60_000);
    if (until) clock.advance(until - clock.now());
  }
  assert.deepEqual(minutes, [null, null, 10, 20, 40]);
  assert.equal((await askSource(source(works), ASK, deps)).ok, true);
  assert.equal((await askSource(broken, ASK, deps)).until, null);
});

test('asking: one page that cannot be opened says nothing about the page reader', async (t) => {
  const { deps } = setup(t);
  const page = { url: 'https://a.example' };
  const reader = source(breaks, { id: READER, role: 'research.read', everySite: true });
  for (let n = 0; n < 5; n++) assert.equal((await askSource(reader, page, deps)).until, null);
  // What is not there any more may be in an archive. What is only not shown to us is not looked for there.
  const status = (number) => new ForgeError('x', { code: 'E_FETCH_STATUS', details: { status: number } });
  const failures = [
    status(404), status(410), status(503), new TimeoutError('x'), new ForgeError('x', { code: 'E_FETCH' }),
    status(401), status(403), status(429), new ForgeError('x', { code: 'E_FETCH_TYPE' }),
  ];
  const gone = [];
  for (const failure of failures) {
    gone.push((await askSource({ ...reader, call: async () => { throw failure; } }, page, deps)).gone);
  }
  assert.deepEqual(gone, [true, true, true, true, true, false, false, false, false]);
});

test('asking: a slow source is named so; only a stopped run throws', async (t) => {
  const { deps } = setup(t);
  const slow = source(async () => { throw new TimeoutError('30 s are over'); });
  assert.deepEqual((await askSource(slow, ASK, deps)).why, 'slow');
  const stop = new AbortController();
  const hangs = source((_input, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('socket closed')));
  }));
  const asking = askSource(hangs, ASK, { ...deps, signal: stop.signal });
  stop.abort();
  await assert.rejects(asking, CancelledError);
});

test('what goes in: only what the tool takes, within its limits', async (t) => {
  const { deps } = setup(t);
  const seen = [];
  const schema = { type: 'object', properties: { query: { type: 'string', maxLength: 4 }, limit: { maximum: 3 } } };
  await askSource(source(async (input) => { seen.push(input); return works(); }, { schema }),
    { query: 'moss tea', limit: 8, since: '2025' }, deps);
  assert.deepEqual(seen, [{ query: 'moss', limit: 3 }]);
});

test('what goes in: a choice that the tool does not know is left to the tool', async (t) => {
  const { deps } = setup(t);
  const seen = [];
  const schema = { type: 'object', properties: { query: { type: 'string' }, language: { enum: ['en', 'de'] } } };
  const books = source(async (input) => { seen.push(input.language); return works(); }, { schema });
  await askSource(books, { query: 'moss', language: 'de' }, deps);
  await askSource(books, { query: 'moss', language: 'it' }, deps);
  assert.deepEqual(seen, ['de', undefined]);
});

test('a tool takes what its input names, and one without a form takes everything', () => {
  const takesId = (properties) => takes(source(works, { schema: properties && { type: 'object', properties } }), 'id');
  assert.deepEqual([takesId({ url: {} }), takesId({ id: {}, url: {} }), takesId(null)], [false, true, true]);
});

test('what comes out: single bad entries are left out, an answer in another form is a failure', async (t) => {
  const { deps } = setup(t);
  const bad = { title: '', url: 'javascript:alert(1)', snippet: '' };
  const mixed = await askSource(source(async () => ({ results: [bad, entry(1), 'x', entry(2)] })), ASK, deps);
  assert.deepEqual(mixed.value.results.map(({ title }) => title), ['Page 1', 'Page 2']);
  for (const answer of [{ results: [bad] }, { results: 'none' }, null, 'text', []]) {
    const { ok, why, message } = await askSource(source(async () => answer, { id: JSON.stringify(answer) }), ASK, deps);
    assert.deepEqual([ok, why], [false, 'broken'], JSON.stringify(answer));
    assert.match(message, /has not the form that was agreed/);
  }
  assert.deepEqual((await askSource(source(async () => ({ results: [] })), ASK, deps)).value, { results: [] });
});
