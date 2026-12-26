// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILT_IN_ONE_PIECE, MAX_TRIED, announceStep, blockedBy, countsOf, dropStep, featuresForSteps, fulfilWish, keepStep, keptFeatures, mapTexts, mergeReviews,
  missStep, nextFeatureId, partialLabel, planOf, readGrowth, rememberTried, settleStep, skipFeature, startGrowth, textsOf, versionOf, whatIsMissing, whoWrote, withdrawStep,
} from '../../../src/builder/growth.js';
import { mergeUsage } from '../../../src/builder/report.js';
import { LIMITS } from '../../../src/builder/steps/index.js';

const spec = /** @type {any} */ ({
  title: 'Shop', summary: 'A shop.', stack: 'x',
  features: [1, 2, 3].map((n) => ({ id: `F${n}`, title: `Feature ${n}`, description: 'Something.', acceptance: ['a visitor sees it'], needs: n === 3 ? ['F1', 'F2'] : [] })),
});
/** @param {string} id @param {number} number @param {any} [more] @returns {any} */
const record = (id, number, more = {}) => ({
  id, number, title: `Feature ${id.slice(1)}`, description: 'Something.', statements: [{ id: `${id}.1`, text: 'a visitor sees it', test: `test/0${number}-x.test.js` }],
  state: 'kept', attempts: 1, files: { added: [`src/features/0${number}-x.js`, `test/0${number}-x.test.js`], changed: [] }, locks: { [`test/0${number}-x.test.js`]: `digest${number}` },
  wrote: [{ path: `src/features/0${number}-x.js`, lines: 10, model: 'a/small' }, { path: `test/0${number}-x.test.js`, lines: 5, model: 'a/small' }],
  review: { issues: [], fixed: [], abstained: false, reason: '', unseen: [], verdicts: 1 }, incidents: [], notes: [], problems: [], ...more,
});
const complete = () => keepStep(keepStep(keepStep(startGrowth(spec), record('F1', 1)), record('F2', 2)), record('F3', 3));

/** @param {any[]} features */
function corrected(features) {
  /** @type {string[]} */
  const log = [];
  const out = featuresForSteps(features.map((f, i) => ({ id: `F${i + 1}`, title: `T${i + 1}`, description: 'd', acceptance: ['one'], ...f })), (m) => log.push(m));
  return { out, log };
}

test('statements of a feature: the limit is kept, one more is cut and logged', () => {
  const many = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => `statement ${i + 1}`);
  const fits = corrected([{ acceptance: many(LIMITS.statements) }]);
  assert.deepEqual([fits.out[0].acceptance.length, fits.log], [4, []]);
  const cut = corrected([{ acceptance: many(LIMITS.statements + 1) }]);
  assert.deepEqual(cut.out[0].acceptance, many(4));
  assert.match(cut.log.join(), /F1 T1: only the first 4 of 5 statements/);
  assert.deepEqual(corrected([{ acceptance: ['F1.1  A visitor\n opens it', 'F1 is a car'] }]).out[0].acceptance, ['A visitor opens it', 'F1 is a car'], 'the numbers are given by code');
});

test('"needs" keeps earlier features and drops unknown and later ones, itself and circles', () => {
  const { out, log } = corrected([{ needs: ['F2'] }, { needs: ['F1', 'F1', 'F9', 'F2'] }, { needs: ['F1', 'F2'] }, {}]);
  assert.deepEqual(out.map((f) => f.needs), [[], ['F1'], ['F1', 'F2'], []]);
  assert.equal(log.length, 2);
  assert.match(log[1], /F2 T2: "needs" names F9 and F2/);
});

test('two features with one id get two', () => {
  const { out, log } = corrected([{ id: 'F1' }, { id: 'F1' }, { id: 'F2' }]);
  assert.deepEqual([out.map((f) => f.id), log.length], [['F1', 'F3', 'F2'], 1]);
});

