/** What a person sees of the sources of the research bot, and how a rest is ended. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeClock } from '../../../../src/core/clock.js';
import { ForgeError } from '../../../../src/core/errors.js';
import { sourceStates, wakeSource } from '../../../../src/research/deep/source-states.js';
import { BASE, READER, WEB, askSource, listSources } from '../../../../src/research/deep/sources.js';
import { createTestDb } from '../../../helpers/db.js';
import { fakeCapabilities } from './world.js';

const NOON = Date.UTC(2026, 10, 3, 12);
const MIDNIGHT = Date.UTC(2026, 10, 4);
const MINUTE = 60_000;

/** @param {import('node:test').TestContext} t @param {{ webEnabled?: boolean, run?: Function }} [options] */
function setup(t, { webEnabled = true, run = async () => ({ results: [] }) } = {}) {
  const clock = createFakeClock(NOON);
  const db = createTestDb(clock);
  t.after(() => db.close());
  const offers = { role: 'research.search', hosts: ['moss.example'], limits: { pauseMs: 0, perDay: 4 } };
  const services = /** @type {any} */ ({
    db, clock, web: {}, research: {}, settings: { get: (key) => (key === 'research' ? { webEnabled } : undefined) },
    capabilities: fakeCapabilities([{ name: 'moss', offers, projectId: 'p1', run }, { name: 'fern', offers, run }]),
  });
  const state = (id) => sourceStates(services).sources.find((source) => source.id === id);
  /** Asks it as a run does. */
  const ask = (id) => askSource(listSources(services).find((source) => source.id === id), { query: 'moss' }, { db, clock });
  return { clock, db, services, state, ask };
}

test('source states: what each one does, who made it, and nothing yet', (t) => {
  const { services } = setup(t);
  const { webEnabled, sources } = sourceStates(services);
  assert.equal(webEnabled, true);
  assert.deepEqual(sources.map(({ id, from, does }) => [id, from, does]), [
    [WEB, 'own', 'searches for pages'], [READER, 'own', 'reads pages'], [BASE, 'own', 'searches for pages'],
    ['cap.fern.ask', 'added', 'searches for pages'], ['cap.moss.ask', 'built', 'searches for pages'],
  ]);
  assert.deepEqual(sources[4], {
    id: 'cap.moss.ask', title: 'moss', role: 'research.search', does: 'searches for pages', hosts: ['moss.example'],
    from: 'built', state: 'ready', restUntil: null, why: '', canWake: false, callsToday: 0, perDay: 4, calls: 0,
    results: 0, claims: 0, lastOkAt: null, lastError: '',
  });
  assert.deepEqual(sourceStates(setup(t, { webEnabled: false }).services).sources.map(({ id }) => id), [BASE]);
});

test('source states: three failures give a rest, and a person can end it', async (t) => {
  const { state, ask, services, clock } = setup(t, { run: async () => { throw new ForgeError('It fell over.'); } });
  for (let i = 0; i < 3; i++) await ask('cap.moss.ask');
  const resting = state('cap.moss.ask');
  assert.deepEqual(
    [resting.state, resting.restUntil, resting.why, resting.lastError, resting.canWake, resting.callsToday],
    ['resting', NOON + 10 * MINUTE, 'It failed 3 times in a row.', 'It fell over.', true, 3],
  );
  const awake = wakeSource(services, 'cap.moss.ask');
  assert.deepEqual([awake.state, awake.restUntil, awake.callsToday], ['ready', null, 3]);
  // It is asked again, and one more failure is not yet a rest.
  assert.equal((await ask('cap.moss.ask')).why, 'broken');
  clock.advance(1);
  assert.equal(state('cap.fern.ask').state, 'ready', 'the others are not touched');
});

test('source states: a rest after too many requests ends by itself or by a person', async (t) => {
  const { state, ask, services, clock } = setup(t, {
    run: async () => { throw new ForgeError('Too many.', { details: { errorName: 'RateLimited', retryAfterMs: 30 * MINUTE } }); },
  });
  await ask('cap.moss.ask');
  assert.deepEqual([state('cap.moss.ask').why, state('cap.moss.ask').restUntil], ['It got too many requests.', NOON + 30 * MINUTE]);
  clock.advance(30 * MINUTE);
  assert.equal(state('cap.moss.ask').state, 'ready');
  assert.equal(wakeSource(services, 'cap.moss.ask').state, 'ready', 'waking what is awake is no fault');
});

test('source states: a limit per day stays a limit, until the next day', async (t) => {
  const { state, ask, services, clock } = setup(t);
  for (let i = 0; i < 4; i++) await ask('cap.moss.ask');
  const used = state('cap.moss.ask');
  assert.deepEqual([used.state, used.restUntil, used.why, used.canWake],
    ['resting', MIDNIGHT, 'It may be asked only 4 times a day.', false]);
  assert.throws(() => wakeSource(services, 'cap.moss.ask'), { code: 'E_CONFLICT', message: /only 4 times a day.*next day/ });
  assert.equal(state('cap.moss.ask').state, 'resting');
  clock.set(MIDNIGHT);
  assert.deepEqual([state('cap.moss.ask').state, state('cap.moss.ask').callsToday, state('cap.moss.ask').calls], ['ready', 0, 4]);
});

test('source states: an unknown source is named', (t) => {
  assert.throws(() => wakeSource(setup(t).services, 'cap.gone.ask'), { code: 'E_NOT_FOUND', message: /cap\.gone\.ask/ });
});
