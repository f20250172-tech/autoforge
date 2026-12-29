// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { LlmInvalidOutputError } from '../../../../src/core/errors.js';
import { calibrateJudge } from '../../../../src/research/measure/calibrate.js';
import {
  acceptAnswer, joinDecisions, judgePrompt, judgeReport, marksByValues, marksFor,
} from '../../../../src/research/measure/judge.js';
import { createJudgeRouters, judgeSlug, parseJudge } from '../../../../src/research/measure/judge-model.js';
import { createFakeClock } from '../../../../src/core/clock.js';
import { createLogger } from '../../../../src/core/log.js';
import { createSettingsStore } from '../../../../src/core/settings.js';
import { createTestDb } from '../../../helpers/db.js';
import { alwaysNo, alwaysYes, goodRun, kindJudge, makeSet, modelOf, perfectJudge } from './made-up.js';

const set = makeSet();
const [lighthouse, bakery] = set.questions;
const { report } = goodRun();

test('the judge sees the question, every point, every mistake and the report, but no key and no proof', () => {
  const prompt = judgePrompt(lighthouse, report);
  for (const { text } of [...lighthouse.points, ...lighthouse.wrong]) assert.ok(prompt.includes(text));
  assert.ok(prompt.includes(lighthouse.question) && prompt.includes(report));
  assert.ok(!prompt.includes(lighthouse.points[0].source) && !prompt.includes('key'));
});

test('a yes counts only with words that stand in the report, and with the value', () => {
  const yes = (/** @type {string} */ quote) => ({ yes: true, quote });
  const accept = (/** @type {any} */ p1, text = report) => acceptAnswer(lighthouse, text, { p1 });
  assert.equal(accept(yes('The lighthouse is 41 metres high')).decisions.p1, true);
  assert.equal(accept(yes('The lighthouse is about 41 metres high')).decisions.p1, false, 'not in the report');
  assert.equal(accept(yes('41 metres')).decisions.p1, false, 'too short to show anything');
  assert.equal(accept({ yes: 'true', quote: 'The lighthouse is 41 metres high' }).decisions.p1, false);
  const other = accept(yes('The lighthouse is very high'), 'The lighthouse is very high.');
  assert.equal(other.decisions.p1, false);
  assert.deepEqual(other.overruled, ['p1: the value does not stand in the report']);
});

test('points are the share of the facts, minus one half for each mistake, never below nothing', () => {
  assert.deepEqual(marksFor(lighthouse, { p1: true, p2: true, p3: false, w1: false }),
    { score: 2 / 3, right: true, found: 2, mistakes: 0 });
  assert.deepEqual(marksFor(lighthouse, { p1: true, p2: true, p3: true, w1: true }),
    { score: 0.5, right: false, found: 3, mistakes: 1 });
  assert.equal(marksFor(lighthouse, { p1: true, p2: false, p3: false, w1: true }).score, 0);
  assert.equal(marksFor(lighthouse, { p1: true, p2: false, p3: true, w1: false }).right, false, 'a key is missing');
});

test('the words of a judge may leave out marks and signs of a list, but no word', () => {
  const list = '- The lighthouse is 41 metres high [1].\n- The pilots of the island built it [1, 2].';
  const accept = (/** @type {string} */ quote) => (
    acceptAnswer(lighthouse, list, { p1: { yes: true, quote } }).decisions.p1);
  assert.equal(accept('The lighthouse is 41 metres high. The pilots of the island built it.'), true);
  assert.equal(accept('The lighthouse is 41 metres high. ... built it.'), false, 'a judge copies in one piece');
  assert.equal(accept('The lighthouse is high. The pilots of the island built it.'), false);
});

test('a mistake that only one of two judges sees costs half, and such a report is never completely right', () => {
  const all = { p1: true, p2: true, p3: true };
  const { decisions, disputed } = joinDecisions([{ ...all, w1: true }, { ...all, w1: false }]);
  assert.deepEqual(marksFor(lighthouse, decisions, disputed), { score: 0.75, right: false, found: 3, mistakes: 0.5 });
  // A disputed fact is missing, and that is all.
  const fact = joinDecisions([{ ...all, w1: false }, { ...all, p3: false, w1: false }]);
  assert.deepEqual(marksFor(lighthouse, fact.decisions, fact.disputed),
    { score: 2 / 3, right: true, found: 2, mistakes: 0 });
});

test('without a judge only hard values count', () => {
  assert.deepEqual(marksByValues(lighthouse, report), { score: 1, found: 2, of: 2 });
  assert.deepEqual(marksByValues(lighthouse, 'It is 41 metres high.'), { score: 0.5, found: 1, of: 2 });
  assert.equal(marksByValues({ ...bakery, points: [bakery.points[0]] }, report), null);
});

test('two judges: a yes needs both, and what they do not agree on is named', () => {
  assert.deepEqual(joinDecisions([{ p1: true, p2: true, w1: false }, { p1: true, p2: false, w1: false }]),
    { decisions: { p1: true, p2: false, w1: false }, disputed: ['p2'] });
});

