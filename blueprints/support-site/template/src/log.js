// @ts-check
/**
 * Levelled logger. One line per entry on stderr, secrets redacted, and it NEVER throws: logging runs inside error
 * handlers, where a second failure would hide the first.
 */

/**
 * @typedef {'debug' | 'info' | 'warn' | 'error' | 'silent'} LogLevel
 * @typedef {(message: string, fields?: Record<string, unknown>) => void} LogMethod
 * @typedef {object} Logger
 * @property {LogMethod} debug
 * @property {LogMethod} info
 * @property {LogMethod} warn
 * @property {LogMethod} error
 * @property {(bindings: Record<string, unknown>) => Logger} child logger that adds `bindings` to every entry
 */

/** @type {Record<LogLevel, number>} */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const SECRET_KEY = /pass(word|wd|phrase)?$|password|secret|token|api_?-?key|authori[sz]ation|cookie|csrf|credential/i;
const MAX_DEPTH = 6;
const MAX_STRING = 4000;
const REDACTED = '[redacted]';

/**
 * Hide credentials that appear inside free text (URLs, header dumps, provider error messages).
 * @param {string} text
 */
export function redactText(text) {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, `Bearer ${REDACTED}`)
    // Base64 only: "basic information" in a chat message must stay readable.
    .replace(/\bBasic\s+(?=[a-z+/]*[A-Z0-9])[A-Za-z0-9+/]{8,}={0,2}/g, `Basic ${REDACTED}`)
    .replace(/([?&;\s](?:api_?key|access_token|token|secret|password)=)[^&\s"']+/gi, `$1${REDACTED}`);
}

/**
 * JSON-safe copy of a value with secret-looking keys replaced. Handles cycles, errors, BigInt and hostile getters.
 * @param {unknown} value
 * @returns {any}
 */
export function redact(value) {
  return copy(value, 0, new Set());
}

/** @param {unknown} value @param {number} depth @param {Set<object>} parents @returns {any} */
function copy(value, depth, parents) {
  if (typeof value === 'string') {
    return redactText(value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value);
  }
  if (typeof value === 'bigint' || typeof value === 'symbol') return String(value);
  if (typeof value === 'function') return '[function]';
  if (typeof value !== 'object' || value === null) return value;
  if (parents.has(value)) return '[circular]';
  if (depth >= MAX_DEPTH) return '[…]';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (ArrayBuffer.isView(value)) return `[${value.byteLength} bytes]`;
  parents.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => copy(item, depth + 1, parents));
    /** @type {Record<string, unknown>} */
    const out = {};
    if (value instanceof Error) {
      out.name = value.name;
      out.message = copy(value.message, depth + 1, parents);
      if (value.stack) out.stack = copy(value.stack, depth + 1, parents);
      if (value.cause !== undefined) out.cause = copy(value.cause, depth + 1, parents);
    }
    for (const key of Object.keys(value)) {
      const child = /** @type {Record<string, unknown>} */ (value)[key];
      const empty = child === null || child === undefined || child === '';
      const hide = SECRET_KEY.test(key) && !empty && typeof child !== 'boolean';
      out[key] = hide ? REDACTED : copy(child, depth + 1, parents);
    }
    return out;
  } finally {
    parents.delete(value);
  }
}

/**
 * @param {{ level?: LogLevel, stream?: { write(line: string): unknown }, clock?: { now(): number } }} [options]
 * @returns {Logger}
 */
export function createLogger(options = {}) {
  const threshold = LEVELS[options.level ?? 'info'] ?? LEVELS.info;
  const clock = options.clock ?? Date;

  /** @param {Record<string, unknown>} bindings @returns {Logger} */
  const make = (bindings) => {
    /** @param {Exclude<LogLevel, 'silent'>} level @returns {LogMethod} */
    const method = (level) => (message, fields) => {
      if (LEVELS[level] < threshold) return;
      try {
        const line = formatLine(clock.now(), level, message, { ...bindings, ...fields });
        (options.stream ?? process.stderr).write(line);
      } catch {
        // Nothing useful can be done when even stderr is gone; the application must keep running.
      }
    };
    return {
      debug: method('debug'),
      info: method('info'),
      warn: method('warn'),
      error: method('error'),
      child: (extra) => make({ ...bindings, ...extra }),
    };
  };
  return make({});
}

/** @param {string} text */
function escapeControl(text) {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/** @param {number} now @param {string} level @param {string} message @param {Record<string, unknown>} fields */
function formatLine(now, level, message, fields) {
  // Control characters are escaped so that visitor-supplied text cannot forge log lines or drive the terminal.
  const text = escapeControl(redactText(String(message)));
  let rest = '';
  let stack = '';
  try {
    const safe = redact(fields);
    if (typeof safe.err?.stack === 'string') {
      const lines = /** @type {string[]} */ (safe.err.stack.split(/\r?\n/));
      stack = lines.map((line) => `\n    ${escapeControl(line.trim())}`).join('');
      delete safe.err.stack;
    }
    if (Object.keys(safe).length > 0) rest = ` ${escapeControl(JSON.stringify(safe))}`;
  } catch {
    rest = ' {"note":"details could not be printed"}';
  }
  return `${new Date(now).toISOString()} ${level.toUpperCase().padEnd(5)} ${text}${rest}${stack}\n`;
}
