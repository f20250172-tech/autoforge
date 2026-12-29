// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { LlmUnavailableError, isCancelled } from '../../../../src/core/errors.js';
import { countCalls } from '../../../../src/research/measure/measure.js';
import { CHECKS, decisionsToCheck, readResult } from '../../../../src/research/measure/result.js';
import { resultText } from '../../../../src/research/measure/result-text.js';
import { useTempDir } from '../../../helpers/tmp.js';
import { alwaysNo, makeSet, perfectJudge } from './made-up.js';
import { createWorld } from './made-up-world.js';

const NOTHING = {
  report: 'We found nothing.', citations: [], pages: {}, calls: 3, model: 'writer', foundNothing: true,
};
const QUIZ = makeSet().questions.map(({ question }) => question).join(' ');
const names = (/** @type {string[]} */ started) => started.map((name) => name.replace('measure-', ''));

test('the number of calls is known before anything runs', () => {
  const plan = /** @type {const} */ ({ kind: 'all', runs: 3, size: 'medium', judges: ['a/b', 'c/d'] });
  assert.deepEqual(countCalls(makeSet(), { ...plan, judges: [...plan.judges] }),
    { reports: 9, research: 360, judging: 18, calibration: 8, total: 386 });
  assert.equal(countCalls(makeSet(), { kind: 'smoke', runs: 1, size: 'small', judges: [] }).total, 30);
});

test('a measurement that goes on needs only the calls for what is not done', async (t) => {
  const stop = new AbortController();
  const world = createWorld(useTempDir(t), {
    research(name) {
      if (name.startsWith('measure-bakery')) return { problem: 'The key is not valid.', code: 'E_LLM_AUTH' };
      if (name.startsWith('measure-ferry')) stop.abort();
      return undefined;
    },
  });
  await assert.rejects(world.run(stop.signal), isCancelled);
  // The lighthouse has its report and its marks, the bakery gets a second try, the ferry has no marks yet.
  const left = () => countCalls(world.set, world.folder.plan(), world.folder);
  assert.deepEqual(left(), { reports: 1, research: 15, judging: 2, calibration: 4, total: 21 });
  world.folder.removeJudgements({ question: world.set.questions[0], run: 1 });
  assert.equal(left().judging, 3);
  await world.folder.saveCalibration('made/up', { done: { '1-good': /** @type {any} */ ({}) }, result: null });
  assert.equal(left().calibration, 3);
});

test('a person sees at least once a minute that it works, and how long it will take', async (t) => {
  const world = createWorld(useTempDir(t), {
    research(name, _attempt, { onStep }) {
      if (name !== 'measure-lighthouse-1-1') return;
      onStep?.(10);
      world.clock.advance(30_000);
      onStep?.(20);
      world.clock.advance(60_000);
      onStep?.(55);
      onStep?.(60);
    },
  });
  await world.run();
  assert.deepEqual(world.said, [
    'Report 1 of 3: research ...',
    'Report 1 of 3: about 10% done after 1 min',
    'Report 1 of 3: about 55% done after 3 min',
    'Report 1 of 3: done in 3 min with 12 model calls, 2 of 2 quotations are real',
    'Report 2 of 3: research ... About 5 min to go.',
    'Report 2 of 3: done in 1 min with 12 model calls, 0 of 0 quotations are real',
    'Report 3 of 3: research ... About 3 min to go.',
    'Report 3 of 3: done in 1 min with 12 model calls, 0 of 0 quotations are real',
  ]);
});

test('a measurement asks every question, in rounds, and keeps each report with its pages and marks', async (t) => {
  const world = createWorld(useTempDir(t), { plan: { runs: 2 } });
  await world.run();
  assert.deepEqual(names(world.started),
    ['lighthouse-1-1', 'bakery-1-1', 'ferry-1-1', 'lighthouse-2-1', 'bakery-2-1', 'ferry-2-1']);
  const task = { question: world.set.questions[0], run: 2 };
  assert.equal(world.folder.report(task)?.state, 'finished');
  assert.equal(world.folder.report(task)?.endedAt, (world.folder.report(task)?.startedAt ?? 0) + 60_000);
  assert.equal(Object.keys(world.folder.pages(task)).length, 2);
  assert.equal(world.folder.judgement('made/up', task)?.decisions.p1, true);
  assert.equal(world.folder.pending(), null);
  assert.ok(fs.existsSync(path.join(world.folder.dir, 'not-to-be-read', 'ferry-1.json')));
  assert.equal(fs.readFileSync(path.join(world.folder.dir, '.gitignore'), 'utf8'), '*\n');

  const result = readResult(world.folder, world.set);
  assert.deepEqual(result.reports, {
    planned: 6, finished: 6, broken: 0, disturbed: 0, notMeasured: 0, missing: 0, repeated: 0, foundNothing: 0,
    openedNothing: 0, withoutMarks: 0,
  });
  assert.deepEqual(result.perQuestion, [
    { id: 'lighthouse', score: 1, runs: 2 }, { id: 'bakery', score: 0.5, runs: 2 },
  ]);
  // The made-up judge does not know the report about the ferry, so it says no.
  assert.deepEqual(result.heldBack, { questions: 1, score: 0 });
  assert.equal(result.score, 0.5);
  // Half of these reports are right, but have no source at all.
  assert.deepEqual(result.right, { good: 2, of: 6 });
  assert.deepEqual(result.calls, { research: 72, judges: 6 });
});