test('an answer that is no JSON or leaves out a line is asked for once more, and is never a no', async () => {
  const no = { yes: false, quote: '' };
  const good = JSON.stringify({ p1: no, p2: no, p3: no, w1: no });
  /** @param {string[]} answers @returns {any} */
  const llm = (answers) => ({ complete: async () => ({ text: answers.shift(), model: 'm' }) });
  assert.equal((await judgeReport(llm(['I think so.', good]), lighthouse, report)).calls, 2);
  const incomplete = '{"p1":{"yes":true,"quote":"x"}}';
  await assert.rejects(judgeReport(llm([incomplete, incomplete, good]), lighthouse, report), LlmInvalidOutputError);
});

/* ───────────── calibration ───────────── */

test('a judge that is right passes', async () => {
  const result = await calibrateJudge(modelOf(perfectJudge), set);
  assert.equal(result.passes, true);
  assert.deepEqual([result.right, result.decisions, result.calls], [14, 14, 4]);
  assert.deepEqual(result.reports.map(({ score }) => score), [1, 0, 0.5, 0]);
});

test('a judge that always says yes does not pass', async () => {
  const result = await calibrateJudge(modelOf(alwaysYes), set);
  assert.equal(result.passes, false);
  assert.ok(result.wrongYes.length > 1, String(result.wrongYes));
  assert.ok(result.caught > 0, 'code refused some of them');
});

test('a judge that finds every fact and never a mistake does not pass', async () => {
  const result = await calibrateJudge(modelOf(kindJudge), set);
  assert.equal(result.passes, false);
  assert.ok(result.wrongYes.includes('report 2-fluent: p2') && result.wrongNo.includes('report 2-fluent: w1'));
});

test('a judge that always says no does not pass', async () => {
  const result = await calibrateJudge(modelOf(alwaysNo), set);
  assert.equal(result.passes, false);
  assert.deepEqual(result.wrongYes, []);
  assert.equal(result.wrongNo.length, 6);
});

test('a calibration that was stopped does not ask again what it has', async () => {
  /** @type {Record<string, any>} */
  const done = {};
  const stop = new AbortController();
  const llm = modelOf(perfectJudge);
  await assert.rejects(calibrateJudge(llm, set, {
    signal: stop.signal, onReport: (name, judgement) => { done[name] = judgement; stop.abort(); },
  }));
  assert.equal(Object.keys(done).length, 1);
  assert.equal((await calibrateJudge(llm, set, { done })).passes, true);
  assert.equal(llm.asked, 4);
});

/* ───────────── the model of a judge ───────────── */

test('the name of a judge is its provider and its model', () => {
  assert.deepEqual(parseJudge('proxy/maker/model-1:free'), { provider: 'proxy', model: 'maker/model-1:free' });
  assert.match(judgeSlug('proxy/Maker/model-1:free'), /^proxy-maker-model-1-free-[0-9a-f]{6}$/);
  const alike = ['proxy/model-1:free', 'proxy/model-1-free', 'proxy/Model-1:free', 'proxy-model/1:free'];
  assert.equal(new Set(alike.map(judgeSlug)).size, alike.length, 'no two judges share a folder');
  for (const name of ['model', '/model', 'proxy/', '']) assert.throws(() => parseJudge(name), /names no judge/);
});

test('a judge is asked although the settings name other models, and an unknown provider is refused', async (t) => {
  const clock = createFakeClock(Date.UTC(2031, 1, 3));
  const db = createTestDb(clock);
  t.after(() => db.close());
  const settings = createSettingsStore(db, clock);
  settings.set('llm.routes', { plan: [], code: [], review: [{ provider: 'p', model: 'writer' }], fast: [], chat: [] });
  db.run(`INSERT INTO llm_providers (id, kind, label, base_url, options, enabled, created_at, updated_at)
    VALUES ('p', 'openai', 'P', 'http://127.0.0.1:9/v1', '{"auth":"none"}', 1, 0, 0)`);
  /** @type {string[]} */
  const asked = [];
  const judge = createJudgeRouters({
    db, settings, clock, secrets: /** @type {any} */ ({ get: () => undefined, list: () => [] }),
    logger: createLogger({ scope: 'test', level: 'error' }),
    attempt: /** @type {any} */ (async (.../** @type {any[]} */ [, , { model }]) => {
      asked.push(model);
      return { text: 'ok', finishReason: 'stop', usage: null, model, latencyMs: 1 };
    }),
  });
  assert.throws(() => judge('other/model'), /no provider "other".*p\./);
  const messages = [{ role: /** @type {const} */ ('user'), content: 'x' }];
  for (const name of ['p/one', 'p/two/a']) await judge(name).complete({ role: 'review', messages, cache: false });
  assert.deepEqual(asked, ['one', 'two/a']);
});
