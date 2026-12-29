// @ts-check
/** forge research measure: is the deep research any good, and did a change make it better? */
import fs from 'node:fs';
import path from 'node:path';
import { UsageError } from '../../cli/args.js';
import { readVersion } from '../../cli/context.js';
import { ConfigError, ConflictError, isCancelled } from '../../core/errors.js';
import { getSetting } from '../../core/settings.js';
import { formatDuration } from '../../core/util.js';
import { describeBot, describeMeasuring, finishResearch, startResearch } from './bot.js';
import { compareFolders } from './compare-folders.js';
import { isFree, isMeasurement, makeOwnFolder, openFolder } from './folder.js';
import { openMeasuringHome } from './home.js';
import { createJudgeRouters, parseJudge } from './judge-model.js';
import { calibrateFor, countCalls, runMeasurement } from './measure.js';
import { readLiveValues, readQuestionSet } from './questions.js';
import { decisionsToCheck, readResult } from './result.js';
import {
  calibrationText, comparisonText, exactVersions, isMeasured, lacksAllMarks, resultText,
} from './result-text.js';

/**
 * @typedef {import('../../cli/context.js').Command} Command
 * @typedef {import('../../cli/context.js').CommandContext} CommandContext
 * @typedef {import('./folder.js').Folder} Folder
 * @typedef {import('./folder.js').Plan} Plan
 * @typedef {import('./measure.js').World} World
 * @typedef {import('./questions.js').QuestionSet} QuestionSet
 */

const SMOKE_RUNS = 1;
const ALL_RUNS = 3;
const SIZE = 'medium';

/**
 * @typedef {object} Parts other ones are used by tests
 * @property {() => QuestionSet} readSet
 * @property {(app: import('../../app.js').App, folder: Folder) => World} worldOf
 */

/** @param {Partial<Parts>} [parts] @returns {Command} */
export const createMeasureCommand = ({ readSet = readQuestionSet, worldOf = realWorld } = {}) => ({
  name: 'research measure',
  summary: 'Measure how good the deep research is, or compare two versions of it',
  details: 'Asks questions with known answers and checks the reports. This takes many model calls: look at --plan '
    + 'first, and begin with --smoke. A measurement that was stopped goes on with --folder. It works in a data '
    + 'directory of its own. Yours only gets its model calls, because they count for your daily limits. More about '
    + 'it: docs/MEASURING.md',
  positionals: [{ name: 'before' }, { name: 'after' }],
  flags: {
    smoke: { type: 'boolean', help: 'six questions, once: did something break?' },
    all: { type: 'boolean', help: 'all questions, several times' },
    runs: { type: 'integer', min: 1, max: 10, value: 'n', help: `with --all: how often each (default ${ALL_RUNS})` },
    size: {
      type: 'string', choices: ['small', 'medium', 'large'], value: 'size',
      help: `size of a research (default ${SIZE})`,
    },
    judge: {
      type: 'string', value: 'provider/model',
      help: 'model that reads the reports; two, with a comma between them, are better. It is tested first. Alone: only '
        + 'test it',
    },
    folder: { type: 'string', value: 'dir', help: 'where to keep everything, or a stopped measurement to go on with' },
    plan: { type: 'boolean', help: 'only show how many model calls it needs' },
    compare: { type: 'boolean', help: 'compare two measurements: give the folders of the older and the newer version' },
  },
  examples: [
    'research measure --all --plan',
    'research measure --judge gemini/gemini-flash-lite-latest',
    'research measure --smoke',
    'research measure --compare data/measurements/2031-02-01-0900 data/measurements/2031-02-01-0905',
  ],
  async run(ctx) {
    checkUse(ctx);
    const set = readSet();
    if (ctx.flags.compare) return compare(ctx, set);
    if (ctx.flags.plan) return showPlan(ctx, set);
    return measure(ctx, set, worldOf);
  },
});

export const measureCommand = createMeasureCommand();

/** @param {CommandContext} ctx */
function checkUse({ flags, args }) {
  const { smoke, all, runs, judge, folder, plan, compare: isComparison } = flags;
  if (isComparison) {
    if (!args.before || !args.after) throw new UsageError('--compare needs two folders: the older and the newer one.');
    if (smoke || all || judge || folder || plan) throw new UsageError('--compare stands alone, with two folders.');
    return;
  }
  if (args.before) throw new UsageError(`Unexpected argument "${args.before.slice(0, 60)}". Folders need --compare.`);
  if (!smoke && !all && !judge && !folder && !plan) {
    throw new UsageError('Say what to measure: --smoke, --all, --judge <provider/model> or --compare <dir> <dir>.');
  }
  if (smoke && all) throw new UsageError('Use either --smoke or --all.');
  if (runs !== undefined && !all) {
    throw new UsageError('--runs belongs to --all. The short test asks each question once.');
  }
  judgesIn(judge);
}

