// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pack, unpack } from '../../../../src/research/measure/pack.js';
import {
  datePattern, readLiveValues, readQuestionSet, withLiveValues,
} from '../../../../src/research/measure/questions.js';
import { checkQuestionSet } from '../../../../src/research/measure/set-check.js';
import { checkProofs, readUnpacked, writeUnpacked } from '../../../../src/research/measure/unpacked.js';
import { useTempDir } from '../../../helpers/tmp.js';
import { PAGES, makeSet } from './made-up.js';

test('the packed questions have the right form, and the checks by code give the known marks', () => {
  const set = readQuestionSet();
  assert.deepEqual(checkQuestionSet(set), []);
  assert.equal(set.questions.length, 24);
  assert.equal(set.questions.filter(({ smoke }) => smoke).length, 6);
  assert.equal(set.questions.filter(({ split }) => split === 'held-out').length, 8);
  assert.equal(set.calibration.reports.length, 6);
});

test('a packed text comes back as it was, in short lines and without a readable word', () => {
  const set = makeSet();
  const text = pack({ questions: set.questions, calibration: set.calibration });
  assert.deepEqual(unpack(text).questions, set.questions);
  assert.ok(!/lighthouse|Skarholm|metres/i.test(text));
  assert.ok(text.split('\n').every((line) => line.length <= 120));
  assert.throws(() => unpack(text.slice(0, text.length / 2)), /damaged/);
});

test('questions can be unpacked, changed and packed again; the folder keeps itself out of git', (t) => {
  const dir = path.join(useTempDir(t), 'unpacked');
  const set = makeSet();
  writeUnpacked(dir, set);
  assert.deepEqual(readUnpacked(dir), { questions: set.questions, calibration: set.calibration });
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8').trim(), '*');
});

test('mistakes in a set are found, and the messages do not tell a question', () => {
  /** @param {(set: any) => void} change */
  const problemsAfter = (change) => {
    const set = makeSet();
    change(set);
    return checkQuestionSet(set);
  };
  assert.deepEqual(problemsAfter(() => {}), []);
  for (const [change, expected] of /** @type {Array<[(set: any) => void, RegExp]>} */ ([
    [(set) => { set.questions[0].points[0].needs = ['42']; }, /^lighthouse: p1: a pattern does not fit its own text$/],
    [(set) => { set.questions[0].min_sources = 5; }, /asks for 5 sources/],
    [(set) => { set.questions[1].wrong = []; }, /no mistake is named/],
    [(set) => { set.questions[1].id = 'lighthouse'; }, /same id/],
    [(set) => { set.questions[2].smoke = true; }, /smoke question/],
    [(set) => { set.calibration.reports[0].right.decisions.p1.quote = 'It is low'; }, /does not stand in the report/],
    [(set) => { set.calibration.pages[Object.keys(PAGES)[0]] = 'Empty.'; }, /find something else/],
  ])) {
    const problems = problemsAfter(change);
    assert.ok(problems.some((text) => expected.test(text)), `${expected}: ${problems}`);
    assert.ok(!problems.some((text) => /Skarholm|bread/.test(text)));
  }
});

test("today's value comes from the register and is put into the answer", async () => {
  const live = { url: 'https://register.example/lamp', version: 'tags.latest' };
  const point = { id: 'p1', text: 'Version {version} came out on {date}.', quote: '{version}' };
  const question = /** @type {any} */ ({ points: [{ ...point, needs: ['(^|[^\\d.]){version}', '{date}'] }] });
  const answer = { tags: { latest: '4.1.0' }, time: { '4.1.0': '2031-02-07T10:00:00Z' } };
  const fetchImpl = /** @type {any} */ (async () => ({ ok: true, json: async () => answer }));
  const values = await readLiveValues({ ...question, live }, { fetchImpl });
  assert.deepEqual(values, { version: '4.1.0', date: '2031-02-07' });
  const [{ text, needs }] = withLiveValues(question, values).points;
  assert.equal(text, 'Version 4.1.0 came out on 2031-02-07.');
  for (const pattern of needs) assert.match('Version 4.1.0 (7 February 2031)', new RegExp(pattern));
  assert.ok(!new RegExp(needs[0]).test('Version 4x1x0'));
  assert.equal(await readLiveValues(question, { fetchImpl: /** @type {any} */ (null) }), null);
  const broken = /** @type {any} */ (async () => ({ ok: false, status: 503 }));
  await assert.rejects(readLiveValues({ ...question, live }, { fetchImpl: broken }), /status 503/);
});

