// @ts-check
/**
 * Registry of periodic background jobs.
 *
 * Timers start with `start()` (called by app.start), so an app that is only created runs nothing by itself, and they
 * are unref'ed, so they never keep the process alive. A job never overlaps itself and its errors are only logged.
 */
import { errorMessage } from './util.js';

/** @typedef {{ ok: true, value: any } | { ok: false, error: unknown }} JobResult */
/** @typedef {(context: { signal: AbortSignal }) => any} JobFunction `signal` aborts when the app shuts down */

/**
 * @typedef {object} Jobs
 * @property {(name: string, ms: number, fn: JobFunction) => void} every
 *   run `fn` every `ms`; a tick that arrives while the job is still running is skipped
 * @property {(name: string) => Promise<JobResult>} runNow
 *   run once now and wait for it. While the job is running, all callers share ONE follow-up run, so work queued just
 *   before the call is never missed. Never rejects: check `ok`. Throws for an unknown name
 * @property {() => string[]} names
 * @property {() => void} start
 * @property {() => Promise<void>} stopAll   clear all timers, signal running jobs and wait for them; final
 */

/** @typedef {{ name: string, ms: number, fn: JobFunction, timer: NodeJS.Timeout | null,
 *   running: Promise<JobResult> | null, followUp: Promise<JobResult> | null }} Job */

const MAX_INTERVAL_MS = 2 ** 31 - 1; // larger delays make setInterval fire continuously

/**
 * @param {{ log: import('./log.js').Logger }} options
 * @returns {Jobs}
 */
export function createJobs({ log }) {
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  const shutdown = new AbortController();
  let started = false;

  /** @param {Job} job @returns {Promise<JobResult>} */
  const execute = async (job) => {
    if (shutdown.signal.aborted) return { ok: false, error: new Error('The application is shutting down') };
    try {
      return { ok: true, value: await job.fn({ signal: shutdown.signal }) };
    } catch (error) {
      log.error(`Background job "${job.name}" failed: ${errorMessage(error)}`, { err: error });
      return { ok: false, error };
    }
  };

  /** @param {Job} job @returns {Promise<JobResult>} */
  const run = (job) => {
    job.running = execute(job).finally(() => {
      job.running = null;
    });
    return job.running;
  };

  /** @param {Job} job */
  const schedule = (job) => {
    job.timer = setInterval(() => {
      if (!job.running) void run(job);
    }, job.ms);
    job.timer.unref();
  };

  return {
    every(name, ms, fn) {
      if (jobs.has(name)) throw new Error(`A job named "${name}" is already registered`);
      if (!(ms >= 1 && ms <= MAX_INTERVAL_MS)) throw new RangeError(`Job "${name}" has an invalid interval: ${ms}`);
      /** @type {Job} */
      const job = { name, ms, fn, timer: null, running: null, followUp: null };
      jobs.set(name, job);
      if (started && !shutdown.signal.aborted) schedule(job);
    },
    runNow(name) {
      const job = jobs.get(name);
      if (!job) throw new Error(`There is no job named "${name}"`);
      if (!job.running) return run(job);
      job.followUp ??= job.running.then(() => {
        job.followUp = null;
        return run(job);
      });
      return job.followUp;
    },
    names: () => [...jobs.keys()],
    start() {
      if (started || shutdown.signal.aborted) return;
      started = true;
      for (const job of jobs.values()) schedule(job);
    },
    async stopAll() {
      shutdown.abort();
      for (const job of jobs.values()) {
        if (job.timer) clearInterval(job.timer);
        job.timer = null;
      }
      await Promise.all([...jobs.values()].flatMap((job) => [job.running, job.followUp]));
    },
  };
}
