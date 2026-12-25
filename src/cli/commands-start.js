// @ts-check
/** forge start: the daemon (scheduler and dashboard) in the foreground. */
import os from 'node:os';
import path from 'node:path';
import { ConflictError, errorMessage } from '../core/errors.js';
import { createLogger } from '../core/log.js';
import { ensureDirs } from '../core/paths.js';
import { runCommand, which } from '../core/proc.js';
import { acquireDaemonLock } from '../scheduler/lock.js';
import { oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('./context.js').CommandContext} CommandContext */

const SHUTDOWN_MS = 10_000;
/** A browser that was not running yet can stay a child of the launcher; ending the launcher would close it. */
const LAUNCH_TIMEOUT_MS = 24 * 3600_000;
/** What programs on a Linux desktop need to find the screen and the browser that is already open. */
const DESKTOP_ENV = [
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS', 'BROWSER', 'DESKTOP_SESSION',
  'XDG_CURRENT_DESKTOP', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE', 'XDG_DATA_DIRS', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
  'KDE_FULL_SESSION', 'KDE_SESSION_VERSION',
];

/**
 * The command that opens a link in the default browser.
 * @param {string} link
 * @param {{ platform: NodeJS.Platform, env: Record<string, string | undefined>, hasSetsid: boolean }} system
 * @returns {{ cmd: string, args: string[] } | null} null when there is no screen, or the link is no plain web address
 */
export function openerFor(link, { platform, env, hasSetsid }) {
  // `start` is a shell command on Windows, so nothing the shell interprets may be in the link.
  if (!/^https?:\/\/[\w.:[\]-]+\/[\w./?=-]*$/.test(link)) return null;
  // The empty argument is the window title; without it `start` takes a quoted link for the title.
  if (platform === 'win32') return { cmd: 'cmd', args: ['/d', '/c', 'start', '', link] };
  if (platform === 'darwin') return { cmd: 'open', args: [link] };
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) return null;
  // In its own session the browser outlives AutoForge, as it does when it is started from the desktop.
  if (hasSetsid) return { cmd: 'sh', args: ['-c', 'exec setsid xdg-open "$1" >/dev/null 2>&1', 'sh', link] };
  return { cmd: 'xdg-open', args: [link] };
}

/** @param {CommandContext} ctx @param {string} link */
async function openInBrowser(ctx, link) {
  try {
    if (ctx.deps.openLink) {
      await ctx.deps.openLink(link);
      return;
    }
    const opener = openerFor(link, { platform: process.platform, env: ctx.env, hasSetsid: which('setsid') !== null });
    if (!opener) return;
    const env = Object.fromEntries(DESKTOP_ENV.flatMap((name) => (ctx.env[name]
      ? [[name, String(ctx.env[name])]]
      : [])));
    await runCommand({ ...opener, cwd: ctx.paths.home, env, timeoutMs: LAUNCH_TIMEOUT_MS });
  } catch {
    // The link has been printed; opening it is only a convenience.
  }
}

/** @param {number} pid */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * The daemon's first act is to put every run marked as running back into the queue. A `forge build` that is working
 * in another terminal right now would then be done twice.
 * @param {CommandContext} ctx @param {App} app
 */
function refuseWhileOthersWork(ctx, app) {
  for (const run of app.services.engine.listRuns({ status: ['running'], limit: 500 })) {
    const row = app.services.db.get('SELECT locked_by FROM runs WHERE id = ?', [run.id]);
    const worker = /^(.*):(\d+):[0-9a-f]+$/.exec(String(row?.locked_by ?? ''));
    if (!worker || worker[1] !== os.hostname() || Number(worker[2]) === process.pid || !isAlive(Number(worker[2]))) {
      continue;
    }
    throw new ConflictError(
      `"${oneLine(run.title)}" is being worked on in another window (process ${worker[2]}). `
        + `Wait until it is done, or press Ctrl+C there; then start AutoForge again: ${ctx.cmd('start')}`,
      { runId: run.id, pid: Number(worker[2]) },
    );
  }
}

