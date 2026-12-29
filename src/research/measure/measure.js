// @ts-check
/**
 * One measurement: every question, every run, every judge. What is there already is not done again, so this is also
 * how a stopped measurement goes on.
 */
import {
  CancelledError, LlmError, LlmUnavailableError, errorMessage, rethrowIfControl,
} from '../../core/errors.js';
import { waitUntil } from './bot.js';
import { calibrateJudge } from './calibrate.js';
import { checkByCode } from './code-checks.js';
import { judgeReport } from './judge.js';
import { asDisturbed, giveUp, isOutage, isUseless, rowAtStart } from './outage.js';
import { withLiveValues } from './questions.js';
import { SIZES } from '../deep/shapes.js';

/**
 * @typedef {import('./bot.js').Patience} Patience
 * @typedef {import('./calibrate.js').Calibration} Calibration
 * @typedef {import('./code-checks.js').Handover} Handover
 * @typedef {import('./folder.js').Folder} Folder
 * @typedef {import('./folder.js').Pending} Pending
 * @typedef {import('./folder.js').Plan} Plan
 * @typedef {import('./folder.js').RunRecord} RunRecord
 * @typedef {import('./folder.js').Task} Task
 * @typedef {import('./questions.js').LiveValues} LiveValues
 * @typedef {import('./questions.js').Question} Question
 * @typedef {import('./questions.js').QuestionSet} QuestionSet
 * @typedef {import('../../types.js').Clock} Clock
 * @typedef {import('../../types.js').LlmRouter} LlmRouter
 *
 * @typedef {object} World everything outside of the measurement; tests put something else here
 * @property {Clock} clock
 * @property {(task: { question: string, name: string }) => string} startResearch gives the id of the run
 * @property {(runId: string, patience: Patience) => Promise<import('./bot.js').Ending>} finishResearch
 * @property {(question: Question, signal?: AbortSignal) => Promise<LiveValues | null>} readLiveValues
 * @property {(judge: string) => LlmRouter} askJudge
 *
 * @typedef {object} Progress
 * @property {(text: string) => void} say
 * @property {(until: number, why?: string) => void} onWait
 */

/** Problems of the models and of the setup. Others are the bot's own, and count, or an unreliable bot looks good. */
const FROM_OUTSIDE = [
  'E_CONFIG', 'E_LLM_AUTH', 'E_LLM_MODEL_GONE', 'E_LLM_NETWORK', 'E_LLM_QUOTA', 'E_LLM_RATE_LIMIT', 'E_LLM_SERVER',
  'E_LLM_TIMEOUT', 'E_LLM_UNAVAILABLE',
];

/** @param {QuestionSet} set @param {Pick<Plan, 'kind'>} plan @returns {Question[]} */
export const questionsFor = ({ questions }, { kind }) => (
  kind === 'smoke' ? questions.filter(({ smoke }) => smoke) : questions);

/**
 * All questions once, then all questions again: when a measurement stops early, every question has about as many runs.
 * @param {QuestionSet} set
 * @param {Pick<Plan, 'kind' | 'runs'>} plan
 * @returns {Task[]}
 */
export const tasksFor = (set, plan) => Array.from({ length: plan.runs }, (_, i) => i + 1)
  .flatMap((run) => questionsFor(set, plan).map((question) => ({ question, run })));

/**
 * At most so many calls of a model. A judge needs one call per report, and a second one when its answer is not usable.
 * @param {QuestionSet} set
 * @param {Pick<Plan, 'kind' | 'runs' | 'size' | 'judges'>} plan
 * @param {Pick<Folder, 'report' | 'judgement' | 'calibration'>} [folder] what is done there is not counted
 */
export function countCalls(set, plan, folder) {
  const tasks = tasksFor(set, plan);
  /** @param {Task} task */
  const stateOf = (task) => folder?.report(task)?.state ?? 'disturbed';
  const open = tasks.filter((task) => stateOf(task) === 'disturbed');
  const research = open.length * SIZES[plan.size].calls;
  let judging = 0;
  let calibration = 0;
  for (const judge of plan.judges) {
    const withoutMarks = tasks.filter((task) => stateOf(task) === 'finished' && !folder?.judgement(judge, task));
    judging += open.length + withoutMarks.length;
    const { result = null, done = {} } = folder?.calibration(judge) ?? {};
    calibration += result ? 0 : set.calibration.reports.length - Object.keys(done).length;
  }
  return { reports: open.length, research, judging, calibration, total: research + judging + calibration };
}

/**
 * @param {Folder} folder
 * @param {QuestionSet} set
 * @param {World} world
 * @param {{ signal?: AbortSignal, progress: Progress }} options
 * @returns {Promise<void>} throws CancelledError when it was stopped; everything that was done is kept
 */