test('a stopped measurement goes on where it stopped, with the research that was half done', async (t) => {
  const stop = new AbortController();
  const dir = useTempDir(t);
  let isStopped = false;
  const world = createWorld(dir, {
    research(name) {
      if (name.includes('bakery') && !isStopped) {
        isStopped = true;
        stop.abort();
        throw new DOMException('stopped', 'AbortError');
      }
      return undefined;
    },
  });
  await assert.rejects(world.run(stop.signal), isCancelled);
  assert.equal(world.folder.pending()?.question, 'bakery');
  const first = world.folder.report({ question: world.set.questions[0], run: 1 });
  assert.equal(readResult(world.folder, world.set).reports.missing, 2);
  assert.match(resultText(readResult(world.folder, world.set)), /2 reports are still missing/);

  const [asked, runId] = [world.model.asked, world.folder.pending()?.runId];
  await world.run();
  assert.deepEqual(names(world.started), ['lighthouse-1-1', 'bakery-1-1', 'ferry-1-1'], 'none was started twice');
  assert.ok(runId?.startsWith('measure-bakery-1-1'));
  assert.deepEqual(world.folder.report({ question: world.set.questions[0], run: 1 }), first);
  assert.equal(world.model.asked, asked + 2, 'the first report is not marked again');
  assert.equal(readResult(world.folder, world.set).reports.missing, 0);

  await world.run();
  assert.equal(world.started.length, 3, 'a finished measurement has nothing to do');
});

test('a research that broke while it was stopped does not count as broken', async (t) => {
  const stop = new AbortController();
  const world = createWorld(useTempDir(t), {
    research() {
      if (stop.signal.aborted) return undefined;
      stop.abort();
      return { problem: 'The connection was cut.' };
    },
  });
  await assert.rejects(world.run(stop.signal), isCancelled);
  assert.equal(readResult(world.folder, world.set).reports.broken, 0);
  await world.run();
  assert.deepEqual(names(world.started), ['lighthouse-1-1', 'lighthouse-1-1', 'bakery-1-1', 'ferry-1-1']);
  assert.equal(readResult(world.folder, world.set).reports.finished, 3);
});

test('a research without a report counts as nothing found', async (t) => {
  const world = createWorld(useTempDir(t), {
    research: (name) => (name.includes('lighthouse') ? { problem: 'It broke.' } : undefined),
  });
  await world.run();
  const result = readResult(world.folder, world.set);
  assert.equal(result.reports.broken, 1);
  assert.equal(result.perQuestion.find(({ id }) => id === 'lighthouse')?.score, 0);
  assert.deepEqual(result.side.checks[CHECKS.report].values.lighthouse, [0]);
  assert.equal(world.started.length, 3, 'and it is not repeated until it works');
});

const NO_KEY = { problem: 'The key is not valid.', code: 'E_LLM_AUTH' };
const SILENT = {
  output: {
    report: 'Nothing was found.', citations: [], pages: {}, calls: 3, model: 'writer', disturbed: true,
    silentSources: ['Web search'],
  },
};

test('when nothing works at all, the measurement stops instead of counting it', async (t) => {
  let isBroken = true;
  const world = createWorld(useTempDir(t), { research: () => (isBroken ? NO_KEY : undefined) });
  await assert.rejects(world.run(),
    /3 different questions in a row.*The key is not valid\. These reports are not counted/s);
  const { reports, score } = readResult(world.folder, world.set);
  assert.deepEqual([reports.broken, reports.disturbed, score], [0, 3, null]);
  isBroken = false;
  await world.run();
  assert.equal(readResult(world.folder, world.set).reports.finished, 3);
  assert.equal(world.started.length, 6, 'each of them is done once more, not twice');
});

test('when no search finds anything, the measurement stops and says what it may be', async (t) => {
  let isRefused = true;
  const world = createWorld(useTempDir(t), { research: () => (isRefused ? { output: NOTHING } : undefined) });
  await assert.rejects(world.run(), /3 different questions in a row.*Perhaps the search engine refuses programs/s);
  assert.deepEqual(readResult(world.folder, world.set).foundNothing, []);
  isRefused = false;
  await world.run();
  const { reports, perQuestion } = readResult(world.folder, world.set);
  assert.equal(reports.finished, 3);
  // With the marks of the empty reports that were thrown away, both would have no points.
  assert.deepEqual(perQuestion.map(({ score }) => score), [1, 0.5]);
});

