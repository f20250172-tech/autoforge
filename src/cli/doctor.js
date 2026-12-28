// @ts-check
/** forge doctor: is everything there that AutoForge needs, and if not, what to do about it. */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { findProjectBrowser } from '../builder/browser.js';
import { openDb } from '../core/db.js';
import { errorMessage } from '../core/errors.js';
import { ensureDirs } from '../core/paths.js';
import { runCommand } from '../core/proc.js';
import { LLM_ROLES } from '../core/schema.js';
import { getSetting } from '../core/settings.js';
import { clockText } from '../llm/route-state.js';
import { findDaemon } from './follow.js';
import { oneLine } from './output.js';
import { checkProvider, restingRoutes } from './provider-setup.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/**
 * `fail` is only used for things AutoForge cannot work without; it makes the exit code 1.
 * @typedef {{ id: string, title: string, status: 'ok' | 'warn' | 'fail', detail: string, fix?: string }} Check
 */

/** The SQLite inside older versions, and inside every 23, has no full-text search. */
export const MIN_NODE = [22, 16];
const LOW_DISK_BYTES = 1024 ** 3;
const LONG_REST_MS = 30 * 60_000;

/** @param {string} version such as `22.16.0` */
export function isNodeSupported(version) {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number);
  return major > 23 || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
}

/** @returns {Check} */
function checkNode() {
  const { node } = process.versions;
  const isOk = isNodeSupported(node);
  return {
    id: 'node', title: 'Node.js', status: isOk ? 'ok' : 'fail', detail: `version ${node}`,
    ...(isOk ? {} : { fix: `Install version ${MIN_NODE.join('.')} or newer from https://nodejs.org` }),
  };
}

/** @returns {Check} */
function checkSqlite() {
  try {
    const db = openDb(':memory:');
    try {
      db.exec('CREATE VIRTUAL TABLE probe USING fts5 (text)');
    } finally {
      db.close();
    }
    return { id: 'sqlite', title: 'Database engine', status: 'ok', detail: 'SQLite with full-text search' };
  } catch (err) {
    return {
      id: 'sqlite', title: 'Database engine', status: 'fail', detail: errorMessage(err),
      fix: 'This Node.js was built without the full SQLite. Install the official version from https://nodejs.org',
    };
  }
}

