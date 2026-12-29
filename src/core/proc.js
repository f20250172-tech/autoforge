// @ts-check
/**
 * Child processes: the only place in AutoForge that spawns anything.
 *
 * Invariants:
 *  - No shell on POSIX. On Windows `.cmd`/`.bat` shims need cmd.exe; their arguments go through `quoteBatchArg`.
 *  - Every child leads its own process group (POSIX), so its whole tree can be signalled with `kill(-pid)`.
 *  - A tree never outlives its root process: leftovers are killed when the root exits, and everything still
 *    running is killed when AutoForge itself exits (detached children do not receive the terminal's Ctrl+C).
 *  - Children get an allowlisted environment, so AutoForge's own secrets cannot leak into generated code.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import {
  CancelledError, CommandError, ConfigError, PolicyError, TimeoutError, ValidationError, errorMessage,
} from './errors.js';
import { sleep } from './util.js';

/** @typedef {import('../types.js').CommandResult} CommandResult */
/** @typedef {import('../types.js').RunCommandOptions} RunCommandOptions */
/** @typedef {import('../types.js').ManagedProcess} ManagedProcess */
/** @typedef {Record<string, string | undefined>} EnvLike */
/** @typedef {{ code: number | null, signal: string | null }} ExitInfo */

/**
 * @typedef {object} StartProcessOptions
 * @property {string} cmd
 * @property {string[]} [args]
 * @property {string} cwd
 * @property {Record<string, string>} [env] extra variables on top of `sanitizedEnv()`
 * @property {number} [maxBufferBytes] size of the `recentOutput()` ring buffer, default 65536
 * @property {(chunk: string, stream: 'stdout' | 'stderr') => void} [onOutput]
 */

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 200_000;
const DEFAULT_RING_BYTES = 64 * 1024;
/** Time between SIGTERM and SIGKILL when a command times out or is cancelled. */
const KILL_GRACE_MS = 2_000;
/** How long to wait for a tree to disappear after SIGKILL / taskkill before giving up. */
const KILL_WAIT_MS = 5_000;
/** After the root exits, how long background children may keep the output pipes open. */
const DRAIN_MS = 1_000;
/** setTimeout overflows (and fires immediately) above this value. */
const MAX_TIMER_MS = 2_147_483_647;
/** cmd.exe rejects longer command lines. */
const MAX_CMD_LINE = 8_191;
/** Room for the path of cmd.exe and its switches. */
const CMD_OVERHEAD = 200;

/* ------------------------------------------------------------------------------------------------
 * Environment
 * ---------------------------------------------------------------------------------------------- */

const COMMON_ENV = [
  'PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG',
  'HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy',
  'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'npm_config_cafile',
  // Where the browser is that the tests of a web project open pages in.
  'AUTOFORGE_BROWSER', 'AUTOFORGE_BROWSER_SEARCH', 'CHROME_PATH', 'PLAYWRIGHT_BROWSERS_PATH',
];

const WINDOWS_ENV = [
  'SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME',
  'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ALLUSERSPROFILE', 'PUBLIC', 'ProgramFiles', 'ProgramFiles(x86)',
  'ProgramW6432', 'CommonProgramFiles', 'CommonProgramFiles(x86)', 'CommonProgramW6432', 'OS',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
];

const FIXED_ENV = {
  CI: '1',
  NO_COLOR: '1',
  FORCE_COLOR: '0',
  npm_config_update_notifier: 'false',
  npm_config_fund: 'false',
  npm_config_audit: 'false',
};

/**
 * Environment for child processes: allowlisted variables of this process, quiet/CI switches, then `extra`.
 * @param {EnvLike} [extra] wins over everything else
 * @param {{ source?: EnvLike, platform?: NodeJS.Platform }} [options] injectable for tests
 * @returns {Record<string, string>}
 */