test('a date is found in the usual ways of writing it', () => {
  const pattern = new RegExp(datePattern('2031-02-07'), 'i');
  for (const text of ['2031-02-07', '7 February 2031', '7th of Feb 2031', '7th February, 2031', 'February 7, 2031',
    'Feb. 7th, 2031', 'February the 7th, 2031', '7. February 2031', '07.02.2031', '7.2.2031', '07/02/2031', '2/7/2031',
  ]) {
    assert.ok(pattern.test(text), text);
  }
  for (const text of ['2031-02-08', '17 February 2031', 'February 2031', '17.02.2031', '12/7/2031']) {
    assert.ok(!pattern.test(text), text);
  }
});

test('a set is refused when a right answer in another writing would count as missing', () => {
  const problems = (/** @type {string} */ text, /** @type {string[]} */ ...needs) => {
    const { questions, calibration } = makeSet();
    Object.assign(questions[1].points[0], { text, needs });
    return checkQuestionSet({ questions, calibration }).filter((problem) => problem.includes('another way'));
  };
  for (const [text, narrow, wide] of [
    ['It opened on 7 May 1931.', '7 May 1931',
      '(7(th)? (of )?May|May 7(th)?,?|May\\. 7,) 1931|1931-05-07|07\\.05\\.1931'],
    ['A page takes 8 KiB (8192 bytes).', '8 KiB|8192', '8 ?(KiB|kB|kilobytes|kibibytes)|8192'],
    ['The road is 41.5 km long.', '41\\.5 km', '41[.,]5[ -]?(km|kilomet)'],
    ['It rose by 12 %.', '12 %', '12 ?(%|per ?cent)'],
    ['It weighs 3.2 x 10^18 grams.', '3\\.2 x 10', '3\\.2( ?[x×] ?10|e18)|3 quintillion'],
  ]) {
    assert.equal(problems(text, narrow).length, 1, text);
    assert.deepEqual(problems(text, wide), [], text);
  }
  assert.ok(problems('It opened on 7 May 1931.', '7 May').every((problem) => !problem.includes('1931')));
});

test('the check of the proofs tells found, wrong and not opened apart', async () => {
  const [lighthouse] = makeSet().questions;
  const [first] = lighthouse.points;
  const proof = (/** @type {string} */ id, /** @type {string} */ source, /** @type {string} */ quote) => (
    { ...first, id, source, quote });
  const points = [
    proof('p1', 'https://a.example/tower', 'The tower is 41 metres high.'),
    // A register gives a time, and the proof needs only the day.
    proof('p2', 'https://a.example/list', '"built":"1873-05-04T'),
    proof('p3', 'https://a.example/tower', 'The tower is 14 metres high.'),
    proof('p4', 'https://gone.example/', 'The tower is 41 metres high.'),
    proof('p5', 'https://refused.example/', 'The tower is 41 metres high.'),
  ];
  /** @type {Record<string, string>} */
  const web = {
    'https://a.example/tower': '<p>The tower is <b>41 metres</b> high.</p>',
    'https://a.example/list': '{"built":"1873-05-04T13:05:11"}',
  };
  const fetchImpl = /** @type {any} */ (async (/** @type {string} */ url) => {
    if (url.includes('refused')) throw new TypeError('fetch failed');
    return new Response(web[url] ?? 'The tower is 41 metres high.', { status: web[url] ? 200 : 404 });
  });
  const result = await checkProofs([{ ...lighthouse, points }], { fetchImpl, say: () => {} });
  assert.deepEqual([result.proven, result.notOpened], [2, 2]);
  assert.deepEqual(result.problems, ['lighthouse p3: its proof is not in the text of the page']);
});