/** @param {string | undefined} text @returns {string[]} */
function judgesIn(text) {
  const judges = [...new Set((text ?? '').split(',').map((name) => name.trim()).filter((name) => name !== ''))];
  for (const judge of judges) parseJudge(judge);
  return judges;
}

/* ───────────── what it costs ───────────── */

/** @param {CommandContext} ctx @param {QuestionSet} set @returns {number} */
function showPlan(ctx, set) {
  const { smoke, all, runs = ALL_RUNS, size = SIZE, folder: given } = ctx.flags;
  const judges = judgesIn(ctx.flags.judge);
  /** @type {Array<Pick<Plan, 'kind' | 'runs' | 'size' | 'judges'>>} */
  const plans = [];
  const folder = given ? openFolder(path.resolve(ctx.cwd, given)) : undefined;
  if (folder) plans.push(folder.plan());
  if (smoke || (!all && !given)) plans.push({ kind: 'smoke', runs: SMOKE_RUNS, size, judges });
  if (all || (!smoke && !given)) plans.push({ kind: 'all', runs, size, judges });
  const rows = plans.map((plan, i) => ({ ...plan, ...countCalls(set, plan, i === 0 ? folder : undefined) }));
  if (ctx.out.json({ plans: rows })) return 0;
  ctx.out.table([
    { title: 'MEASUREMENT', value: ({ kind }) => (kind === 'smoke' ? 'short test' : 'all questions') },
    { title: 'REPORTS', value: ({ reports }) => reports },
    { title: 'RESEARCH', value: ({ research }) => research },
    { title: 'JUDGES', value: ({ judging }) => judging },
    { title: 'TEST OF THE JUDGES', value: ({ calibration }) => calibration },
    { title: 'CALLS UP TO', value: ({ total }) => total },
  ], rows);
  ctx.out.info(`${FEWER_OR_MORE} A comparison of two versions needs this twice.`);
  if (folder) ctx.out.info('This is what the measurement in the folder still needs, without what is done.');
  if (plans.some(({ judges: names }) => names.length === 0)) {
    ctx.out.info('Without --judge only facts with a hard value are counted. Each judge adds one call per report.');
  }
  return 0;
}

const FEWER_OR_MORE = 'A research that finds enough early uses fewer. When the web or a model fails, a research is '
  + 'done again, so it can be a little more.';

/**
 * Said before the first call, so that a person can still stop it: free models have few calls a day.
 * @param {CommandContext} ctx
 * @param {Pick<ReturnType<typeof countCalls>, 'research' | 'judging' | 'calibration'>} calls
 */
function sayCalls(ctx, { research, judging, calibration }) {
  const total = research + judging + calibration;
  if (total === 0) return;
  const parts = Object.entries({
    'for the research': research, 'for the judges to read the reports': judging, 'to test the judges': calibration,
  }).filter(([, calls]) => calls > 0).map(([what, calls]) => `${calls.toLocaleString('en-US')} ${what}`);
  ctx.out.info(`This normally takes up to ${total.toLocaleString('en-US')} model calls: ${parts.join(', ')}.`);
  if (research > 0) ctx.out.info(FEWER_OR_MORE);
}

/* ───────────── measuring ───────────── */