test('one question that can never be researched does not stop the others, and costs nothing at the next start',
  async (t) => {
    for (const never of [SILENT, NO_KEY]) {
      const world = createWorld(useTempDir(t), {
        plan: { runs: 3 }, research: (name) => (name.includes('bakery') ? never : undefined),
      });
      await world.run();
      assert.equal(world.started.length, 9 + 3, 'each report of it gets a second try');
      const result = readResult(world.folder, world.set);
      assert.deepEqual([result.reports.finished, result.reports.notMeasured, result.reports.missing], [6, 3, 0]);
      assert.deepEqual(result.perQuestion.map(({ id }) => id), ['lighthouse']);
      const text = resultText(result);
      assert.match(text, /3 reports could not be measured.*left out: bakery, run 1; bakery, run 2; bakery, run 3\. \w/);
      assert.match(text, /3 researches were thrown away and repeated/);
      await world.run();
      assert.equal(world.started.length, 12);
    }
  });

test('an outage in the second round stops it as well, and the reports stay open', async (t) => {
  // Good and bad take turns, so there are never three bad ones in a row; at the end only the bad ones are left.
  let isBroken = true;
  const world = createWorld(useTempDir(t), {
    plan: { runs: 2 },
    research: (name) => (isBroken && /lighthouse-1|ferry-1|bakery-2/.test(name) ? SILENT : undefined),
  });
  for (let start = 1; start <= 2; start += 1) {
    await assert.rejects(world.run(), /3 different questions in a row.*: Web search\. These.*asked again when you go/s);
    const { reports } = readResult(world.folder, world.set);
    assert.deepEqual([reports.finished, reports.disturbed, reports.notMeasured], [3, 3, 0], `start ${start}`);
  }
  isBroken = false;
  await world.run();
  const { reports } = readResult(world.folder, world.set);
  assert.deepEqual([reports.finished, reports.notMeasured], [6, 0]);
});

test('an unreliable bot is measured as unreliable: its own failures count, also many in a row', async (t) => {
  for (const code of ['E_LLM_INVALID_OUTPUT', 'E_LLM_EMPTY', undefined]) {
    const world = createWorld(useTempDir(t), {
      plan: { runs: 2 }, research: (name) => (name.includes('-1-') ? { problem: 'No usable plan.', code } : undefined),
    });
    await world.run();
    const { reports, score } = readResult(world.folder, world.set);
    assert.deepEqual([reports.broken, reports.finished, reports.repeated], [3, 3, 0]);
    assert.equal(score, 0.25);
    assert.equal(world.started.length, 6);
  }
});

test('a single research that finds nothing counts, and the result names it', async (t) => {
  const world = createWorld(useTempDir(t), {
    research: (name) => (name.includes('bakery') ? { output: NOTHING } : undefined),
  });
  await world.run();
  const result = readResult(world.folder, world.set);
  assert.equal(result.perQuestion.find(({ id }) => id === 'bakery')?.score, 0);
  assert.match(resultText(result), /No search on the web found anything for: bakery, run 1/);
});

test('a research whose sources were all silent is repeated once, then left out', async (t) => {
  const world = createWorld(useTempDir(t), {
    research: (name) => (name.includes('bakery') || name === 'measure-lighthouse-1-1' ? SILENT : undefined),
  });
  await world.run();
  assert.deepEqual(names(world.started),
    ['lighthouse-1-1', 'bakery-1-1', 'ferry-1-1', 'lighthouse-1-2', 'bakery-1-2']);
  const result = readResult(world.folder, world.set);
  assert.deepEqual([result.reports.finished, result.reports.notMeasured, result.reports.repeated], [2, 1, 2]);
  assert.deepEqual(result.perQuestion.map(({ id }) => id), ['lighthouse']);
  assert.match(resultText(result), /1 report could not be measured.*No source on the web answered: Web search\.\n/);
});

test("without today's right answer a question is left out, and tried once more", async (t) => {
  const world = createWorld(useTempDir(t));
  let asked = 0;
  world.world.readLiveValues = async ({ id }) => {
    if (id !== 'bakery') return null;
    asked += 1;
    throw new Error('no connection');
  };
  await world.run();
  assert.equal(asked, 2);
  assert.equal(readResult(world.folder, world.set).reports.notMeasured, 1);
  await world.run();
  assert.equal(asked, 2, 'not again at every start');
});