export async function runMeasurement(folder, set, world, { signal, progress }) {
  const plan = folder.plan();
  const tasks = tasksFor(set, plan);
  /** @type {number[]} how long each report of this start took */
  const times = [];
  await dropOldPending(folder, tasks);
  let row = await rowAtStart(folder, tasks);
  // The web fails for a moment more often than for a day, so a disturbed research gets one more chance at the end. It
  // is the last one: otherwise a question whose source is closed would cost a research at every start, for ever.
  for (const isLastChance of [false, true]) {
    for (const task of isLastChance ? oldestFirst(folder, tasks) : tasks) {
      const i = tasks.indexOf(task);
      const label = `Report ${i + 1} of ${tasks.length}`;
      const known = folder.report(task);
      if (!known || (isLastChance && known.state === 'disturbed')) {
        const left = tasks.slice(i).filter((one) => !folder.report(one)).length;
        const toGo = left > 0 && times.length > 0 ? ` About ${inWords(median(times) * left)} to go.` : '';
        const startedAt = world.clock.now();
        const record = await oneReport(folder, task, world, { label, toGo, isLastChance, signal, progress });
        times.push(world.clock.now() - startedAt);
        row = isUseless(record) ? [...row, task] : [];
        // Also at the last chance: otherwise an outage at the end would use up all of them.
        if (isOutage(row)) await giveUp(folder, row);
      }
      await markReport(folder, task, world, { label, plan, signal, progress });
    }
  }
}

/**
 * After an outage one failure is enough to stop again. If the same question came first each time, one whose source is
 * closed for good would stop every start before the others get their turn.
 * @param {Folder} folder
 * @param {Task[]} tasks
 */
function oldestFirst(folder, tasks) {
  const endedAt = new Map(tasks.map((task) => [task, folder.report(task)?.endedAt ?? 0]));
  return tasks.toSorted((a, b) => Number(endedAt.get(a)) - Number(endedAt.get(b)));
}

/** @param {Folder} folder @param {Task} task @returns {number} of its next research */
const attemptOf = (folder, task) => (folder.report(task)?.attempt ?? 0) + 1;

/** @param {Folder} folder @param {Pending | null} pending @param {Task} task */
const isFor = (folder, pending, task) => pending?.question === task.question.id && pending.run === task.run
  && pending.attempt === attemptOf(folder, task);

/**
 * After a crash the note about a research can still be there although its report is saved. Taken for the second try, it
 * would only bring the same result again.
 * @param {Folder} folder
 * @param {Task[]} tasks
 */
async function dropOldPending(folder, tasks) {
  const pending = folder.pending();
  if (pending && !tasks.some((task) => isFor(folder, pending, task))) await folder.savePending(null);
}

/** One long wait for a model must not make the whole rest look long. @param {number[]} values */
const median = (values) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

const MINUTE_MS = 60_000;

/** @param {number} ms @returns {string} no more exact than it is known */
function inWords(ms) {
  const minutes = Math.max(1, Math.round(ms / MINUTE_MS));
  return minutes < 90 ? `${minutes} min` : `${Math.round(minutes / 60)} hours`;
}

/**
 * @param {Folder} folder
 * @param {Task} task
 * @param {World} world
 * @param {{ label: string, toGo: string, isLastChance: boolean, signal?: AbortSignal, progress: Progress }} options
 * @returns {Promise<RunRecord>}
 */
async function oneReport(folder, task, world, options) {
  const { label, toGo, isLastChance, signal, progress } = options;
  const { question, run } = task;
  const attempt = attemptOf(folder, task);
  let pending = folder.pending();
  if (!isFor(folder, pending, task)) pending = null;
  const isFromBefore = pending !== null;
  progress.say(`${label}: ${pending ? 'goes on' : 'research'}${attempt > 1 ? `, try ${attempt}` : ''} ...${toGo}`);
  if (!pending) {
    const startedAt = world.clock.now();
    /** @type {LiveValues | null} */
    let live;
    try {
      live = await world.readLiveValues(question, signal);
    } catch (err) {
      rethrowIfControl(err);
      signal?.throwIfAborted();
      /** @type {RunRecord} */
      const record = {
        question: question.id, run, attempt, state: isLastChance ? 'not measured' : 'disturbed', live: null,
        output: null, checks: null,
        why: asSentence(`Today's right answer could not be read: ${errorMessage(err)}`),
        startedAt, endedAt: world.clock.now(),
      };
      await folder.saveReport(task, record, {});
      progress.say(`${label}: ${sayState(record)}`);
      return record;
    }
    const name = `measure-${question.id}-${run}-${attempt}`;
    const runId = world.startResearch({ question: question.question, name });
    pending = { question: question.id, run, attempt, runId, live, startedAt };
    await folder.savePending(pending);
  }
  const { runId, live, startedAt } = pending;
  const beganAt = world.clock.now();
  let toldAt = beganAt;
  const result = await world.finishResearch(runId, {
    signal, onWait: progress.onWait,
    // A research takes minutes. Without a word in between it looks as if the program hangs.
    onStep(percent) {
      const now = world.clock.now();
      if (now - toldAt < MINUTE_MS) return;
      toldAt = now;
      progress.say(`${label}: about ${percent}% done after ${inWords(now - beganAt)}`);
    },
  });
  if ('problem' in result && signal?.aborted) {
    // Perhaps it only failed because it was stopped, so it must not count. The next start asks the question again.
    await folder.savePending(null);
    throw new CancelledError('The measurement was stopped.');
  }
  let record = recordOf(task, pending, result, { startedAt, endedAt: world.clock.now() });
  // Perhaps the web was gone before the stop, and only the note about it is read now. So it gets another try as well.
  const isOld = isFromBefore && isUseless(record);
  if (isOld) record = asDisturbed(record);
  else if (isLastChance && record.state === 'disturbed') record.state = 'not measured';
  folder.removeJudgements(task);
  await folder.saveReport(task, record, 'output' in result ? result.output.pages : {});
  await folder.savePending(null);
  if (isOld && isLastChance) return oneReport(folder, task, world, options);
  progress.say(`${label}: ${sayState(record)}`);
  return record;
}