/** @param {CommandContext} ctx @param {QuestionSet} set @param {Parts['worldOf']} worldOf @returns {Promise<number>} */
async function measure(ctx, set, worldOf) {
  const signal = ctx.interruptible();
  const { services } = await ctx.openApp();
  const isJudgeAlone = !ctx.flags.smoke && !ctx.flags.all && !ctx.flags.folder;
  checkInstallation(services, { needsWeb: !isJudgeAlone });
  const folder = openFolder(chooseFolder(ctx));
  // First the lock, then the plan: a second window must not change the plan of the first one.
  const lock = folder.lock();
  const goOn = ctx.cmd(`research measure --folder "${folder.dir}"`);
  let isStarted = false;
  try {
    const plan = isJudgeAlone ? null : await preparePlan(ctx, folder, set, services);
    const judges = plan?.judges ?? judgesIn(ctx.flags.judge);
    if (isJudgeAlone) folder.keepOutOfGit();
    isStarted = !isJudgeAlone;
    sayCalls(ctx, plan ? countCalls(set, plan, folder)
      : { research: 0, judging: 0, calibration: judges.length * set.calibration.reports.length });
    const createApp = ctx.deps.createApp ?? (await import('../../app.js')).createApp;
    const home = await openMeasuringHome(folder.dir, { from: services, createApp, env: ctx.env, root: ctx.deps.root });
    try {
      const world = worldOf(home.app, folder);
      const progress = progressOf(ctx);
      const areFit = await testJudges(ctx, { folder, set, judges, world, signal, progress });
      if (!areFit || isJudgeAlone) return areFit ? 0 : 1;
      ctx.out.info(`Everything is kept in ${folder.dir}`);
      ctx.out.info('You can stop with Ctrl+C at any time and go on later.');
      await runMeasurement(folder, set, world, { signal, progress });
    } finally {
      await home.close({ isComplete: folder.pending() === null });
    }
    const code = showResult(ctx, folder, set);
    const { reports } = readResult(folder, set);
    if (judges.length > 0 && reports.withoutMarks > 0) {
      ctx.out.info(`Marks are missing. The reports are kept, so only a judge is asked when you go on:\n  ${goOn}`);
    }
    return code;
  } catch (err) {
    if (isStarted) {
      // A person who stops it knows why. After an error, what is there is worth a look.
      const isWorthALook = !isCancelled(err) && readResult(folder, set).reports.finished > 0;
      if (isWorthALook) showResult(ctx, folder, set, { asJson: false });
      ctx.out.info(`${isCancelled(err) ? 'Stopped. ' : ''}Everything that is done is kept. Go on with:\n  ${goOn}`);
    }
    throw err;
  } finally {
    lock.release();
  }
}

/** @param {import('../../types.js').Services} services @param {{ needsWeb: boolean }} options */
function checkInstallation({ db, settings }, { needsWeb }) {
  if (!db.get('SELECT 1 FROM llm_providers WHERE enabled = 1')) {
    throw new ConfigError('No model is set up yet. Add one first with: forge setup');
  }
  if (needsWeb && !getSetting(settings, 'research').webEnabled) {
    throw new ConfigError('Web access is turned off in the settings, so there is nothing to measure.');
  }
}

