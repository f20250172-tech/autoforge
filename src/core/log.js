// @ts-check
/**
 * Leveled logging: readable single lines for people, JSON lines in a rotating file for tools.
 *
 * Logging never throws and never prints values stored under secret-looking keys. Free text is not inspected: do not
 * put secrets into messages or under harmless names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { systemClock } from './clock.js';
import { PRIVATE_DIR, PRIVATE_FILE, makePrivate } from './paths.js';

/** @typedef {import('../types.js').Clock} Clock */
/** @typedef {import('../types.js').Logger} Logger */
/** @typedef {import('../types.js').LogLevel} LogLevel */
/** @typedef {{ ts: number, level: LogLevel, scope: string, message: string, data: unknown }} LogRecord */
/** @typedef {(record: LogRecord) => void} Sink */
/** @typedef {{ write(text: string): unknown, on?(event: 'error', listener: () => void): unknown }} LogStream */

/** @type {Record<LogLevel, number>} */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const DEFAULT_MAX_FILE_BYTES = 5 * 1024 * 1024;
const KEPT_FILES = 3;
const MAX_DEPTH = 8;
const REDACTED = '[redacted]';
const SECRET_KEY = /key|token|secret|passw(?:or)?d|passphrase|authorization|credential|cookie/i;
/** `promptTokens: 812`, `max_tokens: 2000`: amounts of LLM tokens, not credentials. */
const TOKEN_COUNT_KEY = /tokens$/i;

/**
 * Create a logger. `child()` loggers share its level and destinations.
 * @param {{
 *   scope: string,
 *   level?: LogLevel,
 *   file?: string,
 *   stream?: LogStream | null,
 *   clock?: Clock,
 *   maxFileBytes?: number,
 * }} options `level` falls back to FORGE_LOG_LEVEL, then `info`. `stream` defaults to process.stderr, null turns it
 *   off. `file` is rotated to `file.1` … `file.3` before it would exceed `maxFileBytes` (default 5 MB).
 * @returns {Logger}
 */
export function createLogger(options) {
  const { scope, file, clock = systemClock, maxFileBytes = DEFAULT_MAX_FILE_BYTES } = options;
  const stream = options.stream === undefined ? process.stderr : options.stream;
  const threshold = LEVELS[asLevel(options.level) ?? asLevel(process.env.FORGE_LOG_LEVEL) ?? 'info'];
  /** @type {Sink[]} */
  const sinks = [];
  if (stream) sinks.push(streamSink(stream));
  if (file) sinks.push(fileSink(file, maxFileBytes));

  /** @param {string} name @returns {Logger} */
  function scoped(name) {
    /** @param {LogLevel} level @returns {(message: string, data?: Record<string, unknown>) => void} */
    const at = (level) => (message, data) => {
      if (LEVELS[level] < threshold) return;
      try {
        const record = { ts: clock.now(), level, scope: name, message: String(message), data: sanitize(data) };
        for (const sink of sinks) deliver(sink, record);
      } catch {
        // Nothing sensible is left to do: a problem while logging must not break the work being logged.
      }
    };
    return {
      debug: at('debug'),
      info: at('info'),
      warn: at('warn'),
      error: at('error'),
      child: (sub) => scoped(`${name}.${sub}`),
    };
  }
  return scoped(scope);
}

/** @param {unknown} value @returns {LogLevel | undefined} */
function asLevel(value) {
  const name = String(value ?? '').trim().toLowerCase();
  return Object.hasOwn(LEVELS, name) ? /** @type {LogLevel} */ (name) : undefined;
}

/** One failing destination must not silence the others. @param {Sink} sink @param {LogRecord} record */
function deliver(sink, record) {
  try {
    sink(record);
  } catch {
    // Write errors (disk full, closed stream) are deliberately ignored; there is nowhere left to report them.
  }
}

/* ───────────── destinations ───────────── */

/** Streams that already have our error listener, so many loggers on stderr do not add many listeners. */
const guardedStreams = new WeakSet();

/** @param {LogStream} stream @returns {Sink} */
function streamSink(stream) {
  return (record) => {
    if (!guardedStreams.has(stream)) {
      guardedStreams.add(stream);
      // A closed pipe (`forge logs | head`) is reported as an 'error' event later; unhandled it ends the process.
      stream.on?.('error', () => {});
    }
    stream.write(`${humanLine(record)}\n`);
  };
}

/** @param {LogRecord} record @returns {string} */
function humanLine({ ts, level, scope, message, data }) {
  const time = new Date(ts);
  /** @param {number} n @param {number} [width] */
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  const clockTime =
    `${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}.${pad(time.getMilliseconds(), 3)}`;
  const json = data === undefined ? '' : JSON.stringify(data, withoutStack);
  const suffix = json && json !== '{}' ? ` ${json}` : '';
  return escapeControls(`${clockTime} ${level.toUpperCase()} ${scope}  ${message}${suffix}`);
}

