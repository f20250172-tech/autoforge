// @ts-check
/**
 * The daemon's heartbeat: recovers interrupted runs, fires triggers, starts runs inside the production windows and
 * feeds the backlog into the engine one item at a time (ARCHITECTURE.md §13). Runs that are still going when the
 * window closes are suspended at their next checkpoint and continue in the next window.
 */
import { currentWindowEnd, isWithinWindows, nextWindowStart } from '../core/cron.js';
import { ValidationError, errorMessage } from '../core/errors.js';
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from '../core/schema.js';
import { DEFAULT_SETTINGS, getSetting } from '../core/settings.js';
import { changeOf, isDone, retryAfterMs } from './roadmap.js';

/** @typedef {import('../types.js').BacklogItem} BacklogItem */
/** @typedef {import('../types.js').Run} Run */
/** @typedef {import('../types.js').RunStatus} RunStatus */
/** @typedef {import('../types.js').Scheduler} Scheduler */
/** @typedef {import('../types.js').SettingsStore} SettingsStore */
/** @typedef {{ recoverOrphans(options?: { force?: boolean }): number }} ForcedRecovery */
/** @typedef {import('../types.js').Engine & ForcedRecovery} SchedulerEngine */

/**
 * @typedef {object} SchedulerDeps
 * @property {SchedulerEngine} engine
 * @property {Pick<import('../types.js').TriggerManager, 'tick'>} triggers
 * @property {import('../types.js').BacklogStore} backlog
 * @property {Pick<import('../types.js').Paths, 'root'>} [paths] where the roadmaps are; without it their items are
 *   tried again after the usual pause
 * @property {SettingsStore} settings
 * @property {import('../types.js').Clock} clock
 * @property {import('../types.js').Logger} logger
 * @property {number} [intervalMs]
 * @property {(fn: () => void, ms: number) => any} [setIntervalFn]
 * @property {(timer: any) => void} [clearIntervalFn]
 */

/** @type {readonly string[]} */
const TERMINAL = TERMINAL_RUN_STATUSES;
/** @type {RunStatus[]} */
const LIVE = RUN_STATUSES.filter((status) => !TERMINAL.includes(status));
/** The most `engine.listRuns` returns per call. */
const PAGE = 500;

/**
 * How many runs may execute in parallel, from the `production` setting. Pass it to the engine's `getConcurrency`.
 * @param {SettingsStore} settings
 * @returns {number} a whole number ≥ 1, whatever is stored
 */
export function getConcurrency(settings) {
  const { concurrency } = getSetting(settings, 'production');
  if (typeof concurrency !== 'number' || !Number.isFinite(concurrency)) return DEFAULT_SETTINGS.production.concurrency;
  return Math.max(1, Math.floor(concurrency));
}

/**
 * Only the process that holds the daemon lock may tick: the first tick re-queues every run marked as running.
 * @param {SchedulerDeps} deps
 * @returns {Scheduler}
 */
