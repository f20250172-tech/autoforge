// @ts-check
/** A bot, a web and judges that do what a test says, so that a whole measurement takes milliseconds. */
import path from 'node:path';
import { createFakeClock } from '../../../../src/core/clock.js';
import { CancelledError } from '../../../../src/core/errors.js';
import { openFolder } from '../../../../src/research/measure/folder.js';
import { runMeasurement } from '../../../../src/research/measure/measure.js';
import { goodRun, makeSet, modelOf, perfectJudge } from './made-up.js';

/** @typedef {import('../../../../src/research/measure/folder.js').Plan} Plan */

/** What the bot writes about a question, by its number. */
const ANSWERS = [
  goodRun(),
  goodRun({
    report: 'On Fridays the bakery sells a rye bread with plums. How heavy it is could not be found.', citations: [],
  }),
  goodRun({ report: 'The ferry takes 50 minutes and leaves twice a day.', citations: [] }),
];

/**
 * @param {string} dir
 * @param {{ plan?: Partial<Plan>, judge?: import('./made-up.js').Judge,
 *   research?: (name: string, attempt: number, patience: import('../../../../src/research/measure/bot.js').Patience)
 *     => any }} [options] `research`: what a research ends with, by the name of its collection; undefined for a good
 *   report
 */
export function createWorld(dir, { plan, judge = perfectJudge, research = () => undefined } = {}) {
  const set = makeSet();
  const folder = openFolder(path.join(dir, 'measurement'));
  const clock = createFakeClock(Date.UTC(2031, 4, 2, 9));
  const model = modelOf(judge);
  /** @type {string[]} */
  const started = [];
  /** @type {string[]} */
  const said = [];
  /** @type {Array<string | undefined>} */
  const waits = [];
  /** @type {import('../../../../src/research/measure/measure.js').World} */
  const world = {
    clock,
    startResearch({ question, name }) {
      started.push(name);
      return `${name}|${question}`;
    },
    async finishResearch(runId, patience) {
      if (patience.signal?.aborted) throw new CancelledError('stopped');
      clock.advance(60_000);
      const [name, question] = runId.split('|');
      const result = await research(name, started.length, patience);
      if (result) return result;
      return { output: structuredClone(ANSWERS[set.questions.findIndex((one) => one.question === question)]) };
    },
    readLiveValues: async () => null,
    askJudge: () => model,
  };
  return {
    set, folder, clock, model, started, said, waits, world,
    /** @param {AbortSignal} [signal] */
    async run(signal) {
      if (!plan || !folderHasPlan()) {
        await folder.savePlan({
          createdAt: clock.now(), kind: 'all', runs: 1, size: 'small', judges: ['made/up'], set: set.fingerprint,
          bot: { version: '1.0.0', code: 'abc', tools: [], models: [] }, ...plan,
        });
      }
      await runMeasurement(folder, set, world, {
        signal,
        progress: {
          say: (text) => said.push(text),
          onWait(until, why) {
            waits.push(why);
            clock.set(until);
          },
        },
      });
    },
  };

  function folderHasPlan() {
    try {
      return Boolean(folder.plan());
    } catch {
      return false;
    }
  }
}