export function sanitizedEnv(extra = {}, options = {}) {
  const source = options.source ?? process.env;
  const isWindows = (options.platform ?? process.platform) === 'win32';
  /** @param {string} name */
  const fold = (name) => (isWindows ? name.toUpperCase() : name);
  const allowed = new Set([...COMMON_ENV, ...(isWindows ? WINDOWS_ENV : [])].map(fold));
  // Keyed by folded name: Windows names are case-insensitive, and passing both `Path` and `PATH` to a child
  // would make it undefined which of them wins.
  /** @type {Map<string, [string, string]>} */
  const out = new Map();
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (allowed.has(fold(name)) || fold(name).startsWith('LC_')) out.set(fold(name), [name, value]);
  }
  for (const [name, value] of [...Object.entries(FIXED_ENV), ...Object.entries(extra)]) {
    if (value !== undefined) out.set(fold(name), [name, String(value)]);
  }
  return Object.fromEntries(out.values());
}

/**
 * @typedef {object} ChildScope what holds for every child that is started while a function runs
 * @property {Record<string, string>} [env] extra variables; those of the command itself win
 * @property {(child: { cmd: string, args: string[] }) => void} [onStart] just before it starts; when it throws, nothing is started
 * @property {(child: { cmd: string, args: string[] }) => void} [onEnd] once its whole tree is gone; must not throw
 */

/** @type {AsyncLocalStorage<ChildScope>} */
const childScope = new AsyncLocalStorage();

/**
 * Run `fn` so that the scope holds for every child process started by it, however deep in the calls.
 * @template T
 * @param {ChildScope} scope @param {() => Promise<T>} fn @returns {Promise<T>}
 */
export function withChildScope(scope, fn) {
  return childScope.run(scope, fn);
}

/** @param {EnvLike} env @param {string} name @param {boolean} isWindows */
function envValue(env, name, isWindows) {
  if (!isWindows) return env[name];
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? undefined : env[key];
}

/* ------------------------------------------------------------------------------------------------
 * Finding executables
 * ---------------------------------------------------------------------------------------------- */

/**
 * @typedef {object} ResolveOptions
 * @property {EnvLike} [env] environment whose PATH / PATHEXT is searched (default `process.env`)
 * @property {NodeJS.Platform} [platform]
 * @property {string} [cwd] base for commands given as a relative path
 * @property {(file: string) => boolean} [isExecutable]
 */