/**
 * @param {Task} task
 * @param {Pending} pending
 * @param {import('./bot.js').Ending} result
 * @param {{ startedAt: number, endedAt: number }} times
 * @returns {RunRecord}
 */
function recordOf({ question, run }, { attempt, live }, result, times) {
  const common = { question: question.id, run, attempt, live, ...times };
  if ('problem' in result) {
    const state = FROM_OUTSIDE.includes(result.code ?? '') ? 'disturbed' : 'broken';
    return { ...common, state, why: asSentence(result.problem), output: null, checks: null };
  }
  const { pages: _pages, ...output } = result.output;
  const isDisturbed = output.disturbed === true;
  return {
    ...common, output, checks: checkByCode(result.output, question.question),
    state: isDisturbed ? 'disturbed' : 'finished',
    why: isDisturbed ? `No source on the web answered: ${(output.silentSources ?? []).join(', ')}.` : '',
  };
}

/** Other sentences follow it. @param {string} text */
const asSentence = (text) => (/[.!?]["')]?\s*$/.test(text) ? text.trim() : `${text.trim()}.`);

/** @param {RunRecord} record */
function sayState({ state, why, output, checks, startedAt, endedAt }) {
  if (state === 'broken') return `no report came out. ${why}`;
  if (state === 'disturbed') return `says nothing about the bot, so it is tried once more later. ${why}`;
  if (state === 'not measured') return `could not be measured. ${why}`;
  const { good, of } = checks?.quotesReal ?? { good: 0, of: 0 };
  return `done in ${inWords(endedAt - startedAt)} with ${output?.calls} model calls, `
    + `${good} of ${of} quotations are real`;
}

/**
 * @param {Folder} folder
 * @param {Task} task
 * @param {World} world
 * @param {{ label: string, plan: Plan, signal?: AbortSignal, progress: Progress }} options
 */
async function markReport(folder, task, world, { label, plan, signal, progress }) {
  const record = folder.report(task);
  if (record?.state !== 'finished' || !record.output) return;
  const { report } = record.output;
  const question = withLiveValues(task.question, record.live);
  for (const judge of plan.judges) {
    if (folder.judgement(judge, task)) continue;
    try {
      const judgement = await patiently(() => judgeReport(world.askJudge(judge), question, report, { signal }), {
        clock: world.clock, signal, onWait: progress.onWait,
      });
      await folder.saveJudgement(judge, task, judgement);
    } catch (err) {
      rethrowIfControl(err);
      if (!(err instanceof LlmError)) throw err;
      progress.say(`${label}: no marks from ${judge}. ${errorMessage(err)}`);
    }
  }
}

/**
 * May this judge be used? A calibration that was stopped goes on; one that is finished counts for this measurement.
 * @param {Folder} folder
 * @param {QuestionSet} set
 * @param {string} judge
 * @param {Pick<World, 'askJudge' | 'clock'>} world
 * @param {{ signal?: AbortSignal, progress: Progress }} options
 * @returns {Promise<{ result: Calibration, isNew: boolean }>}
 */
export async function calibrateFor(folder, set, judge, world, { signal, progress }) {
  const { done, result: known } = folder.calibration(judge);
  if (known) return { result: known, isNew: false };
  const result = await patiently(() => calibrateJudge(world.askJudge(judge), set, {
    signal, done,
    async onReport(name, judgement) {
      done[name] = judgement;
      await folder.saveCalibration(judge, { done, result: null });
      progress.say(`${judge}: ${Object.keys(done).length} of ${set.calibration.reports.length} test reports marked`);
    },
  }), { clock: world.clock, signal, onWait: progress.onWait });
  await folder.saveCalibration(judge, { done, result });
  return { result, isNew: true };
}

/**
 * Free models have daily limits: when they are used up, this waits and asks again.
 * @template T
 * @param {() => Promise<T>} work
 * @param {Patience & { clock: Clock }} options
 * @returns {Promise<T>}
 */
async function patiently(work, { clock, signal, onWait }) {
  for (;;) {
    try {
      return await work();
    } catch (err) {
      if (!(err instanceof LlmUnavailableError)) throw err;
      const at = Number(err.retryAt ?? 0);
      const until = at > clock.now() ? at : clock.now() + 60_000;
      await waitUntil(until, clock, { signal, onWait, why: errorMessage(err) });
    }
  }
}
