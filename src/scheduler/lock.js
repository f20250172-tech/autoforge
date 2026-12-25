// @ts-check
/**
 * One daemon per data directory, guarded by a lock file with the holder's process id.
 *
 * Nothing removes the file when a daemon is killed or the power fails, so a starter has to recognise locks whose
 * holder is gone. Everything is synchronous: the lock must also be released from a process 'exit' handler.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConfigError, ConflictError, errorMessage } from '../core/errors.js';
import { safeJsonParse } from '../core/util.js';

/**
 * Content of the lock file. `bootId` / `uptime` say in which session of the operating system the lock was taken:
 * after a reboot the holder's pid may belong to an unrelated process.
 * @typedef {{ pid: number, startedAt: number, host: string, bootId?: string, uptime?: number }} LockInfo
 */

/**
 * @typedef {object} LockOptions
 * @property {(pid: number) => boolean} [isAlive]
 * @property {string} [host] injectable for tests, like the rest below
 * @property {() => number} [now]
 * @property {string} [bootId]
 * @property {number} [uptime] seconds since the operating system started
 */

/** A lock from another computer (shared folder, renamed machine) cannot be checked; it expires instead. */
const FOREIGN_LOCK_MS = 24 * 3600_000;
/** Slack for comparing uptimes: some systems derive it from an adjustable clock. */
const UPTIME_SLACK_S = 60;
/** How long to wait for another starter that is just writing or replacing the lock. */
const SETTLE_MS = 5_000;
/** A lock file without valid content is one being written, or, after this time, one damaged by a crash. */
const UNREADABLE_MS = 500;
/** A takeover lasts milliseconds; an older guard file was left by a crash. */
const STALE_GUARD_MS = 10_000;
const POLL_MS = 25;

/** `<pid> <file>` of the locks this process holds. @type {Set<string>} */
const held = new Set();

/**
 * Take the daemon lock. It is released by `release()` (safe to repeat) or when this process exits.
 * @param {string} lockFile
 * @param {LockOptions & { pid?: number }} [options]
 * @returns {{ release(): void }}
 * @throws {ConflictError} naming the process that holds the lock
 * @throws {ConfigError} when the lock file cannot be written
 */
export function acquireDaemonLock(lockFile, options = {}) {
  const file = path.resolve(lockFile);
  const { pid = process.pid } = options;
  const { host, now, bootId, uptime } = environment(options);
  /** @type {LockInfo} */
  const mine = { pid, startedAt: now(), host, ...(bootId ? { bootId } : {}), uptime };

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const deadline = performance.now() + SETTLE_MS;
    while (!createLock(file, mine)) {
      const lock = readSettled(file);
      if (lock === 'missing') continue;
      if (lock !== 'invalid' && isHeld(file, lock, { ...options, pid })) throw conflict(file, lock);
      if (replaceStaleLock(file, mine, { ...options, pid })) break;
      if (performance.now() > deadline) {
        throw new ConflictError(`Another AutoForge process is starting right now (lock file ${file}). Try again.`, {
          lockFile: file,
        });
      }
      pause(POLL_MS);
    }
  } catch (err) {
    if (err instanceof ConflictError) throw err;
    throw new ConfigError(`Cannot create the lock file ${file}: ${errorMessage(err)}. Make its folder writable.`, {
      lockFile: file,
      reason: err.code,
    });
  }

  const key = `${pid} ${file}`;
  held.add(key);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    held.delete(key);
    process.off('exit', release);
    try {
      const lock = readLock(file);
      if (typeof lock === 'object' && lock.pid === pid && lock.host === host) fs.unlinkSync(file);
    } catch {
      // Harmless: once this process is gone, the next start recognises the file as stale.
    }
  };
  process.on('exit', release);
  return { release };
}

/**
 * Who holds the lock, for the CLI.
 * @param {string} lockFile
 * @param {LockOptions} [options]
 * @returns {{ pid: number, startedAt: number, host: string, alive: boolean } | null} null when there is no (valid)
 *   lock; `alive: false` for a stale lock, which the next daemon replaces
 */
export function readDaemonLock(lockFile, options = {}) {
  const lock = readLock(path.resolve(lockFile));
  if (typeof lock !== 'object') return null;
  const { pid, startedAt, host } = lock;
  return { pid, startedAt, host, alive: holderIsAlive(lock, options) };
}

/* ── is the holder still there? ─────────────────────────────────────────────────────────────── */

/** @param {LockOptions} options */
function environment(options) {
  return {
    host: options.host ?? os.hostname(),
    now: options.now ?? Date.now,
    bootId: options.bootId ?? readBootId(),
    uptime: options.uptime ?? os.uptime(),
    isAlive: options.isAlive ?? processExists,
  };
}

