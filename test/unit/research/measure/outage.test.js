// @ts-check
/** A stop or a crash at a bad moment must not change what comes out. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { isCancelled } from '../../../../src/core/errors.js';
import { resultText } from '../../../../src/research/measure/result-text.js';
import { readResult } from '../../../../src/research/measure/result.js';
import { useTempDir } from '../../../helpers/tmp.js';
import { createWorld } from './made-up-world.js';

const EMPTY = {
  output: { report: 'We found nothing.', citations: [], pages: {}, calls: 3, model: 'writer', foundNothing: true },
};
const { foundNothing: _, ...EMPTY_REPORT } = EMPTY.output;
/** The search had results, but no page could be opened. */
const NO_PAGE = { output: { ...EMPTY_REPORT, openedNothing: true } };
const NO_WEB = { problem: 'fetch failed', code: 'E_LLM_NETWORK' };

/** @param {ReturnType<typeof createWorld>} world */
const outcomeOf = ({ folder, set }) => {
  const { reports, side } = readResult(folder, set);
  const { finished, disturbed, missing, notMeasured: lost } = reports;
  return { finished, open: disturbed + missing, lost, ...side.scores };
};

/**
 * Runs a measurement that is stopped while it works on one report, and lets it go on.
 * @param {string} dir
 * @param {{ stopAt: string, brokenUntilStop?: any, always?: (name: string) => any, runs?: number }} options
 */
async function stopAndGoOn(dir, { stopAt, brokenUntilStop, always = () => undefined, runs = 1 }) {
  const stop = new AbortController();
  const world = createWorld(dir, {
    plan: { runs },
    research(name) {
      if (name === stopAt && !stop.signal.aborted) {
        stop.abort();
        throw new DOMException('stopped', 'AbortError');
      }
      return always(name) ?? (stop.signal.aborted ? undefined : brokenUntilStop);
    },
  });
  await assert.rejects(world.run(stop.signal), isCancelled);
  return world;
}

test('Ctrl+C in an outage: the reports from the outage are not counted', async (t) => {
  for (const [stopAt, brokenUntilStop] of /** @type {Array<[string, any]>} */ ([
    ['measure-bakery-1-1', EMPTY], ['measure-ferry-1-1', EMPTY], ['measure-ferry-1-1', NO_WEB],
  ])) {
    const world = await stopAndGoOn(useTempDir(t), { stopAt, brokenUntilStop });
    await world.run();
    const whole = createWorld(useTempDir(t));
    await whole.run();
    assert.deepEqual(outcomeOf(world), outcomeOf(whole));
    const done = world.started.length;
    await world.run();
    assert.equal(world.started.length, done, 'a finished measurement has nothing to do');
  }
});

test('a research that came to nothing before the stop is asked again, also at the last chance', async (t) => {
  for (const [stopAt, bad, last] of [
    ['measure-bakery-1-1', /bakery-1-1/, 'measure-bakery-1-2'],
    ['measure-bakery-1-2', /bakery-1-[12]/, 'measure-bakery-1-3'],
  ]) {
    const world = await stopAndGoOn(useTempDir(t), {
      stopAt: String(stopAt), always: (name) => (/** @type {RegExp} */ (bad).test(name) ? NO_WEB : undefined),
    });
    await world.run();
    assert.equal(world.started.at(-1), last);
    assert.deepEqual([outcomeOf(world).finished, world.folder.pending()], [3, null]);
  }
});

test('a stop does not start the count of failures again', async (t) => {
  const world = await stopAndGoOn(useTempDir(t), { stopAt: 'measure-ferry-1-1', always: () => EMPTY });
  await assert.rejects(world.run(), /3 different questions in a row/);
  assert.equal(world.started.length, 3, 'the ferry is the third one, and it was started before the stop');
  assert.deepEqual(outcomeOf(world), { finished: 0, open: 3, lost: 0 });
});

test('a report that is empty for its own reasons gets no points, with and without a stop behind it', async (t) => {
  const always = (/** @type {string} */ name) => (name.includes('lighthouse') ? EMPTY : undefined);
  const world = await stopAndGoOn(useTempDir(t), { stopAt: 'measure-bakery-1-1', always });
  await world.run();
  const whole = createWorld(useTempDir(t), { research: always });
  await whole.run();
  assert.deepEqual(outcomeOf(world), outcomeOf(whole));
  assert.deepEqual(outcomeOf(whole).lighthouse, [0]);
});

