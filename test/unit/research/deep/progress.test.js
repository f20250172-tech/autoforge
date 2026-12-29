/** The numbers of a deep research that goes on, compared with what the finished run says. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SIZES } from '../../../../src/research/deep/shapes.js';
import { progressOf } from '../../../../src/research/deep/progress.js';
import { COPIES, FALSE_PREMISE, LIST, PLANTED, TIDES, VIADUCT, WITHDRAWN, tideTools } from './stories.js';
import { createWorld } from './world.js';

const nothing = { pagesRead: 0, points: null, calls: { used: 0, most: 40 } };

test('progress: before the first step nothing is claimed', () => {
  assert.deepEqual(progressOf([]), nothing);
  assert.equal(progressOf([], 'large').calls.most, SIZES.large.calls);
  // A step that goes on or that failed says nothing.
  const step = { key: 'deep:plan', attempt: 1, startedAt: 0, finishedAt: null, runId: 'r', error: null, result: null };
  assert.deepEqual(progressOf([{ ...step, status: 'running' }, { ...step, status: 'failed' }]), nothing);
});

for (const [name, story] of Object.entries({ VIADUCT, LIST, COPIES, FALSE_PREMISE, PLANTED, WITHDRAWN, TIDES })) {
  test(`progress: it only grows, and at the end it is what the report says (${name})`, async (t) => {
    // Only there several pages are read in one call.
    const world = createWorld(t, story, story === TIDES ? { tools: tideTools() } : {});
    const seen = [];
    const id = world.create();
    world.bus.on('run.progress', () => seen.push(progressOf(world.engine.listSteps(id))));
    const { output } = await world.engine.runToCompletion(id);
    const last = progressOf(world.engine.listSteps(id));
    const [, read] = /\*\*(?:Pages|Seiten):\*\* (\d+) (?:read|gelesen)/.exec(output.answerMd);
    assert.equal(last.pagesRead, Number(read));
    assert.equal(last.points.asked, output.report.points.length);
    assert.ok(last.points.found >= output.report.points.filter(({ state }) => state !== 'empty').length);
    assert.deepEqual(last.calls, { used: output.report.modelCalls, most: 40 });
    const numbers = [...seen, last].map(({ pagesRead, calls }) => [pagesRead, calls.used]);
    for (const i of [0, 1]) {
      const column = numbers.map((row) => row[i]);
      assert.deepEqual(column, column.toSorted((a, b) => a - b));
    }
    assert.deepEqual(seen[0], nothing);
  });
}