/** @param {CommandContext} ctx @returns {string} */
function chooseFolder(ctx) {
  const { folder, smoke, all } = ctx.flags;
  if (folder) {
    const dir = path.resolve(ctx.cwd, folder);
    if (!isFree(dir) && !isMeasurement(dir)) {
      throw new ConfigError(`${dir} holds something else. Give an empty folder, or one of a stopped measurement.`);
    }
    if (isFree(dir) && !smoke && !all) throw new UsageError(`There is no measurement in ${dir}. Add --smoke or --all.`);
    return dir;
  }
  const at = new Date(ctx.now());
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const name = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${
    two(at.getMinutes())}${smoke || all ? '' : '-judge'}`;
  return makeOwnFolder(path.join(ctx.paths.home, 'measurements'), name);
}

/**
 * @param {CommandContext} ctx
 * @param {Folder} folder
 * @param {QuestionSet} set
 * @param {import('../../types.js').Services} services
 * @returns {Promise<Plan>}
 */
async function preparePlan(ctx, folder, set, services) {
  const { smoke, all, runs, size, judge } = ctx.flags;
  const bot = describeBot(services, readVersion());
  const measuring = describeMeasuring(services);
  if (!isMeasurement(folder.dir)) {
    /** @type {Plan} */
    const plan = {
      createdAt: ctx.now(), kind: smoke ? 'smoke' : 'all', runs: smoke ? SMOKE_RUNS : runs ?? ALL_RUNS,
      size: size ?? SIZE, judges: judgesIn(judge), set: set.fingerprint, measuring, bot,
    };
    await folder.savePlan(plan);
    return plan;
  }
  const plan = folder.plan();
  // The number of runs is chosen before the start: adding runs until the result looks good makes false alarms.
  const isOther = (smoke && plan.kind !== 'smoke') || (all && plan.kind !== 'all')
    || (runs !== undefined && runs !== plan.runs) || (size !== undefined && size !== plan.size);
  if (isOther) {
    const form = plan.kind === 'smoke' ? '--smoke' : `--all --runs ${plan.runs}`;
    throw new ConflictError(`This folder holds a measurement with ${form} --size ${plan.size}. That cannot be changed. `
      + 'Give only --folder, or choose another folder.');
  }
  if (plan.set !== set.fingerprint) {
    throw new ConflictError('The questions have changed since this measurement was started. Start a new one.');
  }
  if (plan.measuring !== measuring) {
    throw new ConflictError('The program that measures has changed since this measurement was started, so the reports '
      + 'before and after would get different marks. Start a new measurement, or put the folder src/research/measure '
      + 'back as it was.');
  }
  const changed = [
    plan.bot.code !== bot.code && 'the program', String(plan.bot.tools) !== String(bot.tools) && 'its installed tools',
    String(plan.bot.models) !== String(bot.models) && 'the models in the settings',
  ].filter(Boolean);
  if (changed.length > 0) {
    throw new ConflictError('The research bot is no longer the one that was measured here. Different now: '
      + `${changed.join(', ')}. Half of the reports would come from another version, so start a new measurement.`);
  }
  const next = judge === undefined ? plan : { ...plan, judges: judgesIn(judge) };
  await folder.savePlan(next);
  return next;
}

/**
 * @param {import('../../app.js').App} app of the measuring home
 * @param {Folder} folder
 * @returns {World}
 */
function realWorld({ services }, folder) {
  const { db, settings, secrets, clock, logger } = services;
  return {
    clock,
    startResearch: ({ question, name }) => startResearch(services, { question, name, size: folder.plan().size }),
    finishResearch: (runId, patience) => finishResearch(services, runId, patience),
    readLiveValues: (question, signal) => readLiveValues(question, { signal }),
    askJudge: createJudgeRouters({ db, settings, secrets, clock, logger }),
  };
}

/** @param {CommandContext} ctx @returns {import('./measure.js').Progress} */
function progressOf(ctx) {
  let told = 0;
  return {
    say: (text) => ctx.out.info(text),
    onWait(until, why = 'The models have no calls left for now.') {
      if (until === told) return;
      told = until;
      const wait = formatDuration(until - ctx.now());
      ctx.out.info(`${why} It goes on by itself in ${wait}.`);
    },
  };
}

/**
 * @param {CommandContext} ctx
 * @param {{ folder: Folder, set: QuestionSet, judges: string[], world: World, signal: AbortSignal,
 *   progress: import('./measure.js').Progress }} options
 * @returns {Promise<boolean>} whether all may be judges
 */
async function testJudges(ctx, { folder, set, judges, world, signal, progress }) {
  /** @type {Record<string, import('./calibrate.js').Calibration>} */
  const results = {};
  for (const judge of judges) {
    const { result, isNew } = await calibrateFor(folder, set, judge, world, { signal, progress });
    results[judge] = result;
    if (isNew || !result.passes) ctx.out.print(calibrationText(judge, result));
  }
  const areFit = Object.values(results).every(({ passes }) => passes);
  const isAlone = !isMeasurement(folder.dir);
  if (isAlone || !areFit) ctx.out.json({ judges: results, folder: folder.dir });
  if (!areFit) {
    ctx.out.print('A judge that makes more mistakes than this would hide what gets better and what gets worse. Choose '
      + 'another model, or measure without --judge.');
  } else if (isAlone) {
    ctx.out.print('Passing once can be luck. Test it again before each comparison.');
  }
  return areFit;
}

/* ───────────── results ───────────── */

/**
 * @param {CommandContext} ctx @param {Folder} folder @param {QuestionSet} set
 * @param {{ asJson?: boolean }} [options] false: an error follows, and that is the one object which --json prints
 * @returns {number} 1 when nothing was measured, or a judge was chosen and gave no marks at all: a program that starts
 *   this must not take it for a success
 */
function showResult(ctx, folder, set, { asJson = true } = {}) {
  const result = readResult(folder, set);
  const text = resultText(result);
  const code = isMeasured(result) && !lacksAllMarks(result) ? 0 : 1;
  fs.writeFileSync(path.join(folder.dir, 'result.txt'), `${text}\n\n${exactVersions(result)}\n`);
  const toCheck = decisionsToCheck(folder, set);
  const checkFile = path.join(folder.dir, 'look-at-these.md');
  if (toCheck) fs.writeFileSync(checkFile, toCheck);
  // Without the points of each single question: some are kept back.
  const { side: _side, ...shown } = result;
  if (asJson && ctx.out.json({ folder: folder.dir, result: shown })) return code;
  ctx.out.print();
  ctx.out.print(text);
  if (toCheck) {
    ctx.out.info();
    ctx.out.info(`Judges make mistakes too. Please look at the decisions in ${checkFile}`);
  }
  return code;
}

/** @param {CommandContext} ctx @param {QuestionSet} set @returns {number} */
function compare(ctx, set) {
  const [before, after] = [ctx.args.before, ctx.args.after].map((dir) => path.resolve(ctx.cwd, dir ?? ''));
  const { comparison, ...context } = compareFolders(before, after, set, describeMeasuring(ctx));
  const { before: first, after: second, warnings } = context;
  const shown = [first, second].map(({ plan, reports, score }) => ({ ...plan, reports, score }));
  if (ctx.out.json({ comparison, same: context.same, warnings, before: shown[0], after: shown[1] })) return 0;
  ctx.out.print(comparisonText(comparison, context));
  return 0;
}
