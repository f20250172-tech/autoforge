// @ts-check
/**
 * Runs built projects on demand: each on its own free port, reported as started only once it answers.
 */
import http from 'node:http';
import {
  CancelledError, ConfigError, ConflictError, ForgeError, NotFoundError, PolicyError, TimeoutError, errorMessage,
} from '../core/errors.js';
import { findFreePort, startProcess, waitForPort } from '../core/proc.js';
import { sleep, truncateMiddle } from '../core/util.js';

/** @typedef {import('../types.js').ManagedProcess} ManagedProcess */
/** @typedef {import('../types.js').ProcessManager} ProcessManager */
/** @typedef {{ code: number | null, signal: string | null }} ExitInfo */
/** @typedef {NonNullable<import('../types.js').ProjectSummary['run']>} RunSpec */

/**
 * @typedef {object} Entry
 * @property {AbortController} abort ends the waiting phase of `start` when the process exits or is stopped
 * @property {boolean} stopRequested
 * @property {boolean} ready
 * @property {ManagedProcess | null} proc null until spawned
 * @property {number} port
 * @property {string} url
 * @property {number} startedAt
 * @property {Promise<unknown>} settled resolves when `start` has succeeded or cleaned up
 */

/** Bare names only: a path such as `./node` would start a file of the project under a trusted name. */
const ALLOWED_COMMANDS = ['node', 'npm', 'npx', 'python', 'python3'];
const HOST = '127.0.0.1';
const PORT_TIMEOUT_MS = 20_000;
const HEALTH_TIMEOUT_MS = 10_000;
const HEALTH_ATTEMPT_MS = 5_000;
const HEALTH_INTERVAL_MS = 150;
const MAX_ERROR_OUTPUT = 4_000;

/**
 * @param {{
 *   projects: Pick<import('../types.js').ProjectStore, 'get'>,
 *   logger: import('../types.js').Logger,
 *   clock: import('../types.js').Clock,
 *   portTimeoutMs?: number,
 *   healthTimeoutMs?: number,
 * }} deps
 * @returns {ProcessManager}
 */
export function createProcessManager(deps) {
  const { projects, logger, clock, portTimeoutMs = PORT_TIMEOUT_MS, healthTimeoutMs = HEALTH_TIMEOUT_MS } = deps;
  /** @type {Map<string, Entry>} */
  const entries = new Map();

  /** @param {string} projectId @param {Entry} entry */
  function forget(projectId, entry) {
    if (entries.get(projectId) === entry) entries.delete(projectId);
  }

  /**
   * @param {string} projectId @param {Entry} entry @param {RunSpec} run @param {string} dir @param {string} name
   */
  async function launch(projectId, entry, run, dir, name) {
    const { signal } = entry.abort;
    entry.port = await findFreePort();
    // The address given to people uses the name "localhost" while the dashboard lives at 127.0.0.1: browsers scope
    // cookies by host name (not port), so a built project must not share a name with the dashboard.
    entry.url = `http://localhost:${entry.port}`;
    if (entry.stopRequested) throw new CancelledError(`Starting "${name}" was cancelled.`);

    const proc = startProcess({
      cmd: run.cmd,
      args: run.args ?? [],
      cwd: dir,
      // The port comes last: a PORT in the project's own settings would make the server listen elsewhere.
      env: { HOST, ...run.env, [run.portEnv ?? 'PORT']: String(entry.port) },
    });
    entry.proc = proc;
    entry.startedAt = clock.now();
    /** @type {ExitInfo | null} */
    let exit = null;
    void proc.exited.then((info) => {
      exit = info;
      entry.abort.abort();
      if (!entry.ready) return; // the failure is reported by start()
      forget(projectId, entry);
      if (!entry.stopRequested) {
        logger.warn('a project stopped by itself', { projectId, name, ...info, output: tail(proc) });
      }
    });

    try {
      await waitForPort(entry.port, { host: HOST, timeoutMs: portTimeoutMs, signal });
      if (run.healthPath) await waitUntilHealthy(entry.port, run.healthPath, healthTimeoutMs, signal);
      // Somebody else may have taken the port first; then it was not our process that answered.
      if (!proc.isRunning()) await proc.exited;
      signal.throwIfAborted();
    } catch (err) {
      const crash = /** @type {ExitInfo | null} */ (exit); // read before stop(), which ends the process as well
      await proc.stop().catch((stopErr) => {
        logger.error('could not stop a project that failed to start', { projectId, error: errorMessage(stopErr) });
      });
      if (entry.stopRequested) throw new CancelledError(`Starting "${name}" was cancelled.`);
      const reason = crash ? `it ended with ${describeExit(crash)} before it was ready.` : errorMessage(err);
      const output = tail(proc);
      const printed = output ? `Its output:\n${output}` : 'It printed nothing.';
      throw new ForgeError(`Could not start "${name}": ${reason}\n${printed}`, {
        code: 'E_PROCESS_START',
        details: { projectId, port: entry.port, exitCode: crash?.code ?? null, output },
        cause: err,
      });
    }
    entry.ready = true;
    logger.info('started a project', { projectId, name, url: entry.url, pid: proc.pid });
    return { port: entry.port, url: entry.url, pid: proc.pid };
  }

  /** @type {ProcessManager['start']} */
  async function start(projectId) {
    const project = projects.get(projectId);
    if (!project) throw new NotFoundError(`project ${projectId}`);
    const run = checkRunSpec(project.summary?.run, project.name);

    for (let current = entries.get(projectId); current; current = entries.get(projectId)) {
      if (!current.ready || !current.proc || current.proc.isRunning()) {
        throw new ConflictError(
          `"${project.name}" is already ${current.ready ? `running at ${current.url}` : 'starting'}.`,
          { projectId },
        );
      }
      await current.proc.exited; // it has ended by itself; its leftovers are being cleaned up
      forget(projectId, current);
    }

    /** @type {Entry} */
    const entry = {
      abort: new AbortController(), stopRequested: false, ready: false, proc: null, port: 0, url: '', startedAt: 0,
      settled: Promise.resolve(),
    };
    entries.set(projectId, entry); // reserved before the first await, so a second start cannot slip in
    const result = launch(projectId, entry, run, project.dir, project.name);
    entry.settled = result.catch(() => forget(projectId, entry));
    try {
      return await result;
    } finally {
      await entry.settled;
    }
  }

  /** @type {ProcessManager['stop']} */
  async function stop(projectId) {
    const entry = entries.get(projectId);
    if (!entry) return;
    entry.stopRequested = true;
    entry.abort.abort();
    await entry.settled;
    if (!entry.ready || !entry.proc) return; // start() has cleaned up
    await entry.proc.stop();
    forget(projectId, entry);
  }

  /** @param {Entry} entry */
  const isUp = (entry) => entry.ready && entry.proc !== null && entry.proc.isRunning();

  return {
    start,
    stop,
    status(projectId) {
      const entry = entries.get(projectId);
      if (!entry) return { running: false };
      const recentOutput = entry.proc?.recentOutput() ?? '';
      if (!isUp(entry)) return { running: false, recentOutput };
      return { running: true, port: entry.port, url: entry.url, startedAt: entry.startedAt, recentOutput };
    },
    list() {
      return [...entries]
        .filter(([, entry]) => isUp(entry))
        .map(([projectId, { port, url, startedAt }]) => ({ projectId, port, url, startedAt }));
    },
    async stopAll() {
      const results = await Promise.allSettled([...entries.keys()].map(stop));
      const failed = results.filter((r) => r.status === 'rejected').map((r) => errorMessage(r.reason));
      if (failed.length > 0) throw new ForgeError(failed.join('\n'), { code: 'E_PROCESS_STOP' });
    },
  };
}