export function createScheduler(deps) {
  const { engine, triggers, backlog, settings, clock, logger, paths, intervalMs = 2_000 } = deps;
  const setIntervalFn = deps.setIntervalFn ?? setInterval;
  const clearIntervalFn = deps.clearIntervalFn ?? clearInterval;

  /** @type {any} */
  let timer = null;
  /** @type {Promise<void> | null} */
  let ticking = null;
  let stops = 0;
  let recovered = false;
  /** @type {number | null} */
  let lastTickAt = null;
  /** Phases that are failing, with the message already logged. @type {Map<string, string>} */
  const failing = new Map();

  /** A lasting problem would otherwise fill the log every two seconds. @param {string} phase @param {unknown} err */
  function reportFailure(phase, err) {
    const error = errorMessage(err);
    const level = failing.get(phase) === error ? 'debug' : 'error';
    failing.set(phase, error);
    logger[level](`scheduler: ${phase} failed`, { error });
  }

  /**
   * Run one part of a tick. A failure is logged and never keeps the other parts from running.
   * @template T, F
   * @param {string} phase
   * @param {() => T | Promise<T>} fn
   * @param {F} fallback
   * @returns {Promise<T | F>}
   */
  async function attempt(phase, fn, fallback) {
    try {
      const result = await fn();
      failing.delete(phase);
      return result;
    } catch (err) {
      reportFailure(phase, err);
      return fallback;
    }
  }

  function isWithinWindow() {
    const { enabled, windows } = getSetting(settings, 'production');
    return !enabled || isWithinWindows(windows, clock.now());
  }

  /** Asked by the engine at every checkpoint of a run, so that a run stops soon after its window has closed. */
  function closedUntil() {
    try {
      return isWithinWindow() ? null : { at: nextWindowStart(getSetting(settings, 'production').windows, clock.now()) };
    } catch (err) {
      reportFailure('reading the production windows', err);
      return { at: null }; // unusable windows count as closed, see tick()
    }
  }

  /** @param {RunStatus[]} status @param {{ parentRunId?: string }} [filter] @returns {Generator<Run>} */
  function* runsWith(status, filter = {}) {
    for (let offset = 0; ; offset += PAGE) {
      const runs = engine.listRuns({ ...filter, status, limit: PAGE, offset });
      yield* runs;
      if (runs.length < PAGE) return;
    }
  }

  /** @param {(run: Run) => boolean} predicate */
  function findLiveRun(predicate) {
    for (const run of runsWith(LIVE)) if (predicate(run)) return run;
    return undefined;
  }

  /**
   * Whether a run cannot go on before a person does something: it waits for an answer or is paused, or everything it
   * started itself does.
   * @param {Run} run @returns {boolean}
   */
  function needsPerson(run) {
    if (run.status === 'waiting_human' || run.status === 'paused') return true;
    if (run.status !== 'sleeping') return false;
    const children = [...runsWith(LIVE, { parentRunId: run.id })];
    return children.length > 0 && children.every(needsPerson);
  }

  /** @param {RunStatus} status */
  function countRuns(status) {
    let count = 0;
    for (const _ of runsWith([status])) count += 1;
    return count;
  }

  /**
   * An item of a roadmap goes by its tool, and only then by its run.
   * @param {BacklogItem} item @param {string} roadmap
   */
  function reconcileTool(item, roadmap) {
    const change = changeOf(item, {
      run: item.runId ? engine.findRun(item.runId) : undefined,
      installed: isDone(backlog, /** @type {import('../types.js').BuildInput} */ (item.input)),
      retryAfterMs: retryAfterMs(paths?.root, roadmap),
      now: clock.now(),
    });
    if (change) backlog.update(item.id, change);
  }

  /**
   * Bring one item in line with its run. Failed items are included because a person can retry a failed run.
   * @param {BacklogItem} item
   */
  function reconcile(item) {
    if (item.roadmap) {
      reconcileTool(item, item.roadmap.name);
      return;
    }
    if (item.status !== 'started' && item.status !== 'failed') return;
    if (!item.runId) {
      if (item.status !== 'started') return;
      // Interrupted while starting, by a version that did not do it in one transaction (see feedBacklog).
      const run = findLiveRun((candidate) => candidate.backlogId === item.id);
      backlog.update(item.id, run ? { runId: run.id } : { status: 'pending' });
      return;
    }
    const run = engine.findRun(item.runId);
    const wasFailed = item.status === 'failed';
    if (run?.status === 'succeeded') {
      backlog.update(item.id, wasFailed ? { status: 'done', note: '' } : { status: 'done' });
    } else if (run && !TERMINAL.includes(run.status)) {
      if (wasFailed) backlog.update(item.id, { status: 'started', note: '' });
    } else if (!wasFailed) {
      let note = 'The run no longer exists.';
      if (run?.status === 'cancelled') note = 'The run was cancelled.';
      else if (run) note = `The run failed: ${run.error?.message ?? 'unknown error'}`;
      backlog.update(item.id, { status: 'failed', note });
    }
  }

  async function reconcileBacklog() {
    for (const item of backlog.list({ status: ['pending', 'started', 'failed', 'skipped'] })) {
      await attempt(`updating backlog item ${item.id}`, () => reconcile(item), undefined);
    }
  }

  function feedBacklog() {
    if (engine.activeCount() > 0 || engine.listRuns({ status: ['queued'], limit: 1 }).length > 0) return;
    const item = backlog.next();
    // Looked up through the runs, not the items: the item of a run that is still going may have been removed.
    // A run that needs a person does not hold up the others, or one unanswered question would waste the whole shift.
    if (!item || findLiveRun((run) => run.backlogId !== null && !needsPerson(run))) return;

    try {
      const run = backlog.begin(item.id, ({ kind, title, input, id }) =>
        engine.createRun({ kind, title, input, backlogId: id, trigger: 'backlog' }));
      if (run) logger.info('started a backlog item', { itemId: item.id, runId: run.id, title: item.title });
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      // Trying again cannot help, and would block the items behind this one.
      backlog.update(item.id, { status: 'failed', note: `The run could not be created: ${err.message}` });
    }
  }

  async function tick() {
    const stopsBefore = stops;
    lastTickAt = clock.now();
    await attempt('recovering interrupted runs', () => {
      const count = recovered ? engine.recoverOrphans() : engine.recoverOrphans({ force: true });
      recovered = true;
      if (count > 0) logger.info('recovered interrupted runs', { count });
    }, undefined);
    await attempt('updating the backlog', reconcileBacklog, undefined);
    await attempt('firing triggers', () => triggers.tick(), undefined);
    if (stops !== stopsBefore) return; // stop() was called meanwhile: do not start anything new
    // Unusable windows count as closed: somebody wanted to limit the hours, so working at any time would be wrong.
    const withinWindow = await attempt('reading the production windows', isWithinWindow, false);
    if (stops !== stopsBefore) return;
    await attempt('starting runs', () => engine.tick({ withinWindow, closedUntil }), 0);
    if (withinWindow && stops === stopsBefore) await attempt('starting a backlog item', feedBacklog, undefined);
  }

  /** @type {Scheduler['tickOnce']} */
  async function tickOnce() {
    if (ticking) return;
    // Deferred, so that `ticking` is set before anything runs that could call back into the scheduler.
    ticking = Promise.resolve().then(tick);
    try {
      await ticking;
    } finally {
      ticking = null;
    }
  }

  return {
    start() {
      if (timer !== null) return;
      timer = setIntervalFn(() => void tickOnce(), intervalMs);
      timer?.unref?.();
      void tickOnce();
    },

    async stop() {
      stops += 1;
      if (timer !== null) clearIntervalFn(timer);
      timer = null;
      await ticking;
      await engine.idle();
    },

    tickOnce,

    status() {
      const now = clock.now();
      let withinWindow = false;
      let nextStart = null;
      let endsAt = null;
      try {
        const { enabled, windows } = getSetting(settings, 'production');
        withinWindow = !enabled || isWithinWindows(windows, now);
        if (enabled) {
          nextStart = nextWindowStart(windows, now);
          endsAt = currentWindowEnd(windows, now);
        }
      } catch (err) {
        reportFailure('reading the production windows', err);
      }
      return {
        running: timer !== null,
        withinWindow,
        nextWindowStart: nextStart,
        windowEndsAt: endsAt,
        activeRuns: engine.activeCount(),
        queuedRuns: countRuns('queued'),
        waitingHuman: countRuns('waiting_human'),
        waitingQuota: countRuns('waiting_quota'),
        pendingBacklog: backlog.list({ status: ['pending'] }).length,
        lastTickAt,
      };
    },
  };
}