/** @param {string} id @param {string} title @param {string} dir @param {string} variable @returns {Check} */
function checkWritable(id, title, dir, variable) {
  const probe = path.join(dir, `.write-test-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'test', { flag: 'w' });
    fs.rmSync(probe, { force: true });
    return { id, title, status: 'ok', detail: `${dir} is writable` };
  } catch (err) {
    return {
      id,
      title,
      status: 'fail',
      detail: errorMessage(err),
      fix: `Make ${dir} writable, or set ${variable} to another folder.`,
    };
  }
}

/** @param {CommandContext} ctx @returns {Check} */
function checkDisk(ctx) {
  try {
    const { bavail, bsize } = fs.statfsSync(ctx.paths.home);
    const free = bavail * bsize;
    const detail = `${(free / 1024 ** 3).toFixed(1)} GB free`;
    if (free >= LOW_DISK_BYTES) return { id: 'disk', title: 'Disk space', status: 'ok', detail };
    return {
      id: 'disk',
      title: 'Disk space',
      status: 'warn',
      detail,
      fix: 'Free some space; builds with many packages need about 1 GB.',
    };
  } catch (err) {
    return { id: 'disk', title: 'Disk space', status: 'warn', detail: `could not be read: ${errorMessage(err)}` };
  }
}

/** @param {CommandContext} ctx @returns {Promise<Check>} */
async function checkGit(ctx) {
  const result = await runCommand({ cmd: 'git', args: ['--version'], cwd: ctx.paths.home, timeoutMs: 10_000 });
  if (result.code === 0) return { id: 'git', title: 'Git (optional)', status: 'ok', detail: oneLine(result.stdout) };
  return {
    id: 'git', title: 'Git (optional)', status: 'warn', detail: 'not found',
    fix: 'Builds work without it, but cannot go back to an earlier state as precisely. Get it from https://git-scm.com',
  };
}

/**
 * The browser for the page checks of built websites, asked the way a build asks: with the code of an installed starter.
 * @param {CommandContext} ctx @returns {Promise<Check[]>} none when no starter opens pages
 */
async function checkBrowser(ctx) {
  const base = { id: 'browser', title: 'Browser for page checks' };
  const dir = path.join(ctx.paths.root, 'starters');
  const starters = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  for (const name of starters) {
    try {
      const browser = await findProjectBrowser(path.join(dir, name, 'template'), ctx.interruptible());
      if (browser === undefined) continue;
      if (browser) return [{ ...base, status: 'ok', detail: browser }];
      return [{
        ...base, status: 'warn', detail: 'none found that starts. Websites can be built, but nobody tries their pages, so they are not called verified',
        fix: 'Install Chrome, Edge or Chromium. If one is installed in an unusual place, name its program in the variable AUTOFORGE_BROWSER.',
      }];
    } catch (err) {
      ctx.interruptible().throwIfAborted();
      return [{ ...base, status: 'warn', detail: errorMessage(err) }];
    }
  }
  return [];
}

/** @param {number} port @param {string} host @returns {Promise<NodeJS.ErrnoException | null>} why it cannot be used */
function tryPort(port, host) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', (err) => resolve(err));
    server.listen(port, host, () => server.close(() => resolve(null)));
  });
}

/** @param {CommandContext} ctx @param {App} app @returns {Promise<Check>} */
async function checkPort(ctx, app) {
  const { host, port } = getSetting(app.services.settings, 'server');
  const base = { id: 'port', title: 'Dashboard port' };
  const problem = await tryPort(port, host);
  if (!problem) return { ...base, status: 'ok', detail: `${port} is free` };
  if (problem.code === 'EADDRINUSE' && findDaemon(ctx)) {
    return { ...base, status: 'ok', detail: `${port} is in use, and AutoForge is running` };
  }
  return {
    ...base, status: 'warn', detail: problem.code === 'EADDRINUSE'
      ? `${port} is used by another program`
      : errorMessage(problem),
    fix: `Use another one: ${ctx.cmd(`start --port ${port < 65_535 ? port + 1 : 4318}`)}`,
  };
}

/** @param {CommandContext} ctx @returns {Check} */
function checkDaemon(ctx) {
  const daemon = findDaemon(ctx);
  return {
    id: 'daemon', title: 'AutoForge', status: 'ok',
    detail: daemon ? `running (process ${daemon.pid})` : `not running; start it with: ${ctx.cmd('start')}`,
  };
}

/** @param {CommandContext} ctx @param {App} app @returns {Promise<Check[]>} */
async function checkProviders(ctx, app) {
  const providers = app.providers.list().filter((p) => p.enabled);
  if (providers.length === 0) {
    return [
      {
        id: 'providers',
        title: 'Model providers',
        status: 'warn',
        detail: 'none set up',
        fix: `Add one with: ${ctx.cmd('setup')}`,
      },
    ];
  }
  const checks = await Promise.all(providers.map(async (provider) => {
    const { ok, detail } = await checkProvider(ctx, app, provider);
    return /** @type {Check} */ ({
      id: `provider:${provider.id}`, title: provider.label, status: ok ? 'ok' : 'warn', detail,
      ...(ok
        ? {}
        : {
          fix: 'Start the server if it runs on this computer, or correct the address or key: '
            + ctx.cmd('providers add'),
        }),
    });
  }));
  const routes = getSetting(app.services.settings, 'llm.routes');
  const missing = LLM_ROLES.filter((role) => !(routes[role]?.length > 0));
  // A role without a model of its own borrows one from another role, so only "none at all" is a problem.
  const isEmpty = missing.length === LLM_ROLES.length;
  const detail = missing.length === 0 ? 'every kind of work has a model' : `no own model for: ${missing.join(', ')}`;
  checks.push({
    id: 'routes', title: 'Model choice', status: isEmpty ? 'warn' : 'ok', detail,
    ...(isEmpty ? { fix: `Test the providers, which also chooses models: ${ctx.cmd('providers test')}` } : {}),
  });
  const resting = restingRoutes(ctx, app);
  // A short pause after an overload ends by itself and is nothing to act on.
  const notable = resting.routes.filter((r) => r.state !== 'resting' || (r.until ?? 0) - ctx.now() > LONG_REST_MS);
  if (notable.length > 0) {
    checks.push({
      id: 'models', title: 'Models that are not used now', status: 'warn', detail: notable.map((r) => r.text).join('; '),
      fix: resting.fix,
    });
  }
  return checks;
}

/** @param {App} app @returns {Check[]} */
function checkCapabilities(app) {
  const registry = /** @type {import('../capabilities/registry.js').FullRegistry} */ (app.services.capabilities);
  const repairs = registry.repairFolders();
  if (repairs.length === 0) return [];
  const list = repairs.map((r) => `${r.name} ${r.version} (${clockText(r.at, app.services.clock.now())})`).join(', ');
  return [{
    id: 'capabilities', title: 'Capabilities', status: 'ok',
    detail: `repaired after an interrupted installation, their own files are in use again: ${list}. `
      + 'If you wanted the new version, install it again.',
  }];
}

/** @param {CommandContext} ctx @returns {Promise<Check[]>} */
async function runChecks(ctx) {
  const checks = [checkNode(), checkSqlite()];
  try {
    ensureDirs(ctx.paths);
  } catch (err) {
    return [
      ...checks,
      {
        id: 'data',
        title: 'Data folder',
        status: 'fail',
        detail: errorMessage(err),
        fix: 'Set FORGE_HOME and FORGE_PROJECTS to folders you may write to.',
      },
    ];
  }
  checks.push(
    checkWritable('data', 'Data folder', ctx.paths.home, 'FORGE_HOME'),
    checkWritable('projects', 'Projects folder', ctx.paths.projectsDir, 'FORGE_PROJECTS'),
    checkDisk(ctx),
    await checkGit(ctx),
    ...(await checkBrowser(ctx)),
    checkDaemon(ctx),
  );
  if (checks.some((c) => c.status === 'fail')) return checks; // the app could not be opened
  try {
    const app = await ctx.openApp();
    checks.push(
      { id: 'database', title: 'Database', status: 'ok', detail: ctx.paths.dbFile },
      await checkPort(ctx, app),
      ...(await checkProviders(ctx, app)),
      ...checkCapabilities(app),
    );
  } catch (err) {
    ctx.interruptible().throwIfAborted();
    checks.push({
      id: 'database', title: 'Database', status: 'fail', detail: errorMessage(err),
      fix: `If the file is damaged, restore ${ctx.paths.home} from a backup, `
        + 'or start fresh with another folder: --home <dir>',
    });
  }
  return checks;
}

/** @type {import('./context.js').Command} */
export const doctorCommand = {
  name: 'doctor',
  summary: 'Check the installation and say how to fix problems',
  examples: ['doctor', 'doctor --json'],
  async run(ctx) {
    const { out } = ctx;
    const checks = await runChecks(ctx);
    const isOk = checks.every((c) => c.status !== 'fail');
    if (out.json({ ok: isOk, checks })) return isOk ? 0 : 1;
    const labels = { ok: '[ ok ]', warn: '[note]', fail: '[FAIL]' };
    const styles = /** @type {const} */ ({ ok: 'green', warn: 'yellow', fail: 'red' });
    for (const check of checks) {
      out.print(`${labels[check.status]} ${check.title}: ${check.detail}`, styles[check.status]);
      if (check.fix) out.print(`       What to do: ${check.fix}`);
    }
    out.print();
    const notes = checks.filter((c) => c.status === 'warn').length;
    if (!isOk) out.print('AutoForge cannot work until the points marked [FAIL] are fixed.', 'red');
    else out.print(
      notes === 0
        ? 'Everything is fine.'
        : `AutoForge can work. ${notes} point${notes === 1 ? '' : 's'} marked [note] could be better.`,
      'green',
    );
    return isOk ? 0 : 1;
  },
};