test('kept, missing and skipped features, and what is said about them', () => {
  let growth = startGrowth(spec);
  assert.deepEqual([countsOf(growth), whatIsMissing(growth)], [{ kept: 0, of: 3 }, 'no feature could be built']);
  growth = keepStep(growth, record('F1', 1));
  assert.equal(blockedBy(growth, growth.features[2]), 'it needs F2, which is missing');
  growth = missStep(growth, record('F2', 2, { state: 'not kept', attempts: 2, why: 'red' }));
  growth = skipFeature(growth, 'F3', blockedBy(growth, growth.features[2]));
  assert.deepEqual(growth.features.map((f) => [f.state, f.attempts, f.why]), [['kept', 1, undefined], ['missing', 2, 'red'], ['skipped', 0, 'it needs F2, which is missing']]);
  assert.equal(whatIsMissing(growth), '2 features are missing: F2 Feature 2, F3 Feature 3');
  assert.equal(partialLabel({ kept: 6, of: 8 }), 'Verified in part (6 of 8 features)');
  assert.equal(partialLabel({ kept: 1, of: 1 }), 'Verified in part (1 of 1 feature)');
  const all = complete();
  assert.deepEqual([whatIsMissing(all), blockedBy(all, all.features[2]), nextFeatureId(all)], ['', '', 'F4']);
  assert.match(whatIsMissing({ ...all, unmet: [{ quote: 'by phone', why: '' }] }), /^a wish of the request is in no feature: "by phone"$/);
});

test('a feature that is new comes last, its tests are locked, and what the engine needs is in order of number', () => {
  const growth = keepStep(keepStep(startGrowth(spec), record('F2', 1)), record('F9', 2));
  assert.deepEqual(growth.features.map((f) => f.id), ['F1', 'F2', 'F3', 'F9']);
  assert.deepEqual(keptFeatures(growth).map((f) => [f.id, f.number]), [['F2', 1], ['F9', 2]]);
  assert.deepEqual(growth.locks, { 'test/01-x.test.js': 'digest1', 'test/02-x.test.js': 'digest2' });
  const later = keepStep(growth, record('F1', 3));
  assert.deepEqual(keptFeatures(later).map((f) => f.number), [1, 2, 3]);
});

test('what was tried: 20 entries stay, the 21st pushes out the oldest, and only the newest can still be read', () => {
  let growth = startGrowth(spec);
  const add = (/** @type {number} */ n) => { growth = rememberTried(growth, record('F4', 4, { state: 'not kept', title: `try ${n}`, why: 'red', lastFailedDir: '/x' }), { at: n, wish: 'w' }); };
  for (let n = 1; n <= MAX_TRIED; n++) add(n);
  assert.deepEqual([growth.tried.length, growth.tried[0].title], [20, 'try 1']);
  assert.equal(readGrowth(growth, 'Shop').tried.length, 20);
  add(21);
  assert.deepEqual([growth.tried.length, growth.tried[0].title, growth.tried[19].title], [20, 'try 2', 'try 21']);
  assert.deepEqual(growth.tried.filter((t) => t.lastFailedDir).map((t) => t.title), ['try 21']);
});

test('a wish that was fulfilled is off the lists; a missing wish only when the step was for it, not when it is mentioned', () => {
  const one = (/** @type {string} */ title) => ({ title, description: '', statements: ['s'] });
  const growth = { ...complete(), suggestions: [one('Order export'), one('Statistics')], unmet: [{ quote: 'by  phone', why: '' }, { quote: 'on paper', why: '' }] };
  const next = fulfilWish(growth, 'Order export\n- sent By Phone', [one('Statistics'), one('Invoices')]);
  assert.deepEqual([next.suggestions.map((s) => s.title), next.unmet.map((u) => u.quote)], [['Statistics', 'Invoices'], ['by  phone', 'on paper']]);
  assert.deepEqual(fulfilWish(growth, 'by  phone', [], 'by  phone').unmet.map((u) => u.quote), ['on paper']);
  const stays = fulfilWish(growth, 'by  phone', [], undefined, { quote: 'by  phone', title: 'F4 Phone number' });
  assert.deepEqual(stays.unmet, [{ quote: 'by  phone', why: 'A step for it was kept: F4 Phone number; if that covers it, take it off the list' }, { quote: 'on paper', why: '' }]);
});