/** @param {string} file */
function isExecutablePosix(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** @param {string} file */
function isExecutableWindows(file) {
  try {
    return fs.statSync(file).isFile();
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
    // Microsoft Store aliases (python.exe in WindowsApps) are reparse points that can run but not be stat-ed.
    try {
      return !fs.lstatSync(file).isDirectory();
    } catch {
      return false;
    }
  }
}

/**
 * Absolute path of an executable, or null. A `cmd` containing a path separator is checked directly.
 * Relative PATH entries are ignored: they would let a project directory shadow real tools.
 * @param {string} cmd
 * @param {ResolveOptions} [options]
 * @returns {string | null}
 */
export function which(cmd, options = {}) {
  if (typeof cmd !== 'string' || cmd === '' || cmd.includes('\0')) return null;
  const isWindows = (options.platform ?? process.platform) === 'win32';
  const env = options.env ?? process.env;
  const p = isWindows ? path.win32 : path.posix;
  const isExecutable = options.isExecutable ?? (isWindows ? isExecutableWindows : isExecutablePosix);

  /** @type {string[]} */
  let names = [''];
  if (isWindows) {
    const exts = (envValue(env, 'PATHEXT', true) || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim());
    const usable = exts.filter((e) => /^\.[^.\s]+$/.test(e));
    // The bare name only counts when it already has an executable extension: `npm` without one is a sh script.
    const complete = usable.some((e) => e.toLowerCase() === p.extname(cmd).toLowerCase());
    names = [...(complete ? [''] : []), ...usable];
  }

  /** @param {string} base */
  const find = (base) => {
    const ext = names.find((e) => isExecutable(base + e));
    return ext === undefined ? null : base + ext;
  };

  // `C:tool` is drive-relative, so on Windows a colon also makes it a path.
  if (isWindows ? /[\\/:]/.test(cmd) : cmd.includes('/')) return find(p.resolve(options.cwd ?? process.cwd(), cmd));
  for (const entry of (envValue(env, 'PATH', isWindows) ?? '').split(p.delimiter)) {
    const dir = isWindows ? entry.trim().replace(/^"(.*)"$/, '$1') : entry;
    if (!p.isAbsolute(dir)) continue;
    const found = find(p.join(dir, cmd));
    if (found) return found;
  }
  return null;
}

/**
 * Quote one argument for a batch file started through `cmd.exe /e:ON /v:OFF /d /s /c`.
 *
 * The text is parsed three times — by cmd.exe, by the batch file when it expands `%*`, and by the C runtime of the
 * final program — and has to survive all of them:
 *  - the argument is always inside double quotes, where `& | < > ( ) ^` and spaces are inert;
 *  - `"` becomes `""`, which keeps cmd's quote state "open" in every pass and is one literal quote for the C runtime
 *    (`\"` would close cmd's quotes and allow injection);
 *  - `%` cannot be escaped on a cmd command line, and variables expand even inside quotes. `%%cd:~,%` leaves the
 *    first `%` alone and expands the zero-length substring of the always-defined `cd` to nothing;
 *  - backslashes are doubled before a quote (including the closing one), as the C runtime requires;
 *  - NUL and line breaks cannot be represented (a line break ends the command), so they are refused.
 * @param {string} arg
 * @returns {string}
 */
export function quoteBatchArg(arg) {
  if (/[\0\r\n]/.test(arg)) {
    throw new PolicyError(
      'An argument for a Windows batch command (.cmd/.bat) contains a line break or NUL character, which cannot be '
      + 'passed safely. Put the text in a file and pass the file name instead.',
    );
  }
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1""')
    .replace(/(\\+)$/, '$1$1')
    .replace(/%/g, '%%cd:~,%');
  return `"${escaped}"`;
}

/** Fixed system locations, so that a planted cmd.exe / taskkill.exe in PATH is never used. @param {string} exe */
function windowsSystemExe(exe) {
  return path.win32.join(envValue(process.env, 'SystemRoot', true) || 'C:\\Windows', 'System32', exe);
}

/**
 * Turn a command into what `spawn` needs, or null when the executable does not exist (Windows only; on POSIX the
 * command is passed through and the operating system reports a missing file).
 * @param {string} cmd
 * @param {string[]} args
 * @param {ResolveOptions} [options]
 * @returns {{ file: string, args: string[], verbatim: boolean } | null}
 */
export function resolveSpawn(cmd, args, options = {}) {
  if ((options.platform ?? process.platform) !== 'win32') return { file: cmd, args, verbatim: false };
  const file = which(cmd, { ...options, platform: 'win32' });
  if (!file) return null;
  if (!/\.(cmd|bat)$/i.test(file)) return { file, args, verbatim: false };
  if (/^[\\/]{2}/.test(options.cwd ?? '')) {
    // cmd.exe silently switches to the Windows directory when started in a UNC path.
    throw new ConfigError(
      `Cannot run ${cmd} in the network folder ${options.cwd}: Windows batch commands need a drive letter. `
      + 'Map the folder to a drive, or move the project to a local disk.',
    );
  }
  // Checked before quoting too, so that quoting never has to work through megabytes.
  const line = args.join(' ').length < MAX_CMD_LINE ? [file, ...args].map(quoteBatchArg).join(' ') : null;
  if (line === null || line.length > MAX_CMD_LINE - CMD_OVERHEAD) {
    throw new ValidationError(
      `The command line for ${cmd} is too long for a Windows batch command (limit: ${MAX_CMD_LINE} characters). `
      + 'Pass long values in a file instead.',
    );
  }
  return {
    file: windowsSystemExe('cmd.exe'),
    args: ['/e:ON', '/v:OFF', '/d', '/s', '/c', `"${line}"`],
    verbatim: true,
  };
}

/* ------------------------------------------------------------------------------------------------
 * Killing process trees
 * ---------------------------------------------------------------------------------------------- */

/**
 * @typedef {object} KillTreeOptions
 * @property {number} [graceMs] time between SIGTERM and SIGKILL, default 3000 (Windows always kills at once)
 * @property {NodeJS.Platform} [platform]
 * @property {(pid: number, signal: NodeJS.Signals | 0) => unknown} [kill]
 * @property {(pid: number) => Promise<void>} [taskkill]
 */

/** @param {number} pid @returns {{ file: string, args: string[] }} */
export function taskkillCommand(pid) {
  return { file: windowsSystemExe('taskkill.exe'), args: ['/pid', String(pid), '/T', '/F'] };
}

/** Failures are not reported here: the caller checks whether the process is gone. @param {number} pid */
function runTaskkill(pid) {
  const { file, args } = taskkillCommand(pid);
  return /** @type {Promise<void>} */ (new Promise((resolve) => {
    const child = spawn(file, args, { stdio: 'ignore', windowsHide: true, timeout: 10_000 });
    child.once('error', () => resolve());
    child.once('close', () => resolve());
  }));
}

/** @param {() => boolean} condition @param {number} ms */
async function pollUntil(condition, ms) {
  const deadline = performance.now() + ms;
  let delay = 5;
  while (!condition()) {
    if (performance.now() >= deadline) return false;
    await sleep(delay);
    delay = Math.min(delay * 2, 100);
  }
  return true;
}

/**
 * Whether a process or group consists of zombies only. Orphans stay zombies until init reaps them, which takes
 * seconds under some init systems and never happens in containers without one; `kill` cannot tell the difference.
 * @param {number} target pid, or negative process group id
 */
function isZombieOnLinux(target) {
  /** @param {string} pid */
  const isLiveMember = (pid) => {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'latin1');
      // `pid (name) state ppid pgrp …`; the name may itself contain spaces and parentheses.
      const [state, , group] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return state !== 'Z' && state !== 'X' && (target > 0 || Number(group) === -target);
    } catch {
      return false; // it ended in the meantime
    }
  };
  try {
    return !(target > 0 ? [String(target)] : fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))).some(isLiveMember);
  } catch {
    return false; // no /proc: rely on kill alone
  }
}

