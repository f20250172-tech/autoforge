import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeClock } from '../../../src/core/clock.js';
import { DEFAULT_SETTINGS, SETTINGS, createSettingsStore, getSetting } from '../../../src/core/settings.js';
import { createTestDb } from '../../helpers/db.js';

function setup(t) {
  const clock = createFakeClock(1000);
  const db = createTestDb(clock);
  t.after(() => db.close());
  return { clock, db, settings: createSettingsStore(db, clock) };
}

function putRaw(db, key, text) {
  db.run('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 0)', [key, text]);
}

test('defaults are exactly the documented ones', () => {
  assert.deepStrictEqual(DEFAULT_SETTINGS, {
    'server': { host: '127.0.0.1', port: 4317 },
    'llm.routes': { plan: [], code: [], review: [], fast: [], chat: [] },
    'llm.defaults': {
      temperature: { plan: 0.2, code: 0.1, review: 0.1, fast: 0.2, chat: 0.5 },
      maxTokens: { plan: 8000, code: 12000, review: 6000, fast: 2000, chat: 1500 },
      cacheEnabled: true,
      dailyCallCap: null,
      dailyTokenCap: null,
    },
    'production': {
      enabled: false,
      windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '09:00', end: '15:00' }],
      concurrency: 1,
    },
    'builder.defaults': {
      gates: { spec: false, plan: false, release: false },
      maxRepairRounds: 6,
      maxReviewRounds: 2,
      maxFiles: 40,
      research: 'auto',
    },
    'safety': {
      allowedCommands: ['node', 'npm', 'npx', 'git', 'python', 'python3', 'py', 'pip', 'pip3'],
      deniedPatterns: [],
      allowNetworkInstall: true,
      commandTimeoutMs: 300000,
      maxOutputBytes: 200000,
    },
    'research': {
      webEnabled: true,
      engines: ['freellmapi', 'duckduckgo'],
      searxngUrl: null,
      allowLocal: false,
      maxPagesPerQuestion: 6,
    },
    'lessons.defaults': { enabled: true, maxPerBuild: 8, proposeAfterBuilds: true, autoApprove: false },
  });
  assert.deepStrictEqual(Object.values(SETTINGS).sort(), Object.keys(DEFAULT_SETTINGS).sort());
});

test('the shared constants cannot be modified, at any depth', () => {
  assert.throws(() => { SETTINGS.SERVER = 'x'; }, TypeError);
  assert.throws(() => { DEFAULT_SETTINGS.server.port = 1; }, TypeError);
  assert.throws(() => DEFAULT_SETTINGS.production.windows[0].days.push(9), TypeError);
});

test('any JSON value round-trips', (t) => {
  const { settings } = setup(t);
  const values = [null, true, false, 0, -1.5, 1e300, '', 'ünï 🚀\n"', [], [1, [null]], {}, { a: { b: [{ c: null }] } }];
  for (const value of values) {
    settings.set('k', value);
    assert.deepStrictEqual(settings.get('k', 'fallback'), value);
    assert.deepStrictEqual(settings.all().k, value);
  }
});

test('missing keys give the fallback; objects merge over it without changing either side', (t) => {
  const { settings } = setup(t);
  assert.equal(settings.get('nope', 'fb'), 'fb');
  assert.equal(settings.get('nope', undefined), undefined);
  settings.set('o', { a: { x: 1 }, list: [9], n: null });
  const fallback = { a: { x: 0, y: 0 }, list: [1, 2], n: { deep: true }, only: 'fallback' };
  assert.deepStrictEqual(settings.get('o', fallback), { a: { x: 1, y: 0 }, list: [9], n: null, only: 'fallback' });
  assert.deepStrictEqual(fallback, { a: { x: 0, y: 0 }, list: [1, 2], n: { deep: true }, only: 'fallback' });
  assert.deepStrictEqual(settings.get('o', []), { a: { x: 1 }, list: [9], n: null }, 'no merge with a non-object');
  assert.deepStrictEqual(settings.get('o', null), { a: { x: 1 }, list: [9], n: null });
});