test('every kept step makes a new version that belongs to its run, and storing it again changes nothing', () => {
  const start = startGrowth(spec);
  assert.equal(versionOf(start), 0);
  const one = settleStep(start, { run: 'run_a', record: record('F1', 1), wish: 'please' });
  assert.deepEqual([one.version, one.versionBy, one.features[0].state, one.features[0].wish], [1, 'run_a', 'kept', 'please']);
  assert.equal(settleStep(one, { run: 'run_a', record: record('F1', 1) }), one, 'repeated');
  const two = settleStep(one, { run: 'run_b', record: record('F2', 2) });
  assert.deepEqual([two.version, two.versionBy], [2, 'run_b']);
  // What is not in the project makes no new version: a run that waited meanwhile may go on.
  const failed = record('F3', 3, { state: 'not kept' });
  const tried = rememberTried(missStep(two, failed), failed, { at: 1, wish: 'w', run: 'run_c' });
  assert.deepEqual([tried.version, tried.tried.length], [2, 1]);
  assert.equal(rememberTried(tried, failed, { at: 2, wish: 'w', run: 'run_c' }), tried, 'one run tells it once');
  assert.equal(rememberTried(tried, failed, { at: 2, wish: 'w', run: 'run_d' }).tried.length, 2);
});

test('a step that is being moved in can be settled, withdrawn or dropped, and is read back', () => {
  const pending = /** @type {any} */ ({ run: 'run_a', name: 's1.1', record: record('F1', 1), opened: { 'a.js': 'x' }, accepted: { 'a.js': 'y' }, judged: {}, wish: 'please', later: [] });
  const moving = announceStep(startGrowth(spec), pending);
  assert.deepEqual(readGrowth(JSON.parse(JSON.stringify(moving)), 'Shop').pending?.name, 's1.1');
  assert.deepEqual(withdrawStep(moving), startGrowth(spec));
  assert.equal(settleStep(moving, pending).pending, undefined);
  const dropped = dropStep(moving, pending, { at: 5, why: 'interrupted while it was moved in' });
  assert.deepEqual([dropped.pending, dropped.version, dropped.versionBy, dropped.features[0].state], [undefined, 1, undefined, 'missing']);
  assert.deepEqual(dropped.tried.map((one) => [one.wish, one.why]), [['please', 'interrupted while it was moved in']]);
  const outside = { ...moving, pending: { ...pending, accepted: { '../x.js': 'y' } } };
  assert.throws(() => readGrowth(outside, 'Shop'), /names a file outside the project: \.\.\/x\.js/);
});

test('texts are changed wherever a person or a model wrote them; paths and digests stay', () => {
  const growth = { ...rememberTried(settleStep(startGrowth(spec), { run: 'r', record: record('F1', 1), wish: 'w' }), record('F9', 9, { why: 'red' }), { at: 1, wish: 'v' }),
    suggestions: [{ title: 't', description: 'd', statements: ['s'] }], unmet: [{ quote: 'q', why: 'y' }], uncompared: ['u'] };
  const seen = textsOf(growth);
  for (const text of ['w', 'v', 'red', 't', 'd', 's', 'q', 'y', 'u', growth.features[0].description, growth.features[0].statements[0].text]) assert.ok(seen.includes(text), text);
  const marked = mapTexts(growth, (text) => `<${text}>`);
  assert.equal(marked.features[0].statements[0].text, `<${growth.features[0].statements[0].text}>`);
  assert.deepEqual([marked.locks, marked.features[0].files, marked.features[0].wrote], [growth.locks, growth.features[0].files, growth.features[0].wrote]);
  assert.deepEqual(mapTexts(growth, (text) => text), growth);
});

test('reviews of steps as one: what nobody has read is told by file, until a later step wrote it again', () => {
  const away = { issues: [], fixed: [], abstained: true, reason: 'nobody was there', unseen: [], verdicts: 0 };
  const verify = /** @type {any} */ ({});
  const first = record('F1', 1, { review: away });
  const second = record('F2', 2);
  const growth = keepStep(keepStep(startGrowth(spec), first), second);
  const merged = mergeReviews(growth, [first, second], verify);
  assert.deepEqual([merged.abstained, merged.unseen, merged.reason, merged.verdicts], [false, ['src/features/01-x.js'], 'nobody was there', 1]);
  assert.equal(mergeReviews(keepStep(startGrowth(spec), first), [first], verify).abstained, true, 'nobody has read anything');
  assert.deepEqual(mergeReviews(growth, [], verify).unseen, ['src/features/01-x.js'], 'a later run still knows');
  const third = record('F3', 3, { wrote: [{ path: 'src/features/01-x.js', lines: 12, model: 'b/large' }] });
  assert.deepEqual(mergeReviews(keepStep(growth, third), [third], verify).unseen, []);
  assert.deepEqual(mergeReviews(complete(), [], verify).abstained, false);
});