/**
 * Terminate a process and everything it started.
 * On POSIX the whole tree is reached only for processes started by this module (group leaders); for any other pid
 * just that process is terminated.
 * @param {number} pid
 * @param {KillTreeOptions} [options]
 * @returns {Promise<boolean>} true once it is gone (also when it never existed), false when it could not be killed
 */
export async function killTree(pid, options = {}) {
  // kill(0), kill(-1) and kill(1) address our own group, every process and init.
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) {
    throw new ValidationError(`Refusing to kill process id ${pid}: it is not a child process.`);
  }
  const graceMs = options.graceMs ?? 3_000;
  const kill = options.kill ?? ((/** @type {number} */ id, /** @type {any} */ sig) => process.kill(id, sig));

  /** @param {number} target @param {NodeJS.Signals | 0} sig @returns {boolean} whether something is still there */
  const send = (target, sig) => {
    try {
      kill(target, sig);
      return true;
    } catch (err) {
      // For a group, macOS answers EPERM when only zombies are left.
      return err.code === 'EPERM' && target > 0;
    }
  };

  if ((options.platform ?? process.platform) === 'win32') {
    if (!send(pid, 0)) return true;
    await (options.taskkill ?? runTaskkill)(pid);
    if (send(pid, 0)) send(pid, 'SIGKILL');
    return pollUntil(() => !send(pid, 0), KILL_WAIT_MS);
  }

  const target = send(-pid, 0) ? -pid : pid;
  const isGone = () => !send(target, 0) || (process.platform === 'linux' && !options.kill && isZombieOnLinux(target));
  if (isGone()) return true;
  if (graceMs > 0) {
    if (!send(target, 'SIGTERM')) return true;
    if (await pollUntil(isGone, graceMs)) return true;
  }
  send(target, 'SIGKILL');
  return pollUntil(isGone, KILL_WAIT_MS);
}

/** Root pids of all running trees; the exit hook exists only while this is not empty. @type {Set<number>} */
const liveTrees = new Set();

function killAllOnExit() {
  for (const pid of liveTrees) {
    try {
      if (process.platform === 'win32') {
        const { file, args } = taskkillCommand(pid);
        spawnSync(file, args, { stdio: 'ignore', windowsHide: true, timeout: 5_000 });
      } else {
        process.kill(-pid, 'SIGKILL');
      }
    } catch {
      // Already gone; the process is exiting and there is nobody left to tell.
    }
  }
}

/** @param {number} pid */
function trackTree(pid) {
  if (liveTrees.size === 0) process.on('exit', killAllOnExit);
  liveTrees.add(pid);
}