/** @param {LockInfo} lock @param {LockOptions} options */
function holderIsAlive(lock, options) {
  const { host, now, bootId, uptime, isAlive } = environment(options);
  if (lock.host !== host) return now() - lock.startedAt <= FOREIGN_LOCK_MS;
  if (lock.bootId && bootId ? lock.bootId !== bootId : (lock.uptime ?? 0) > uptime + UPTIME_SLACK_S) return false;
  return isAlive(lock.pid);
}

/** @param {string} file @param {LockInfo} lock @param {LockOptions & { pid: number }} options */
function isHeld(file, lock, options) {
  // Our own pid on a lock we do not hold: a restarted container gives the daemon the same pid every time.
  if (lock.pid === options.pid && lock.host === environment(options).host) return held.has(`${lock.pid} ${file}`);
  return holderIsAlive(lock, options);
}

/** @param {number} pid */
function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM'; // it exists but belongs to somebody else
  }
}

/** @returns {string | undefined} Linux only; elsewhere the uptime has to do */
function readBootId() {
  if (process.platform !== 'linux') return undefined;
  try {
    return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** @param {string} file @param {LockInfo} lock */
function conflict(file, lock) {
  const { pid, host, startedAt } = lock;
  return new ConflictError(
    `AutoForge is already running for this data directory: process ${pid} on ${host}, `
      + `started ${formatTime(startedAt)}. Stop it first. `
      + `If that process is not AutoForge, delete ${file} and try again.`,
    { pid, host, startedAt, lockFile: file },
  );
}

/** @param {number} ms */
function formatTime(ms) {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? 'at an unknown time' : date.toISOString();
}

/* ── lock file ──────────────────────────────────────────────────────────────────────────────── */

/** @param {string} file @returns {LockInfo | 'missing' | 'invalid'} */
function readLock(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return 'missing';
    // Windows: a file that is being replaced or deleted cannot be opened for a moment.
    if (['EPERM', 'EBUSY', 'EACCES'].includes(err.code) && process.platform === 'win32') return 'invalid';
    throw err;
  }
  const lock = safeJsonParse(text, /** @type {any} */ (null));
  // kill(0) and kill(-n) address process groups, so such a pid must never reach the liveness check.
  const valid = Number.isSafeInteger(lock?.pid) && lock.pid > 0
    && Number.isFinite(lock.startedAt) && typeof lock.host === 'string';
  return valid ? lock : 'invalid';
}

/** Like readLock, but gives a starter that has created the file time to write its content. @param {string} file */
function readSettled(file) {
  const deadline = performance.now() + UNREADABLE_MS;
  for (;;) {
    const lock = readLock(file);
    if (lock !== 'invalid' || performance.now() > deadline) return lock;
    pause(POLL_MS);
  }
}

/** @param {string} file @param {LockInfo} lock @returns {boolean} false when the file already exists */
function createLock(file, lock) {
  let fd;
  try {
    fd = fs.openSync(file, 'wx');
  } catch (err) {
    if (err.code === 'EEXIST') return false;
    // Windows reports a file that is just being deleted like this.
    if (process.platform === 'win32' && err.code === 'EPERM' && fs.existsSync(file)) return false;
    throw err;
  }
  try {
    fs.writeSync(fd, JSON.stringify(lock));
  } catch (err) {
    fs.closeSync(fd);
    fs.rmSync(file, { force: true });
    throw err;
  }
  fs.closeSync(fd);
  return true;
}

/**
 * Replace a stale lock with ours. Two starters may find the same stale lock; without the guard file the slower one
 * would overwrite the new lock of the faster one, and both would run.
 * @param {string} file
 * @param {LockInfo} mine
 * @param {LockOptions & { pid: number }} options
 * @returns {boolean} false when somebody else is replacing it, or it is not stale any more
 */
function replaceStaleLock(file, mine, options) {
  const guard = `${file}.takeover`;
  if (!createLock(guard, mine)) {
    const age = Date.now() - (fs.statSync(guard, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > STALE_GUARD_MS) fs.rmSync(guard, { force: true });
    return false;
  }
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const lock = readSettled(file);
    if (lock === 'missing' || (lock !== 'invalid' && isHeld(file, lock, options))) return false;
    createLock(temp, mine);
    renameSync(temp, file);
    return true;
  } finally {
    fs.rmSync(temp, { force: true });
    fs.rmSync(guard, { force: true });
  }
}

/** Virus scanners and indexers lock files briefly on Windows. @param {string} from @param {string} to */
function renameSync(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (process.platform !== 'win32' || attempt >= 7 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      pause(10 * 2 ** attempt);
    }
  }
}

/** Synchronous sleep. @param {number} ms */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
