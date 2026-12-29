// @ts-check
/**
 * Watching a run until it ends, and working on it in this process when no daemon does.
 *
 * All events come from the database, so the output is the same whoever executes the run, and it may change hands in
 * between (somebody starts the daemon while a build waits for model quota).
 */
import { answerWithoutSecrets } from '../builder/wish.js';
import { CancelledError, isCancelled } from '../core/errors.js';
import { TERMINAL_RUN_STATUSES } from '../core/schema.js';
import { sleep } from '../core/util.js';
import { readDaemonLock } from '../scheduler/lock.js';
import { answerCommands, promptForAnswer, showTask } from './human.js';
import { formatClock, formatWhen, oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').HumanTask} HumanTask */
/** @typedef {import('../types.js').Run} Run */
/** @typedef {import('../types.js').RunEvent} RunEvent */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/** @type {readonly string[]} */
const TERMINAL = TERMINAL_RUN_STATUSES;
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const PAGE = 500;

/** @param {Run} run */
export const isFinished = (run) => TERMINAL.includes(run.status);

/** @type {Record<string, string>} */
const STATUS_TEXT = {
  queued: 'waiting to start',
  running: 'working',
  waiting_human: 'waiting for your decision',
  waiting_quota: 'waiting for free model capacity',
  sleeping: 'waiting',
  paused: 'paused',
  succeeded: 'finished',
  failed: 'failed',
  cancelled: 'cancelled',
};

/** @param {string} status */
export const statusText = (status) => STATUS_TEXT[status] ?? status;

/**
 * The state of runs in words. A run whose process was killed still counts as running, and nobody works on it: with a
 * daemon it goes on by itself in a moment, without one a person has to know.
 * @param {CommandContext} ctx @param {App} app
 */
export function stateReader(ctx, app) {
  const interrupted = new Set(findDaemon(ctx) ? [] : app.services.engine.listInterrupted());
  return {
    interrupted: interrupted.size,
    /** @param {Run} run */
    stateOf: (run) => (interrupted.has(run.id) ? 'interrupted' : statusText(run.status)),
    /** @param {Run[]} runs what a person can do about it; '' when there is nothing to do */
    hintFor: (runs) => (runs.some(({ id }) => interrupted.has(id))
      ? `Interrupted work is not lost. It goes on where it stopped when you run: ${ctx.cmd('start')}` : ''),
  };
}

/** The process that works on queued runs, if there is one. @param {CommandContext} ctx */
export function findDaemon(ctx) {
  const lock = readDaemonLock(ctx.paths.lockFile);
  return lock?.alive ? lock : null;
}

/** @param {RunEvent} event @param {string} [minLevel] */
export function isVisible(event, minLevel = 'info') {
  return (LEVELS[event.level] ?? 20) >= (LEVELS[/** @type {keyof typeof LEVELS} */ (minLevel)] ?? 20);
}

/** @param {RunEvent} event @returns {string} */
export function formatEvent(event) {
  const label = event.level === 'warn' ? 'warning: ' : event.level === 'error' ? 'error: ' : '';
  let message = oneLine(event.message);
  if (event.type === 'status') {
    const status = String(event.data?.status ?? '');
    if (STATUS_TEXT[status]) message = message.replace(status, STATUS_TEXT[status]);
  }
  return `${formatClock(event.ts, true)}  ${label}${message}`;
}

/** A run and everything it started, oldest first. @param {App} app @param {string} runId @returns {Run[]} */
export function runTree(app, runId) {
  const { engine } = app.services;
  const tree = [engine.getRun(runId)];
  for (let i = 0; i < tree.length; i++) {
    tree.push(...engine.listRuns({ parentRunId: tree[i].id, limit: PAGE }).reverse());
  }
  return tree;
}

/**
 * Prints new events and progress of a run and its child runs, each once.
 * @param {CommandContext} ctx @param {App} app @param {string} runId
 * @param {{ level?: string, statuses?: boolean, progress?: boolean, print?: (event: RunEvent) => void }} [options]
 */
export function createEventPrinter(ctx, app, runId, options = {}) {
  /** @type {Map<string, number>} */
  const lastIds = new Map();
  const print = options.print ?? ((event) => {
    ctx.out.info(formatEvent(event), event.level === 'error' ? 'red' : event.level === 'warn' ? 'yellow' : undefined);
  });
  // With its own way of printing, progress is not shown, so nothing can stand there twice.
  const showsProgress = options.progress !== false && !options.print;
  let lastProgress = '';
  let silenced = false;

  function currentProgress() {
    const { phase, percent, detail } = app.services.engine.getRun(runId).progress;
    const done = Number.isFinite(percent) ? `[${String(Math.round(Number(percent))).padStart(3)}%] ` : '';
    return { text: [phase, detail].filter(Boolean).map(oneLine).join(': '), done };
  }

  return {
    pump() {
      if (silenced) return;
      const { text, done } = showsProgress ? currentProgress() : { text: '', done: '' };
      // A deep research writes each step into its log as well. The line with the percentage says more.
      const isShown = (/** @type {Run} */ run, /** @type {RunEvent} */ event) => showsProgress && run.id === runId
        && event.type === 'log' && event.level === 'info' && [text, lastProgress].includes(oneLine(event.message));
      for (const run of runTree(app, runId)) {
        for (;;) {
          const events = app.services.engine.listEvents(run.id, { afterId: lastIds.get(run.id) ?? 0, limit: PAGE });
          for (const event of events) {
            lastIds.set(run.id, event.id);
            // Decisions, waiting times and the outcome are explained separately, in more detail.
            if (options.statuses === false && (event.type === 'status' || event.type === 'human')) continue;
            if (isVisible(event, options.level) && !isShown(run, event)) print(event);
          }
          if (events.length < PAGE) break;
        }
      }
      // After the events: whoever watches the work of another process sees the older ones first.
      if (text === '' || text === lastProgress) return;
      lastProgress = text;
      ctx.out.info(`${done}${text}`, 'cyan');
    },
    silence() {
      silenced = true;
    },
  };
}

/**
 * Follow a run until it ends, a decision is needed that cannot be asked for here, or Ctrl+C. When no daemon is
 * running, this process does the work.
 * @param {CommandContext} ctx @param {App} app @param {string} runId
 * @returns {Promise<Run>} in whatever state it was left; the reason for an early end has been printed
 */
export async function followRun(ctx, app, runId) {
  const { engine, bus } = app.services;
  const interrupt = ctx.interruptible();
  const printer = createEventPrinter(ctx, app, runId, { statuses: false });
  const unsubscribe = [bus.on('run.event', printer.pump), bus.on('run.progress', printer.pump)];
  /** What was explained last, so that each reason for waiting is printed once. */
  let explained = '';
  /** @param {string} text */
  const explain = (text, key = text) => {
    if (key !== explained) ctx.out.info(text, 'yellow');
    explained = key;
  };

  try {
    for (;;) {
      printer.pump();
      const run = engine.getRun(runId);
      if (isFinished(run)) return run;
      if (interrupt.aborted) return leaveQueued(ctx, app, run);

      const task = pendingTask(app, runId);
      if (task) {
        if (!ctx.canPrompt) {
          ctx.out.info(`This needs your decision: ${task.title}`, 'bold');
          for (const command of answerCommands(ctx, task)) ctx.out.info(`  ${command}`);
          return run;
        }
        await answerHere(ctx, app, task, interrupt);
        explained = '';
        continue;
      }
      if (run.status === 'paused') {
        ctx.out.info(`The run is paused. Continue it with: ${ctx.cmd(`resume ${runId}`)}`);
        return run;
      }

      const daemon = findDaemon(ctx);
      if (!daemon) await workOn(app, runId, interrupt, printer);
      const now = engine.getRun(runId);
      if (isFinished(now) || interrupt.aborted || pendingTask(app, runId)) continue;
      explainWaiting(ctx, app, now, daemon !== null, explain);
      await sleep(ctx.pollMs, interrupt).catch(ignoreCancel);
    }
  } finally {
    for (const off of unsubscribe) off();
  }
}

/** @param {unknown} err */
function ignoreCancel(err) {
  if (!isCancelled(err)) throw err;
}

/** @param {App} app @param {string} runId @returns {HumanTask | undefined} */
function pendingTask(app, runId) {
  for (const run of runTree(app, runId)) {
    if (run.status !== 'waiting_human') continue;
    const [task] = app.services.engine.listHumanTasks({ runId: run.id, status: 'pending' });
    if (task) return task;
  }
  return undefined;
}

/**
 * Execute whatever is due now. On an interruption the work stops at once and the run goes back to the queue.
 * @param {App} app @param {string} runId @param {AbortSignal} interrupt @param {{ silence(): void }} printer
 */
async function workOn(app, runId, interrupt, printer) {
  const { engine } = app.services;
  /** @type {string[]} */
  let held = [];
  /** @type {Promise<void> | undefined} */
  let stopping;
  const onInterrupt = () => {
    printer.silence();
    // runToCompletion starts a run again when a shutdown puts it back into the queue. A requested pause makes that
    // second start end immediately; it is taken back below.
    held = runTree(app, runId).filter((run) => run.status === 'running').map((run) => run.id);
    for (const id of held) engine.pauseRun(id);
    stopping = engine.shutdown();
  };
  interrupt.addEventListener('abort', onInterrupt, { once: true });
  try {
    await engine.runToCompletion(runId, { waitForTimers: false });
  } finally {
    interrupt.removeEventListener('abort', onInterrupt);
    await stopping;
    for (const id of held) if (!isFinished(engine.getRun(id))) engine.resumeRun(id);
  }
}

/** @param {CommandContext} ctx @param {App} app @param {Run} run */
function leaveQueued(ctx, app, run) {
  ctx.out.warn(
    findDaemon(ctx)
      ? `Stopped watching. AutoForge keeps working on it; see: ${ctx.cmd(`logs ${run.id} --follow`)}`
      : `Stopped. The run stays queued and nothing is lost. Continue it with: ${ctx.cmd('start')}  (or cancel it: `
        + `${ctx.cmd(`cancel ${run.id}`)})`,
  );
  return run;
}

/**
 * @param {CommandContext} ctx @param {App} app @param {Run} run @param {boolean} hasDaemon
 * @param {(text: string, key?: string) => void} explain
 */
function explainWaiting(ctx, app, run, hasDaemon, explain) {
  const { engine, scheduler } = app.services;
  const now = ctx.now();
  // A run that waits for the runs it started says nothing new; those are in the tree themselves.
  const isTimed = (/** @type {Run} */ r) => r.status === 'waiting_quota'
    || (r.status === 'sleeping' && !r.waitReason?.startsWith('waiting for child run'));
  const [first] = runTree(app, run.id).filter((r) => isTimed(r) && (r.wakeAt ?? 0) > now)
    .sort((a, b) => (a.wakeAt ?? 0) - (b.wakeAt ?? 0));
  if (first?.status === 'sleeping') {
    explain(`Waiting as planned. Continuing at ${formatWhen(first.wakeAt ?? 0, now)}.`, `timer ${first.wakeAt}`);
    return;
  }
  if (first) {
    const reason = first.waitReason ? ` (${oneLine(first.waitReason)})` : '';
    explain(
      `No free model capacity right now${reason}. Continuing at ${formatWhen(first.wakeAt ?? 0, now)}. `
        + 'You can wait here, or press Ctrl+C to leave it for later.',
      `quota ${first.wakeAt}`,
    );
    return;
  }
  if (!hasDaemon || run.status !== 'queued') return;
  const status = scheduler.status();
  if (!status.withinWindow && !run.ignoreWindow) {
    const start = status.nextWindowStart ? ` They begin at ${formatWhen(status.nextWindowStart, now)}.` : '';
    explain(
      `Waiting for the production hours.${start} Add --outside-hours to a build to start it right away.`,
      'window',
    );
    return;
  }
  const active = engine.listRuns({ status: ['running'], limit: 1 })[0];
  if (active) explain(`Waiting for its turn: AutoForge is working on "${oneLine(active.title)}".`, `turn ${active.id}`);
}

/** @param {CommandContext} ctx @param {App} app @param {HumanTask} task @param {AbortSignal} interrupt */
async function answerHere(ctx, app, task, interrupt) {
  const { engine } = app.services;
  showTask(ctx, task);
  const elsewhere = new AbortController();
  // The same question is open in the dashboard and in other terminals.
  const timer = setInterval(() => {
    if (engine.getHumanTask(task.id).status !== 'pending') elsewhere.abort();
  }, ctx.pollMs);
  try {
    const answer = await promptForAnswer(ctx, task, elsewhere.signal);
    clearInterval(timer);
    if (engine.getHumanTask(task.id).status === 'pending') engine.answerHumanTask(task.id, answerWithoutSecrets(engine.getRun(task.runId), answer), 'cli');
    else ctx.out.info('This was answered somewhere else in the meantime.');
  } catch (err) {
    if (!(err instanceof CancelledError) || !(elsewhere.signal.aborted || interrupt.aborted)) throw err;
    ctx.out.info();
    if (elsewhere.signal.aborted) ctx.out.info('This was answered somewhere else.');
  } finally {
    clearInterval(timer);
  }
}