/** @param {number} pid */
function untrackTree(pid) {
  if (liveTrees.delete(pid) && liveTrees.size === 0) process.off('exit', killAllOnExit);
}

/* ------------------------------------------------------------------------------------------------
 * Spawning
 * ---------------------------------------------------------------------------------------------- */

/** @param {{ cmd: string, args?: string[], cwd: string }} options */
function checkCommandOptions(options) {
  const { cmd, args = [], cwd } = options;
  if (typeof cmd !== 'string' || cmd.trim() === '' || cmd.includes('\0')) {
    throw new ValidationError('Cannot run a command without a valid executable name.');
  }
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string' || a.includes('\0'))) {
    throw new ValidationError(`The arguments for ${cmd} must be a list of strings without NUL characters.`);
  }
  let isDir = false;
  try {
    isDir = typeof cwd === 'string' && cwd !== '' && fs.statSync(cwd).isDirectory();
  } catch {
    // Reported below; without this check spawn would blame the executable for a missing directory.
  }
  if (!isDir) {
    throw new ConfigError(`Cannot run ${cmd}: the working directory ${cwd} does not exist or is not a folder.`, {
      cwd: String(cwd),
    });
  }
}

/** @param {string} cmd @param {any} [err] */
function spawnFailureText(cmd, err) {
  if (!err || err.code === 'ENOENT') {
    return `Could not start "${cmd}": the executable (or the interpreter of the script) was not found. `
      + 'Install it, or make sure it is on the PATH.';
  }
  if (err.code === 'EACCES') return `Could not start "${cmd}": permission denied. The file is not executable.`;
  return `Could not start "${cmd}": ${errorMessage(err)}`;
}

/**
 * Start a child and follow it until its whole tree is gone. Shared by runCommand and startProcess.
 * @param {{ cmd: string, args?: string[], cwd: string, env?: Record<string, string>, stdin?: string }} options
 * @param {(text: string, stream: 'stdout' | 'stderr') => void} onText must not throw
 */