test('questions that are kept back are never named, only counted', async (t) => {
  for (const [research, expected] of /** @type {Array<[any, RegExp]>} */ ([
    [SILENT, /could not be measured.*: bakery, run 1; 1 report about the questions that are kept back\./],
    [{ output: NOTHING }, /found anything for: bakery, run 1; 1 report about the questions that are kept back\./],
    [{ output: { ...NOTHING, foundNothing: false, pages: { 'https://quiz.example/': QUIZ } } },
      /held the question itself.*: bakery, run 1; 1 report about the questions that are kept back\./],
  ])) {
    const world = createWorld(useTempDir(t), {
      research: (name) => (/bakery|ferry/.test(name) ? research : undefined),
    });
    await world.run();
    const { side: _side, ...shown } = readResult(world.folder, world.set);
    assert.match(resultText(readResult(world.folder, world.set)), expected);
    assert.ok(!JSON.stringify(shown).includes('ferry'));
  }
});

test('without a judge only hard values are counted, and the result says so', async (t) => {
  const world = createWorld(useTempDir(t), { plan: { judges: [] } });
  await world.run();
  assert.equal(world.model.asked, 0);
  const result = readResult(world.folder, world.set);
  assert.equal(result.markedBy, 'values');
  assert.equal(result.right, null);
  // 41 and 1873 are there, 900 is missing, 50 is there.
  assert.equal(Math.round((result.score ?? 0) * 100), 67);
  assert.match(resultText(result), /No judge was used/);
  assert.equal(decisionsToCheck(world.folder, world.set), '');
});

test('a report without marks is not counted as bad, and is marked at the next start', async (t) => {
  const world = createWorld(useTempDir(t));
  const { askJudge } = world.world;
  const vague = { complete: async () => ({ text: 'I like it.', model: 'made-up' }) };
  world.world.askJudge = () => /** @type {any} */ (vague);
  await world.run();
  assert.equal(readResult(world.folder, world.set).reports.withoutMarks, 3);
  assert.equal(readResult(world.folder, world.set).score, null);
  world.world.askJudge = askJudge;
  await world.run();
  assert.equal(readResult(world.folder, world.set).reports.withoutMarks, 0);
  assert.equal(world.started.length, 3);
});

test('when the judge has no calls left, the measurement waits and goes on by itself', async (t) => {
  const world = createWorld(useTempDir(t));
  const { askJudge } = world.world;
  const retryAt = world.clock.now() + 9 * 60 * 60_000;
  let isUsedUp = true;
  world.world.askJudge = (name) => /** @type {any} */ ({
    async complete(/** @type {any} */ request) {
      if (!isUsedUp) return askJudge(name).complete(request);
      isUsedUp = false;
      throw new LlmUnavailableError('The daily limit is reached.', { retryAt });
    },
  });
  await world.run();
  assert.deepEqual(world.waits, ['The daily limit is reached.']);
  assert.ok(world.clock.now() >= retryAt);
  assert.equal(readResult(world.folder, world.set).reports.withoutMarks, 0);
});

test('two judges: what they do not agree on is shown to a person, and a fact counts as missing', async (t) => {
  const world = createWorld(useTempDir(t), { plan: { judges: ['made/up', 'other/no'] } });
  const { askJudge } = world.world;
  const no = createWorld(useTempDir(t), { judge: alwaysNo }).world.askJudge('other/no');
  world.world.askJudge = (name) => (name === 'other/no' ? no : askJudge(name));
  await world.run();
  const result = readResult(world.folder, world.set);
  assert.equal(result.score, 0);
  assert.equal(result.disputed, 4);
  const list = decisionsToCheck(world.folder, world.set);
  assert.match(list, /made\/up: yes, because of "The lighthouse is 41 metres high"\n {2}- other\/no: no/);
  assert.ok(!list.includes('ferry'), 'the questions that are kept back are not shown');
  assert.equal(decisionsToCheck(world.folder, world.set), list, 'the same ten each time');
});

test('two judges: a disputed mistake costs half and is shown to a person', async (t) => {
  const world = createWorld(useTempDir(t), { plan: { judges: ['made/up', 'other/strict'] } });
  const { askJudge } = world.world;
  const strict = createWorld(useTempDir(t), {
    judge: (id, report) => (id === 'w1' && report.includes('41 metres')
      ? { yes: true, quote: 'The pilots of the island built it' } : perfectJudge(id, report)),
  }).world.askJudge('other/strict');
  world.world.askJudge = (name) => (name === 'other/strict' ? strict : askJudge(name));
  await world.run();
  const result = readResult(world.folder, world.set);
  assert.equal(result.perQuestion.find(({ id }) => id === 'lighthouse')?.score, 0.75);
  assert.equal(result.right?.good, 0);
  const [, disputes] = decisionsToCheck(world.folder, world.set).split('## Where the judges do not agree');
  assert.match(disputes, /lighthouse, run 1, w1.*\n.*The king of the country paid for it/);
});
