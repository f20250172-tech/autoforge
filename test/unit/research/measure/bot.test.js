// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createFakeClock } from '../../../../src/core/clock.js';
import { createEventBus } from '../../../../src/core/events.js';
import { createSettingsStore } from '../../../../src/core/settings.js';
import { describeBot, describeMeasuring, finishResearch } from '../../../../src/research/measure/bot.js';
import { createTestDb } from '../../../helpers/db.js';
import { useTempDir } from '../../../helpers/tmp.js';

/** A repository with one small file at each of these places. @param {import('node:test').TestContext} t */
function useRepository(t) {
  const root = useTempDir(t);
  const db = createTestDb();
  t.after(() => db.close());
  /** @param {string} file @param {string} text */
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  for (const file of ['src/research/deep/read.js', 'src/research/measure/judge.js', 'src/llm/router.js',
    'src/core/util.js', 'src/server/routes.js']) write(file, 'export const a = 1;\nexport const b = 2;\n');
  const services = /** @type {any} */ ({
    paths: { root }, settings: createSettingsStore(db), capabilities: { list: () => [] },
  });
  return { write, both: () => ({ bot: describeBot(services, '1.0.0').code, measuring: describeMeasuring(services) }) };
}

test('a change of the bot and a change of the measuring are two different things, and both are noticed', (t) => {
  const { write, both } = useRepository(t);
  const before = both();
  const OTHER = 'export const a = 1;\nexport const b = 3;\n';
  // The router decides how often a model is asked again, so it belongs to what is measured.
  for (const file of ['src/research/deep/read.js', 'src/llm/router.js', 'src/core/util.js']) {
    const last = both();
    write(file, OTHER);
    assert.notEqual(both().bot, last.bot, file);
    assert.equal(both().measuring, before.measuring, file);
  }
  const last = both();
  write('src/research/measure/judge.js', OTHER);
  assert.notEqual(both().measuring, last.measuring);
  assert.equal(both().bot, last.bot, 'a new prompt for the judge makes no other bot');
});

test('what does not touch the research changes neither, nor do the line ends of another system', (t) => {
  const { write, both } = useRepository(t);
  const before = both();
  write('src/server/routes.js', 'export const other = 1;\n');
  write('src/research/measure/judge.js', 'export const a = 1;\r\nexport const b = 2;\r\n');
  write('src/research/measure/questions.packed', 'the questions have a fingerprint of their own');
  assert.deepEqual(both(), before);
});

test('it is told how far a research is, without a word of what it does', async () => {
  const bus = createEventBus();
  /** @type {unknown[]} */
  const told = [];
  const tell = (/** @type {string} */ runId, /** @type {object} */ progress) => (
    bus.emit('run.progress', { runId, progress }));
  const engine = {
    async runToCompletion() {
      tell('run_1', { phase: 'Searching 1 of 3: a secret' });
      tell('run_other', { phase: 'Reading', percent: 10 });
      tell('run_1', { phase: 'Searching 2 of 3: a secret', percent: 20 });
      return { status: 'failed', error: { message: 'No plan.' } };
    },
  };
  const services = /** @type {any} */ ({ engine, bus, clock: createFakeClock() });
  assert.deepEqual(await finishResearch(services, 'run_1', { onStep: (...all) => told.push(...all) }),
    { problem: 'No plan.', code: undefined });
  assert.deepEqual(told, [20]);
  tell('run_1', { phase: 'Reading', percent: 30 });
  assert.deepEqual(told, [20], 'nobody listens any more');
});