function launch(options, onText) {
  checkCommandOptions(options);
  const { cmd, args = [], cwd } = options;
  const scope = childScope.getStore();
  const env = sanitizedEnv({ ...scope?.env, ...options.env });
  const about = { cmd, args };
  const resolved = resolveSpawn(cmd, args, { env, cwd });
  scope?.onStart?.(about);

  /** @type {(info: ExitInfo & { failure: string | null }) => void} */
  let resolveDone = () => {};
  /** @type {Promise<ExitInfo & { failure: string | null }>} */
  const done = new Promise((resolve) => {
    resolveDone = (info) => {
      scope?.onEnd?.(about);
      resolve(info);
    };
  });
  /** @type {ExitInfo | null} */
  let exit = null;
  /** @type {Promise<boolean> | null} */
  let killing = null;
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null;
  /** @type {any} */
  let spawnError = null;

  if (resolved) {
    try {
      child = spawn(resolved.file, resolved.args, {
        cwd,
        env,
        detached: process.platform !== 'win32',
        windowsHide: true,
        windowsVerbatimArguments: resolved.verbatim,
        stdio: [options.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      spawnError = err; // e.g. E2BIG; most other failures arrive as an 'error' event
    }
  }
  const pid = child?.pid;

  if (!child || pid === undefined) {
    /** @param {any} err */
    const fail = (err) => resolveDone({ code: null, signal: null, failure: spawnFailureText(cmd, err) });
    if (child) child.once('error', fail);
    else fail(spawnError);
    return { pid: undefined, done, hasExited: () => true, kill: () => Promise.resolve(true) };
  }

  const running = child;
  let finished = false;
  trackTree(pid);

  /** @param {number} graceMs */
  const kill = (graceMs) => {
    if (finished) return Promise.resolve(true); // the pid may already belong to somebody else
    killing ??= killTree(pid, { graceMs }).then((gone) => {
      if (!gone && !exit) void finish(); // unkillable (e.g. stuck in a driver): do not hang the caller
      return gone;
    });
    return killing;
  };

  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
  /** @type {NodeJS.Timeout | undefined} */
  let drainTimer;
  const finish = async () => {
    if (finished) return;
    finished = true;
    clearTimeout(drainTimer);
    // The root is gone; whatever it left behind must go too. `killing` keeps its own, possibly longer, grace.
    if (exit && process.platform !== 'win32') await (killing ?? killTree(pid, { graceMs: DRAIN_MS }));
    untrackTree(pid);
    for (const name of /** @type {const} */ (['stdout', 'stderr'])) {
      const stream = running[name];
      // A process that left the group can hold the pipe open for ever.
      stream?.removeAllListeners('data');
      stream?.destroy();
      const rest = decoders[name].end();
      if (rest) onText(rest, name);
    }
    resolveDone({ code: exit?.code ?? null, signal: exit?.signal ?? null, failure: null });
  };

  for (const name of /** @type {const} */ (['stdout', 'stderr'])) {
    running[name]?.on('data', (/** @type {Buffer} */ chunk) => {
      const text = decoders[name].write(chunk);
      if (text) onText(text, name);
    });
    running[name]?.on('error', () => {}); // a broken pipe is followed by 'close', which is what matters
  }
  if (running.stdin) {
    running.stdin.on('error', () => {}); // EPIPE: the child is free not to read its input
    running.stdin.end(options.stdin);
  }
  running.on('error', () => {}); // only failed kill/send can arrive once there is a pid
  running.once('exit', (code, signal) => {
    exit = { code, signal };
    drainTimer = setTimeout(() => void finish(), DRAIN_MS);
  });
  running.once('close', () => void finish());

  return { pid, done, hasExited: () => exit !== null || finished, kill };
}

/** @param {string} text @param {number} maxBytes longest prefix of at most maxBytes that splits no character */
function utf8Prefix(text, maxBytes) {
  const bytes = Buffer.from(text);
  return bytes.length <= maxBytes ? text : new StringDecoder('utf8').write(bytes.subarray(0, maxBytes));
}

/** @param {string} text @param {number} maxBytes longest suffix of at most maxBytes that splits no character */
function utf8Suffix(text, maxBytes) {
  const bytes = Buffer.from(text);
  let start = Math.max(0, bytes.length - maxBytes);
  while (start > 0 && start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString('utf8');
}

/**
 * Run a command to completion.
 * Resolves for every outcome of the command itself (non-zero exit, timeout, missing executable). Rejects with
 * ConfigError (bad cwd), ValidationError / PolicyError (unusable arguments), CancelledError (options.signal), or
 * whatever `onOutput` threw. In all cases the process tree is gone by then.
 * @param {RunCommandOptions} options
 * @returns {Promise<CommandResult>}
 */
export async function runCommand(options) {
  const { cmd, signal, onOutput, timeoutMs = DEFAULT_TIMEOUT_MS, maxOutputBytes = DEFAULT_MAX_OUTPUT_BYTES } = options;
  if (!(timeoutMs > 0)) throw new ValidationError(`The timeout for ${cmd} must be a positive number of milliseconds.`);
  if (!(maxOutputBytes >= 0)) throw new ValidationError(`The output limit for ${cmd} must not be negative.`);
  if (signal?.aborted) throw new CancelledError(`Cancelled before running ${cmd}`);

  const startedAt = performance.now();
  /** @type {{ stdout: string[], stderr: string[], output: string[] }} */
  const parts = { stdout: [], stderr: [], output: [] };
  let room = maxOutputBytes;
  let truncated = false;
  let timedOut = false;
  let aborted = false;
  /** @type {{ error: unknown } | null} */
  let callbackFailure = null;

  const proc = launch(options, (text, stream) => {
    if (!truncated) {
      const kept = utf8Prefix(text, room);
      truncated = kept.length < text.length;
      room -= Buffer.byteLength(kept);
      parts[stream].push(kept);
      parts.output.push(kept);
    }
    if (!onOutput || callbackFailure) return;
    try {
      onOutput(text, stream);
    } catch (error) {
      callbackFailure = { error };
      void proc.kill(KILL_GRACE_MS);
    }
  });

  const timer = setTimeout(() => {
    if (proc.hasExited()) return;
    timedOut = true;
    void proc.kill(KILL_GRACE_MS);
  }, Math.min(timeoutMs, MAX_TIMER_MS));
  const onAbort = () => {
    aborted = true;
    void proc.kill(KILL_GRACE_MS);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const { code, signal: exitSignal, failure } = await proc.done;
  clearTimeout(timer);
  signal?.removeEventListener('abort', onAbort);

  if (callbackFailure) throw /** @type {{ error: unknown }} */ (callbackFailure).error;
  if (aborted) throw new CancelledError(`Cancelled while running ${cmd}`);
  return {
    code,
    signal: exitSignal,
    stdout: parts.stdout.join(''),
    stderr: failure ?? parts.stderr.join(''),
    output: failure ?? parts.output.join(''),
    timedOut,
    truncated,
    spawnFailed: failure !== null,
    durationMs: Math.round(performance.now() - startedAt),
  };
}

/**
 * Start a long-running process (a server). Throws ConfigError when `cwd` does not exist. A missing executable does
 * not throw: `exited` resolves with code null and `recentOutput()` explains the problem.
 * @param {StartProcessOptions} options
 * @returns {ManagedProcess}
 */
export function startProcess(options) {
  const { cmd, args, cwd, env, maxBufferBytes = DEFAULT_RING_BYTES } = options;
  let onOutput = options.onOutput;
  let recent = '';

  const proc = launch({ cmd, args, cwd, env }, (text, stream) => {
    recent += text;
    // Trim rarely (amortised O(1)); a UTF-16 unit is at least one byte, so this never drops too much.
    if (recent.length > maxBufferBytes * 2) recent = recent.slice(recent.length - maxBufferBytes);
    try {
      onOutput?.(text, stream);
    } catch (err) {
      // There is no caller to reject; a broken listener must take down neither the server nor AutoForge.
      onOutput = undefined;
      process.emitWarning(`Output listener of "${cmd}" failed and was removed: ${errorMessage(err)}`);
    }
  });

  const exited = proc.done.then(({ code, signal, failure }) => {
    if (failure) recent += failure;
    return { code, signal };
  });

  return {
    pid: proc.pid,
    startedAt: Date.now(),
    exited,
    recentOutput: () => utf8Suffix(recent, maxBufferBytes),
    isRunning: () => !proc.hasExited(),
    stop: async (graceMs = 3_000) => {
      if (!proc.hasExited()) {
        const gone = await proc.kill(graceMs);
        if (!gone && !proc.hasExited()) {
          throw new CommandError(
            `Could not stop "${cmd}" (process ${proc.pid}). End it with the system's task manager.`,
            { pid: proc.pid },
          );
        }
      }
      await exited;
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Ports
 * ---------------------------------------------------------------------------------------------- */

/**
 * A TCP port that was free on 127.0.0.1 a moment ago. Another process can still take it before you do.
 * @returns {Promise<number>}
 */
export function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {net.AddressInfo} */ (server.address());
      server.close(() => resolve(port));
    });
  });
}

/** @param {number} port @param {string} host @param {number} timeoutMs @param {AbortSignal} [signal] */
function canConnect(port, host, timeoutMs, signal) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const timer = setTimeout(() => settle(false), timeoutMs);
    const onAbort = () => settle(false);
    /** @param {boolean} ok */
    const settle = (ok) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => settle(true));
    socket.on('error', () => settle(false));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Resolve as soon as a TCP connection to the port succeeds.
 * @param {number} port
 * @param {{ host?: string, timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<void>} rejects with TimeoutError, or CancelledError when `signal` aborts
 */
export async function waitForPort(port, options = {}) {
  const { host = '127.0.0.1', timeoutMs = 15_000, signal } = options;
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new ValidationError(`Invalid TCP port: ${port}`);
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) throw new CancelledError(`Cancelled while waiting for ${host}:${port}`);
    const attemptMs = Math.max(1, Math.min(1_000, deadline - performance.now()));
    if (await canConnect(port, host, attemptMs, signal)) return;
    const left = deadline - performance.now();
    if (left <= 0) {
      throw new TimeoutError(`Nothing accepted connections on ${host}:${port} within ${timeoutMs} ms.`, { host, port });
    }
    await sleep(Math.min(100, left), signal);
  }
}

/** @param {number} pid */
export function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // it exists but belongs to somebody else
  }
}