test('who wrote what: a file counts for the last model that wrote it, delivered files for the foundation', () => {
  const growth = keepStep(keepStep(startGrowth(spec), record('F1', 1)), record('F2', 2, {
    wrote: [{ path: 'src/features/01-x.js', lines: 30, model: 'b/large' }, { path: 'public/a.html', lines: 7, model: 'b/large' }, { path: 'public/a.js', lines: 3, model: 'b/large' }],
  }));
  const rows = whoWrote(growth, { 'lib/a.js': 'one\ntwo\n', 'public/a.html': 'was delivered\n' });
  assert.deepEqual(rows.map((r) => [r.who.slice(0, 7), r.lines, r.total]), [
    ['b/large', { 'Server code': 30, 'Pages and styles': 7, 'Page scripts': 3 }, 40], ['a/small', { Tests: 5 }, 5], ['The tes', { 'Server code': 2 }, 2],
  ]);
});

test('the files of all features as a plan', () => {
  const plan = planOf(keepStep(complete(), record('F4', 4, { files: { added: ['public/x.html'], changed: ['src/features/01-x.js'] }, wrote: [] })));
  assert.deepEqual(plan.files.find((f) => f.path === 'src/features/01-x.js')?.covers, ['F1', 'F4']);
  assert.deepEqual(plan.files.filter((f) => f.path.startsWith('public/')).map((f) => [f.kind, f.purpose]), [['asset', 'F4 Feature 4']]);
  assert.equal(plan.files.filter((f) => f.kind === 'test').length, 3);
});

test('a stored growth is read back as it was, also from its copy in a file', () => {
  const growth = rememberTried({ ...missStep(complete(), record('F2', 2, { state: 'not kept' })), notCompared: 'nobody was there', uncompared: ['u'] }, record('F5', 5), { at: 1, wish: 'w' });
  assert.deepEqual(readGrowth(JSON.parse(JSON.stringify(growth)), 'Shop'), JSON.parse(JSON.stringify(growth)));
});

test('a damaged growth is refused with a sentence, and one that is not there says why', () => {
  assert.throws(() => readGrowth(undefined, 'Shop'), { message: BUILT_IN_ONE_PIECE });
  /** @type {Array<[RegExp, (growth: any) => void]>} */
  const damages = [
    [/features/, (g) => { g.features = []; }],
    [/features\[0\]\.state|features\.0\.state|state/, (g) => { g.features[0].state = 'done'; }],
    [/F1 is there twice/, (g) => { g.features[1].id = 'F1'; g.features[1].statements[0].id = 'F1.1'; }],
    [/F1 is in the project, but its number or its files are not stored/, (g) => { delete g.features[0].number; }],
    [/two features have the same number/, (g) => { g.features[1].number = 1; }],
    [/the statements of F2 have other numbers/, (g) => { g.features[1].statements[0].id = 'F2.7'; }],
    [/F3 needs F8, which is not there/, (g) => { g.features[2].needs = ['F8']; }],
    [/F1 names a file outside the project: \.\.\/etc/, (g) => { g.features[0].files.changed = ['../etc']; }],
    [/F1 names a file outside the project: C:/, (g) => { g.features[0].files.changed = ['C:/x.js']; }],
    [/a locked test is not in the folder test: src\/a\.js/, (g) => { g.locks['src/a.js'] = 'x'; }],
    [/statements/, (g) => { g.features[0].statements = Array.from({ length: 5 }, (_, i) => ({ id: `F1.${i + 1}`, text: 'x', test: null })); }],
    [/tried/, (g) => { g.tried = 'none'; }],
  ];
  for (const [message, damage] of damages) {
    const growth = JSON.parse(JSON.stringify(complete()));
    damage(growth);
    assert.throws(() => readGrowth(growth, 'Shop'), (/** @type {any} */ err) => err.code === 'E_CONFIG' && /stored about the features of "Shop" is damaged/.test(err.message) && message.test(err.message), String(message));
  }
});

test('the models of a project that was built in several runs are counted together', () => {
  const usage = { models: ['a/small (2)', 'c/new (1)'], calls: 3, failedCalls: 1, tokens: 10 };
  assert.deepEqual(mergeUsage(usage, { models: ['b/large (4)', 'a/small (3)'], llmCalls: 7 }), { models: ['a/small (5)', 'b/large (4)', 'c/new (1)'], calls: 10, failedCalls: 1, tokens: 10 });
  assert.equal(mergeUsage(usage), usage);
});