/**
 * Stack traces make console lines unreadable; the log file keeps them. Other data called `stack` (a project's stack
 * template) stays.
 * @param {string} key
 * @param {unknown} value
 */
function withoutStack(key, value) {
  return key === 'stack' && typeof value === 'string' && /\n\s+at /.test(value) ? undefined : value;
}

/**
 * Keep the record on one line, and keep untrusted text (web pages, model output) from sending escape sequences to
 * the terminal or faking further log lines.
 * @param {string} text
 */
function escapeControls(text) {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (char) => {
    if (char === '\n') return '\\n';
    if (char === '\r') return '\\r';
    if (char === '\t') return '\\t';
    return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
  });
}

/** @param {string} file @param {number} maxBytes @returns {Sink} */
function fileSink(file, maxBytes) {
  let isProtected = false;
  return ({ ts, level, scope, message, data }) => {
    const line = `${JSON.stringify({ ts, level, scope, message, data: data ?? {} })}\n`;
    // The size is read each time because a CLI command and the daemon may write to the same file.
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
    if (!isProtected) {
      isProtected = true;
      // Log files of earlier versions could be read by every account.
      for (const name of [file, ...rotatedNames(file)]) makePrivate(name, PRIVATE_FILE);
    }
    if (size > 0 && size + Buffer.byteLength(line) > maxBytes) rotate(file);
    try {
      fs.appendFileSync(file, line, { mode: PRIVATE_FILE });
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') throw err;
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR });
      fs.appendFileSync(file, line, { mode: PRIVATE_FILE });
    }
  };
}

/** @param {string} file */
const rotatedNames = (file) => Array.from({ length: KEPT_FILES }, (_, i) => `${file}.${i + 1}`);

/**
 * `file` → `file.1` → `file.2` → `file.3`, dropping the oldest. Only as many files move as needed to free `file.1`,
 * so when `file` itself cannot be renamed (Windows: opened by a viewer) repeated attempts do not push out history.
 * @param {string} file
 */
function rotate(file) {
  try {
    let free = 1;
    while (free < KEPT_FILES && fs.existsSync(`${file}.${free}`)) free += 1;
    for (let i = free; i > 1; i--) fs.renameSync(`${file}.${i - 1}`, `${file}.${i}`);
    fs.renameSync(file, `${file}.1`);
  } catch {
    // Keep appending to the current file: an oversized log is better than a lost one. The next write tries again.
  }
}

/* ───────────── data ───────────── */

/**
 * JSON-safe copy of log data with secrets removed. Handles what JSON.stringify cannot: cycles, BigInt, Errors and
 * getters that throw.
 * @param {unknown} value
 * @param {object[]} [ancestors] objects on the path to `value`
 * @returns {unknown}
 */
function sanitize(value, ancestors = []) {
  if (typeof value === 'bigint') return String(value);
  if (typeof value !== 'object' || value === null) return value;
  if (ancestors.includes(value)) return '[circular]';
  if (ancestors.length >= MAX_DEPTH) return '[truncated]';
  const lineage = [...ancestors, value];
  try {
    if (ArrayBuffer.isView(value)) return `[${value.byteLength} bytes]`;
    if (Array.isArray(value)) return value.map((item) => sanitize(item, lineage));
    if (value instanceof Error) return sanitizeEntries(errorEntries(value), lineage);
    const { toJSON } = /** @type {{ toJSON?: unknown }} */ (value);
    if (typeof toJSON === 'function') return sanitize(toJSON.call(value), lineage);
    return sanitizeEntries(Object.entries(value), lineage);
  } catch {
    return '[unreadable]';
  }
}

/** @param {[string, unknown][]} entries @param {object[]} ancestors */
function sanitizeEntries(entries, ancestors) {
  return Object.fromEntries(
    entries.map(([key, value]) => [key, isSecret(key, value) ? REDACTED : sanitize(value, ancestors)]),
  );
}

/** @param {Error} err @returns {[string, unknown][]} `message`, `stack` and `cause` are not enumerable */
function errorEntries(err) {
  const { name, message, stack, cause } = err;
  return Object.entries({ ...err, name, message, stack, cause }).filter(([, value]) => value !== undefined);
}

/** @param {string} key @param {unknown} value */
function isSecret(key, value) {
  // Absent values and flags (`hasKey: true`) reveal nothing and are useful when diagnosing a setup.
  if (value === undefined || value === null || typeof value === 'boolean') return false;
  if (!SECRET_KEY.test(key)) return false;
  return !(typeof value === 'number' && TOKEN_COUNT_KEY.test(key));
}