/** @type {import('./context.js').Command} */
export const startCommand = {
  name: 'start',
  summary: 'Start AutoForge: dashboard, schedules and queued work',
  details: 'Keeps running until you press Ctrl+C. Work that is interrupted continues at the next start.',
  flags: {
    port: {
      type: 'integer',
      min: 0,
      max: 65_535,
      value: 'n',
      help: 'port of the dashboard (default 4317; 0 picks a free one)',
    },
    open: { type: 'boolean', negated: true, help: 'do not open the dashboard in the browser' },
  },
  examples: ['start', 'start --port 8090', 'start --no-open'],
  async run(ctx) {
    const { out, flags, deps } = ctx;
    ensureDirs(ctx.paths);
    const lock = acquireDaemonLock(ctx.paths.lockFile);
    try {
      const interrupt = ctx.interruptible();
      const logger = createLogger({
        scope: 'forge',
        file: path.join(ctx.paths.logsDir, 'forge.log'),
        stream: out.isQuiet || out.isJson ? null : ctx.io.stderr,
      });
      out.info('Starting AutoForge. The first start takes a little longer...');
      const app = await ctx.openApp({ capabilities: true, logger });
      refuseWhileOthersWork(ctx, app);
      const { services } = app;
      const createServer = deps.createServer ?? (await import('../server/server.js')).createServer;
      const server = createServer(app, flags.port === undefined ? {} : { port: flags.port });
      // The dashboard comes first: when its port is taken, no work must have been started.
      const info = await server.start();
      const detach = services.triggers.attach();
      services.scheduler.start();

      if (!out.json({ url: info.url, port: info.port, link: info.link, pid: process.pid })) {
        out.print();
        out.print('AutoForge is running. Open this link to sign in to the dashboard:', 'bold');
        out.print(`  ${info.link}`, 'cyan');
        out.print('Keep the link to yourself: whoever has it can use AutoForge.');
        out.print('Press Ctrl+C in this window to stop.');
        out.print();
      }
      if (flags.open !== false && !interrupt.aborted) void openInBrowser(ctx, info.link);

      if (!interrupt.aborted) await waitForStop(interrupt);
      out.info('Stopping...');
      detach();
      const isClean = await shutDown(ctx, app, server);
      if (!isClean) out.warn('Not everything could be ended in time. Interrupted work continues at the next start.');
      out.info('AutoForge has stopped.');
      return 0;
    } finally {
      lock.release();
    }
  },
};

/** @param {AbortSignal} interrupt @returns {Promise<void>} */
function waitForStop(interrupt) {
  return new Promise((resolve) => {
    // Nothing else is guaranteed to keep the process alive: the timers of the scheduler do not.
    const keepAlive = setInterval(() => {}, 60_000);
    interrupt.addEventListener('abort', () => {
      clearInterval(keepAlive);
      resolve();
    }, { once: true });
  });
}

/**
 * @param {CommandContext} ctx @param {App} app @param {import('./context.js').DashboardServer} server
 * @returns {Promise<boolean>} false when the time ran out
 */
async function shutDown(ctx, app, server) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), ctx.deps.shutdownMs ?? SHUTDOWN_MS);
  });
  const work = (async () => {
    // Side by side, so that a slow browser connection does not keep runs from being put back into the queue.
    const results = await Promise.allSettled([
      server.stop(),
      app.services.engine.shutdown(),
      app.services.processes.stopAll(),
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        app.services.logger.error('problem while stopping', { error: errorMessage(result.reason) });
      }
    }
    await app.close();
    return true;
  })().catch((err) => {
    ctx.out.warn(`Problem while stopping: ${errorMessage(err)}`);
    return true;
  });
  try {
    const isClean = /** @type {boolean} */ (await Promise.race([work, limit]));
    if (!isClean) ctx.abandonApp();
    return isClean;
  } finally {
    clearTimeout(timer);
  }
}