test('a crash just before the reports of an outage are put aside does not make them count', async (t) => {
  let isBroken = true;
  const world = createWorld(useTempDir(t), { research: () => (isBroken ? EMPTY : undefined) });
  const { saveRecord } = world.folder;
  world.folder.saveRecord = async () => { throw new Error('the power is gone'); };
  await assert.rejects(world.run(), /the power is gone/);
  assert.equal(outcomeOf(world).finished, 3);
  world.folder.saveRecord = saveRecord;
  isBroken = false;
  await world.run();
  assert.equal(world.started.length, 6);
  assert.deepEqual(outcomeOf(world).lighthouse, [1]);
});

test('a note about a research whose report is saved does not take away the second try', async (t) => {
  const world = createWorld(useTempDir(t), { research: (name) => (name === 'measure-ferry-1-1' ? NO_WEB : undefined) });
  const { savePending } = world.folder;
  world.folder.savePending = async (pending) => {
    if (!pending && world.folder.report({ question: world.set.questions[2], run: 1 })) throw new Error('crash');
    return savePending(pending);
  };
  await assert.rejects(world.run(), /crash/);
  assert.equal(world.folder.pending()?.question, 'ferry');
  world.folder.savePending = savePending;
  await world.run();
  assert.deepEqual([world.started.at(-1), outcomeOf(world).finished], ['measure-ferry-1-2', 3]);
  assert.equal(world.folder.pending(), null);
});

test('a note that nobody needs any more is removed', async (t) => {
  const world = createWorld(useTempDir(t));
  await world.run();
  await world.folder.savePending({
    question: 'ferry', run: 1, attempt: 1, runId: 'measure-ferry-1-1|x', live: null, startedAt: 0,
  });
  await world.run();
  assert.equal(world.folder.pending(), null);
  assert.equal(world.started.length, 3);
});

test('three questions in a row for which no page can be opened are an outage, and it says so', async (t) => {
  const world = createWorld(useTempDir(t), { research: () => NO_PAGE });
  await assert.rejects(world.run(), /3 different questions in a row.* No page could be opened, although/);
  assert.deepEqual(outcomeOf(world), { finished: 0, open: 3, lost: 0 });
});

test('a report without any page that could be opened is named in the result', async (t) => {
  const world = createWorld(useTempDir(t), { research: (name) => (name.includes('bakery') ? NO_PAGE : undefined) });
  await world.run();
  const result = readResult(world.folder, world.set);
  assert.deepEqual([result.reports.openedNothing, result.reports.foundNothing, result.openedNothing],
    [1, 0, ['bakery, run 1']]);
  assert.match(resultText(result), /^- No page could be opened for: bakery, run 1\. Perhaps the internet was gone/m);
});

/** @param {(name: string, started: number) => any} research a world with nine reports: three questions, three runs */
const nineReports = (/** @type {import('node:test').TestContext} */ t, research) => (
  createWorld(useTempDir(t), { plan: { runs: 3 }, research }));

test('whoever starts again while the outage goes on gets no report from it either', async (t) => {
  for (const bad of [EMPTY, NO_PAGE, NO_WEB]) {
    let isBroken = true;
    const world = nineReports(t, (_name, started) => (isBroken && started > 1 ? bad : undefined));
    await assert.rejects(world.run(), /3 different questions/);
    assert.equal(world.started.length, 4);
    for (const already of [4, 5]) {
      assert.deepEqual(outcomeOf(world), { finished: 1, open: 8, lost: 0, lighthouse: [1] });
      await assert.rejects(world.run(), /3 different questions/);
      assert.equal(world.started.length, already + 1, 'one more is enough to see that it goes on');
    }
    isBroken = false;
    await world.run();
    const whole = nineReports(t, () => undefined);
    await whole.run();
    assert.deepEqual(outcomeOf(world), outcomeOf(whole));
  }
});

test('one question that is closed for good does not stop every start after an outage', async (t) => {
  let isBroken = true;
  const world = createWorld(useTempDir(t), {
    research: (name) => (isBroken || name.includes('lighthouse') ? NO_WEB : undefined),
  });
  await assert.rejects(world.run(), /3 different questions/);
  isBroken = false;
  await assert.rejects(world.run(), /3 different questions/);
  await world.run();
  assert.deepEqual([outcomeOf(world).finished, outcomeOf(world).lost], [2, 1]);
});