test('set overwrites, keeps the update time, and delete removes', (t) => {
  const { clock, db, settings } = setup(t);
  settings.set('k', 1);
  clock.advance(5);
  settings.set('k', 2);
  assert.deepStrictEqual(db.all('SELECT * FROM settings'), [{ key: 'k', value: '2', updated_at: 1005 }]);
  settings.delete('k');
  settings.delete('k');
  assert.equal(settings.get('k', 'gone'), 'gone');
});

test('corrupt rows count as missing and do not hide the others', (t) => {
  const { db, settings } = setup(t);
  putRaw(db, 'bad', '{"a":');
  putRaw(db, 'blank', '');
  settings.set('good', 1);
  assert.equal(settings.get('bad', 'fb'), 'fb');
  assert.equal(settings.get('blank', 'fb'), 'fb');
  assert.deepStrictEqual(settings.all(), { good: 1 });
  putRaw(db, SETTINGS.SERVER, 'not json');
  assert.deepStrictEqual(getSetting(settings, SETTINGS.SERVER), DEFAULT_SETTINGS.server);
  settings.set('bad', 'repaired');
  assert.equal(settings.get('bad', 'fb'), 'repaired');
});

test('all(prefix) filters literally', (t) => {
  const { settings } = setup(t);
  for (const key of ['llm.a', 'llm.b', 'llmXc', 'LLM.d', 'a%b', 'a_b', 'aXb', '__proto__']) settings.set(key, key);
  assert.deepStrictEqual(settings.all('llm.'), { 'llm.a': 'llm.a', 'llm.b': 'llm.b' });
  assert.deepStrictEqual(settings.all('a%'), { 'a%b': 'a%b' });
  assert.deepStrictEqual(settings.all('a_'), { a_b: 'a_b' });
  assert.deepStrictEqual(settings.all('zzz'), {});
  assert.equal(Object.keys(settings.all()).length, 8);
  assert.ok(Object.hasOwn(settings.all(), '__proto__'));
});

test('values without a JSON form are refused and leave the stored value alone', (t) => {
  const { settings } = setup(t);
  settings.set('k', 'before');
  const cyclic = {};
  cyclic.self = cyclic;
  for (const bad of [undefined, () => 1, Symbol('s'), 10n, cyclic]) {
    assert.throws(() => settings.set('k', bad), { code: 'E_VALIDATION', message: /"k"/ });
  }
  assert.throws(() => settings.set('', 1), { code: 'E_VALIDATION' });
  assert.equal(settings.get('k', null), 'before');
});

test('getSetting merges over the default and returns a private copy', (t) => {
  const { settings } = setup(t);
  const first = getSetting(settings, SETTINGS.PRODUCTION);
  assert.deepStrictEqual(first, DEFAULT_SETTINGS.production);
  first.windows[0].days.push(9);
  first.concurrency = 5;
  assert.deepStrictEqual(getSetting(settings, SETTINGS.PRODUCTION), DEFAULT_SETTINGS.production);

  settings.set(SETTINGS.BUILDER_DEFAULTS, { gates: { spec: true }, maxFiles: 10 });
  const builder = getSetting(settings, SETTINGS.BUILDER_DEFAULTS);
  assert.deepStrictEqual(builder.gates, { spec: true, plan: false, release: false });
  assert.equal(builder.maxFiles, 10);
  assert.equal(builder.maxRepairRounds, 6);
});

test('getSetting keeps its shape when something else was stored, and rejects unknown keys', (t) => {
  const { settings } = setup(t);
  for (const wrong of [null, 'x', 3, [1]]) {
    settings.set(SETTINGS.SAFETY, wrong);
    assert.deepStrictEqual(getSetting(settings, SETTINGS.SAFETY), DEFAULT_SETTINGS.safety);
  }
  assert.throws(() => getSetting(settings, /** @type {any} */ ('servr')), { code: 'E_VALIDATION', message: /servr/ });
  assert.throws(() => getSetting(settings, /** @type {any} */ ('toString')), { code: 'E_VALIDATION' });
});

test('changes made through another store are visible at once', (t) => {
  const { db, settings } = setup(t);
  assert.equal(settings.get('k', 0), 0);
  createSettingsStore(db).set('k', 1);
  assert.equal(settings.get('k', 0), 1);
});