/** @param {RunSpec | null | undefined} run @param {string} name @returns {RunSpec} */
function checkRunSpec(run, name) {
  if (!run?.cmd) {
    throw new ConfigError(
      `"${name}" has no run command, so it cannot be started from here. See its README for how to use it.`,
    );
  }
  if (!ALLOWED_COMMANDS.includes(run.cmd)) {
    throw new PolicyError(
      `"${name}" wants to start with "${run.cmd}". `
        + `Only these commands may start a project: ${ALLOWED_COMMANDS.join(', ')}.`,
      { cmd: String(run.cmd) },
    );
  }
  if (run.portEnv !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(run.portEnv)) {
    throw new ConfigError(
      `The run settings of "${name}" name an invalid environment variable for the port: "${run.portEnv}".`,
    );
  }
  return run;
}

/** @param {ExitInfo} exit */
function describeExit({ code, signal }) {
  if (signal) return `signal ${signal}`;
  return code === null ? 'an error' : `exit code ${code}`;
}

/** @param {ManagedProcess} proc */
function tail(proc) {
  return truncateMiddle(proc.recentOutput().trim(), MAX_ERROR_OUTPUT, 'output');
}

/**
 * @param {number} port @param {string} healthPath @param {number} timeoutMs @param {AbortSignal} signal
 */
async function waitUntilHealthy(port, healthPath, timeoutMs, signal) {
  // Parsed behind a fixed origin, so the path cannot redirect the check to another host.
  const url = new URL(`http://${HOST}:${port}${healthPath.startsWith('/') ? '' : '/'}${healthPath}`);
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const left = deadline - performance.now();
    const answer = await requestStatus(url, Math.max(1, Math.min(HEALTH_ATTEMPT_MS, left)), signal);
    if (typeof answer === 'number' && answer < 500) return;
    signal.throwIfAborted();
    if (performance.now() + HEALTH_INTERVAL_MS >= deadline) {
      const last = typeof answer === 'number' ? `HTTP status ${answer}` : answer;
      throw new TimeoutError(
        `its health check ${url.pathname} did not succeed within ${timeoutMs} ms (last result: ${last}).`,
      );
    }
    await sleep(HEALTH_INTERVAL_MS, signal);
  }
}

/**
 * @param {URL} url @param {number} timeoutMs @param {AbortSignal} signal
 * @returns {Promise<number | string>} the HTTP status, or what went wrong
 */
function requestStatus(url, timeoutMs, signal) {
  return new Promise((resolve) => {
    // No shared agent: a kept-alive socket would delay the server's shutdown.
    const request = http.get(url, { agent: false, signal }, (response) => {
      clearTimeout(timer);
      resolve(response.statusCode ?? 0);
      response.on('error', () => {}); // the body is of no interest, nor is a failure while dropping it
      response.destroy();
    });
    const giveUp = () => request.destroy(new TimeoutError(`no answer within ${Math.round(timeoutMs)} ms`));
    const timer = setTimeout(giveUp, timeoutMs);
    request.on('error', (err) => {
      clearTimeout(timer);
      resolve(errorMessage(err));
    });
  });
}
