// @ts-check
/** forge status, runs, logs, cancel, pause, resume, retry, inbox, approve, answer */
import { answerWithoutSecrets } from '../builder/wish.js';
import { ConflictError, NotFoundError } from '../core/errors.js';
import { RUN_STATUSES } from '../core/schema.js';
import { formatDuration, sleep } from '../core/util.js';
import { UsageError } from './args.js';
import { readVersion } from './context.js';
import { createEventPrinter, findDaemon, isFinished, stateReader, statusText } from './follow.js';
import { answerCommands, promptForAnswer, readJsonObject, showTask } from './human.js';
import { handleRun } from './outcome.js';
import { formatTime, formatWhen, oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').Run} Run */
/** @typedef {import('../types.js').HumanTask} HumanTask */
/** @typedef {import('./args.js').FlagSpecs} FlagSpecs */
/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/** @type {FlagSpecs} */
const WAIT = { wait: { type: 'boolean', help: 'continue the run now and show its progress' } };
/** @type {import('./args.js').PositionalSpec[]} */
const RUN_ID = [{ name: 'runId', required: true }];

/** @param {CommandContext} ctx @param {App} app @returns {Run} */
function requireRun(ctx, app) {
  const id = ctx.args.runId ?? '';
  const run = app.services.engine.findRun(id);
  if (!run) throw new NotFoundError(`run "${oneLine(id).slice(0, 60)}". List the runs with: ${ctx.cmd('runs')}`);
  return run;
}

/** @param {CommandContext} ctx @param {App} app @returns {HumanTask} */
function requirePendingTask(ctx, app) {
  const id = ctx.args.taskId ?? '';
  /** @type {HumanTask} */
  let task;
  try {
    task = app.services.engine.getHumanTask(id);
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
    throw new NotFoundError(`decision "${oneLine(id).slice(0, 60)}". List the open ones with: ${ctx.cmd('inbox')}`);
  }
  if (task.status !== 'pending') throw new ConflictError(`"${task.title}" was already ${task.status}.`);
  return task;
}

/** @param {CommandContext} ctx @param {App} app @param {HumanTask} task @param {unknown} answer */
async function submitAnswer(ctx, app, task, answer) {
  const { engine } = app.services;
  const answered = engine.answerHumanTask(task.id, answerWithoutSecrets(engine.getRun(task.runId), answer), 'cli');
  if (ctx.flags.wait) return handleRun(ctx, app, topOf(app, task.runId), true);
  if (ctx.out.json({ task: answered, run: engine.getRun(task.runId) })) return 0;
  ctx.out.print(`Saved: ${task.title}`);
  explainNext(ctx, topOf(app, task.runId));
  return 0;
}

/**
 * The run a person knows about; a child run is only continued through it.
 * @param {App} app @param {string} id @returns {Run}
 */
function topOf(app, id) {
  const run = app.services.engine.getRun(id);
  return run.parentRunId && app.services.engine.findRun(run.parentRunId) ? topOf(app, run.parentRunId) : run;
}

/** @param {CommandContext} ctx @param {Run} run */
function explainNext(ctx, run) {
  ctx.out.info(
    findDaemon(ctx)
      ? `AutoForge continues with it. Watch: ${ctx.cmd(`logs ${run.id} --follow`)}`
      : `It continues when you run: ${ctx.cmd('start')}  (or only this one: ${ctx.cmd(`resume ${run.id} --wait`)})`,
  );
}

/**
 * @param {string} name @param {string} summary @param {string} details
 * @param {(ctx: CommandContext, app: App, run: Run) => Run} act
 * @param {(ctx: CommandContext, run: Run) => string} describe
 * @param {boolean} [canWait]
 * @returns {Command}
 */
function runAction(name, summary, details, act, describe, canWait = false) {
  return {
    name,
    summary,
    details,
    positionals: RUN_ID,
    ...(canWait ? { flags: WAIT } : {}),
    examples: [`${name} run_01hzx3v9k2abcdefgh12`, ...(canWait ? [`${name} run_01hzx3v9k2abcdefgh12 --wait`] : [])],
    async run(ctx) {
      const app = await ctx.openApp({ capabilities: ctx.flags.wait === true });
      // A run whose process was killed still counts as running; without this it could never be cancelled.
      if (!findDaemon(ctx)) app.services.engine.recoverOrphans();
      const run = act(ctx, app, requireRun(ctx, app));
      if (ctx.flags.wait) return handleRun(ctx, app, run, true);
      if (ctx.out.json({ run })) return 0;
      ctx.out.print(describe(ctx, run));
      if (canWait && run.status === 'queued') explainNext(ctx, run);
      return 0;
    },
  };
}

/** @type {Command[]} */
export const runCommands = [
  {
    name: 'status',
    summary: 'Show what is running, waiting or needs you',
    examples: ['status', 'status --json'],
    async run(ctx) {
      const app = await ctx.openApp();
      const { services } = app;
      const daemon = findDaemon(ctx);
      const scheduler = { ...services.scheduler.status(), running: daemon !== null };
      const llm = services.llm.status();
      /** @type {Record<string, number>} */
      const runs = Object.fromEntries(RUN_STATUSES.map((status) => [status, 0]));
      for (const row of services.db.all('SELECT status, COUNT(*) AS n FROM runs GROUP BY status')) {
        runs[String(row.status)] = Number(row.n);
      }
      const projects = services.projects.list().filter((p) => p.status !== 'archived').length;
      const tasks = services.engine.listHumanTasks({ status: 'pending' });
      const counts = { runs, projects, humanPending: tasks.length, backlogPending: scheduler.pendingBacklog };
      if (ctx.out.json({
        version: readVersion(),
        node: process.version,
        home: ctx.paths.home,
        daemon,
        scheduler,
        llm,
        counts,
      })) {
        return 0;
      }

      const { out } = ctx;
      out.print(
        daemon
          ? `AutoForge is running (process ${daemon.pid}, since ${formatTime(daemon.startedAt)}).`
          : `AutoForge is not running. Start it with: ${ctx.cmd('start')}`,
        'bold',
      );
      out.print(`Data:       ${ctx.paths.home}`);
      out.print(`Models:     ${describeModels(ctx, llm)}`);
      out.print(`Hours:      ${describeHours(ctx, scheduler)}`);
      const { stateOf, hintFor, interrupted } = stateReader(ctx, app);
      runs.running -= interrupted;
      const states = RUN_STATUSES.filter((s) => runs[s] > 0).map((s) => `${runs[s]} ${statusText(s)}`);
      if (interrupted > 0) states.push(`${interrupted} interrupted`);
      out.print(`Runs:       ${states.join(', ') || 'none yet'}`);
      out.print(`Projects:   ${projects}`);
      out.print(`Backlog:    ${scheduler.pendingBacklog} waiting`);
      const live = services.engine.listRuns({
        status: ['running', 'waiting_quota', 'waiting_human', 'sleeping'],
        limit: 5,
      });
      if (live.length > 0) {
        out.print();
        for (const run of live) {
          out.print(
            `  ${oneLine(run.title)} - `
              + `${stateOf(run)}${run.progress.percent ? ` (${Math.round(run.progress.percent)}%)` : ''}`,
          );
        }
        if (hintFor(live)) out.print(hintFor(live), 'yellow');
      }
      if (tasks.length > 0) {
        out.print();
        out.print(
          `${tasks.length} decision${tasks.length === 1 ? '' : 's'} waiting for you. See: ${ctx.cmd('inbox')}`,
          'yellow',
        );
      }
      return 0;
    },
  },
  {
    name: 'runs',
    summary: 'List builds, workflows and research, newest first',
    flags: {
      status: { type: 'string', list: true, choices: RUN_STATUSES, value: 'status', help: 'only runs in these states' },
      limit: { type: 'integer', min: 1, max: 500, value: 'n', help: 'how many (default 20)' },
    },
    examples: ['runs', 'runs --status failed --limit 5', 'runs --status queued,running'],
    async run(ctx) {
      const app = await ctx.openApp();
      const runs = app.services.engine.listRuns({ status: ctx.flags.status, limit: ctx.flags.limit ?? 20 });
      if (ctx.out.json({ runs })) return 0;
      const { stateOf, hintFor } = stateReader(ctx, app);
      ctx.out.table(
        [
          { title: 'RUN', value: (r) => r.id, fixed: true },
          { title: 'STATE', value: stateOf },
          { title: 'KIND', value: (r) => r.kind },
          { title: 'CREATED', value: (r) => formatTime(r.createdAt), fixed: true },
          { title: 'TITLE', value: (r) => r.title },
        ],
        runs,
        ctx.flags.status ? 'No runs in this state.' : `No runs yet. Start one with: ${ctx.cmd('build "..."')}`,
      );
      if (hintFor(runs)) ctx.out.info(`\n${hintFor(runs)}`);
      return 0;
    },
  },
  {
    name: 'logs',
    summary: 'Show what a run did',
    details: 'With --json, every event is one line of JSON.',
    positionals: RUN_ID,
    flags: {
      follow: { type: 'boolean', short: 'f', help: 'keep showing new events until the run ends' },
      level: {
        type: 'string',
        choices: ['debug', 'info', 'warn', 'error'],
        value: 'level',
        help: 'least important events to show (default info)',
      },
    },
    examples: [
      'logs run_01hzx3v9k2abcdefgh12',
      'logs run_01hzx3v9k2abcdefgh12 --follow',
      'logs run_01hzx3v9k2abcdefgh12 --level debug',
    ],
    async run(ctx) {
      const app = await ctx.openApp();
      const { engine } = app.services;
      const { id } = requireRun(ctx, app);
      const { out } = ctx;
      const printer = createEventPrinter(ctx, app, id, {
        level: ctx.flags.level,
        progress: ctx.flags.follow === true,
        ...(out.isJson ? { print: out.jsonLine } : {}),
      });
      if (!ctx.flags.follow) {
        printer.pump();
        const run = engine.getRun(id);
        const { startedAt, finishedAt } = run;
        const duration = startedAt && finishedAt ? ` after ${formatDuration(finishedAt - startedAt)}` : '';
        const { stateOf, hintFor } = stateReader(ctx, app);
        out.info(`\nThe run is ${stateOf(run)}${duration}.`);
        if (hintFor([run])) out.info(hintFor([run]));
        return 0;
      }
      const interrupt = ctx.interruptible();
      for (;;) {
        const run = engine.getRun(id);
        printer.pump(); // after reading the state, so that the last events of a finished run are included
        if (isFinished(run)) return run.status === 'succeeded' ? 0 : 1;
        if (interrupt.aborted) return 0;
        await sleep(ctx.pollMs, interrupt).catch(() => {});
      }
    },
  },
  runAction('cancel', 'Stop a run for good',
    'The files written so far stay. A cancelled run can be started again with "retry".',
    (_ctx, app, run) => {
      if (isFinished(run)) {
        throw new ConflictError(`This run is already ${statusText(run.status)}, so there is nothing to cancel.`);
      }
      return app.services.engine.cancelRun(run.id);
    },
    (_ctx, run) => (isFinished(run)
      ? `Cancelled: ${oneLine(run.title)}`
      : `"${oneLine(run.title)}" stops at its next step.`)),
  runAction('pause', 'Pause a run', 'A run that is working pauses at its next step.',
    (_ctx, app, run) => app.services.engine.pauseRun(run.id),
    (ctx, run) => {
      const state = run.status === 'paused' ? 'Paused' : 'Pausing at the next step';
      return `${state}: ${oneLine(run.title)}\nContinue with: ${ctx.cmd(`resume ${run.id}`)}`;
    }),
  runAction('resume', 'Continue a paused run',
    'With --wait it is continued right here when AutoForge is not running. A run that waits for free model capacity is asked again at once, for example after you added a provider or a model.',
    (ctx, app, run) => {
      if (isFinished(run)) {
        throw new ConflictError(
          `This run is already ${statusText(run.status)}. To do it again, use: ${ctx.cmd(`retry ${run.id}`)}`,
        );
      }
      if (run.status !== 'paused' && !run.pauseRequested && !ctx.flags.wait) {
        // One whose process was killed is in the queue again by now, and only has to be told how it goes on.
        if (run.status === 'queued') return run;
        throw new ConflictError(`This run is not paused: it is ${statusText(run.status)}.`);
      }
      return app.services.engine.resumeRun(run.id, { now: Boolean(ctx.flags.wait) });
    },
    (_ctx, run) => `${run.status === 'queued' ? 'Back in the queue' : 'Continuing'}: ${oneLine(run.title)}`, true),
  runAction('retry', 'Start a failed or cancelled run again',
    'Finished steps are kept, so the work continues where it stopped.',
    (_ctx, app, run) => (run.status === 'queued' ? run : app.services.engine.retryRun(run.id)),
    (_ctx, run) => `Back in the queue: ${oneLine(run.title)}`, true),
  {
    name: 'inbox',
    summary: 'List the decisions that wait for you',
    examples: ['inbox'],
    async run(ctx) {
      const { engine } = (await ctx.openApp()).services;
      const tasks = engine.listHumanTasks({ status: 'pending' }).map((t) => ({
        ...t,
        runTitle: engine.findRun(t.runId)?.title ?? '',
      }));
      if (ctx.out.json({ tasks })) return 0;
      if (tasks.length === 0) ctx.out.print('Nothing is waiting for you.');
      for (const task of tasks) {
        showTask(ctx, task);
        ctx.out.print(`  For: ${oneLine(task.runTitle)} (since ${formatTime(task.createdAt)})`, 'dim');
        for (const command of answerCommands(ctx, task)) ctx.out.print(`  ${command}`);
      }
      return 0;
    },
  },
  {
    name: 'approve',
    summary: 'Approve or reject something that waits for you',
    positionals: [{ name: 'taskId', required: true }],
    flags: {
      reject: { type: 'boolean', help: 'say no instead of yes' },
      comment: { type: 'string', value: 'text', help: 'what should change, or why' },
      ...WAIT,
    },
    examples: [
      'approve task_01hzx3v9k2abcdefgh12',
      'approve task_01hzx3v9k2abcdefgh12 --reject --comment "Add a dark mode"',
    ],
    async run(ctx) {
      const app = await ctx.openApp({ capabilities: ctx.flags.wait === true });
      const task = requirePendingTask(ctx, app);
      if (task.kind !== 'approval') {
        throw new UsageError(
          `"${task.title}" needs an answer, not an approval.`,
          { hint: `Use: ${answerCommands(ctx, task)[0]}` },
        );
      }
      const { reject, comment } = ctx.flags;
      return submitAnswer(ctx, app, task, { approved: reject !== true, ...(comment ? { comment } : {}) });
    },
  },
  {
    name: 'answer',
    summary: 'Answer a question that waits for you',
    details: 'In a terminal you can leave out the answer and are asked for it.\nHere, --json followed by an object '
      + 'is the answer; without one it prints machine-readable output, as everywhere.',
    positionals: [{ name: 'taskId', required: true }],
    flags: {
      choice: { type: 'string', value: 'value', help: 'the option you choose' },
      json: { type: 'json', help: 'the answer as a JSON object, or @file.json' },
      comment: { type: 'string', value: 'text', help: 'a remark, together with --choice' },
      ...WAIT,
    },
    examples: [
      'answer task_01hzx3v9k2abcdefgh12 --choice blue',
      'answer task_01hzx3v9k2abcdefgh12 --json @answer.json',
      'answer task_01hzx3v9k2abcdefgh12',
    ],
    async run(ctx) {
      const { choice, comment, json } = ctx.flags;
      const text = typeof json === 'string' ? json : undefined;
      if (choice !== undefined && text !== undefined) throw new UsageError('Use either --choice or --json, not both.');
      const app = await ctx.openApp({ capabilities: ctx.flags.wait === true });
      const task = requirePendingTask(ctx, app);
      if (text !== undefined) return submitAnswer(ctx, app, task, readJsonObject(ctx, text, '--json'));
      if (choice !== undefined) {
        if (task.kind !== 'choice') {
          throw new UsageError(`"${task.title}" is not a choice.`, { hint: `Use: ${answerCommands(ctx, task)[0]}` });
        }
        return submitAnswer(ctx, app, task, { value: choice, ...(comment ? { comment } : {}) });
      }
      if (!ctx.canPrompt) {
        throw new UsageError('The answer is missing.', { hint: `Use: ${answerCommands(ctx, task).join('\n     ')}` });
      }
      showTask(ctx, task);
      return submitAnswer(ctx, app, task, await promptForAnswer(ctx, task));
    },
  },
];

/** @param {CommandContext} ctx @param {import('../types.js').RouterStatus} llm */
function describeModels(ctx, llm) {
  if (!llm.configured) return `none set up. Add one with: ${ctx.cmd('setup')}`;
  const today = `${llm.today.calls} call${llm.today.calls === 1 ? '' : 's'} today`;
  const waits = Object.values(llm.nextAvailableAt).filter((at) => at !== null);
  const isBlocked = waits.length === Object.keys(llm.nextAvailableAt).length;
  if (!isBlocked) return `ready, ${today}`;
  const next = Math.min(...waits);
  return Number.isFinite(next)
    ? `no free capacity until ${formatWhen(next, ctx.now())}, ${today}`
    : `not usable, check with: ${ctx.cmd('doctor')}`;
}

/** @param {CommandContext} ctx @param {import('../types.js').SchedulerStatus} s */
function describeHours(ctx, s) {
  if (s.nextWindowStart === null && s.windowEndsAt === null) {
    return s.withinWindow ? 'works at any time' : 'no production hours are set, so nothing starts by itself';
  }
  if (s.withinWindow) {
    return `inside the production hours${s.windowEndsAt ? ` until ${formatWhen(s.windowEndsAt, ctx.now())}` : ''}`;
  }
  return 'outside the production '
    + `hours${s.nextWindowStart ? `; they begin at ${formatWhen(s.nextWindowStart, ctx.now())}` : ''}`;
}
