// @ts-check
/**
 * Small dependency-free helpers shared across AutoForge.
 * Keep this file tiny and generic: anything with domain knowledge belongs in its own module.
 */
import { createHash, randomBytes } from 'node:crypto';
import { CancelledError, TimeoutError } from './errors.js';

const ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'; // Crockford base32, lower case

/**
 * Sortable unique id: `<prefix>_<10 chars of time><10 chars random>` (ULID-like, lower case).
 * Ids created later sort after ids created earlier (millisecond resolution).
 * @param {string} prefix short lowercase tag such as `run`, `prj`, `task`
 * @param {number} [now] epoch milliseconds (inject in tests for determinism)
 * @returns {string}
 */
export function newId(prefix, now = Date.now()) {
  let time = '';
  let t = Math.max(0, Math.floor(now));
  for (let i = 0; i < 10; i++) {
    time = ID_ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const bytes = randomBytes(10);
  let rand = '';
  for (let i = 0; i < 10; i++) rand += ID_ALPHABET[bytes[i] % 32];
  return `${prefix}_${time}${rand}`;
}

/**
 * URL/file-system safe slug: lower case, `[a-z0-9-]`, no leading/trailing dash, at most `max` chars.
 * Returns `fallback` when nothing usable remains.
 * @param {string} text
 * @param {{ max?: number, fallback?: string }} [options]
 */
export function slugify(text, options = {}) {
  const max = options.max ?? 48;
  const slug = String(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug || (options.fallback ?? 'item');
}

/**
 * Abortable sleep.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Reject with TimeoutError if `promise` does not settle within `ms`.
 * The underlying work is NOT cancelled; pass an AbortSignal to the work itself for that.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @param {string} what description used in the error message
 * @returns {Promise<T>}
 */
export function withTimeout(promise, ms, what) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${what} timed out after ${ms} ms`, { ms })), ms);
  });
  return /** @type {Promise<T>} */ (Promise.race([promise, timeout]).finally(() => clearTimeout(timer)));
}

/** @param {number} n @param {number} min @param {number} max */
export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/** @param {string | Buffer} data @returns {string} lowercase hex SHA-256 */
export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Deterministic JSON: object keys sorted recursively, so equal values produce equal strings.
 * Used for cache keys and content hashes.
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify(value) {
  return JSON.stringify(sortKeys(value));
}

/** @param {unknown} value @returns {unknown} */
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(/** @type {Record<string, unknown>} */ (value)[key]);
    return out;
  }
  return value;
}

/**
 * JSON.parse that returns `fallback` instead of throwing.
 * @template T
 * @param {string | null | undefined} text
 * @param {T} fallback
 * @returns {T}
 */
export function safeJsonParse(text, fallback) {
  if (text == null || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** @param {unknown} v @returns {v is Record<string, unknown>} */
export function isPlainObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

/**
 * Recursively merge plain objects (arrays and scalars from `override` replace those in `base`).
 * Neither argument is mutated.
 * @template {Record<string, unknown>} T
 * @param {T} base
 * @param {Record<string, unknown> | undefined | null} override
 * @returns {T}
 */
export function deepMerge(base, override) {
  /** @type {Record<string, unknown>} */
  const out = { ...base };
  if (!override) return /** @type {T} */ (out);
  for (const [key, value] of Object.entries(override)) {
    // An own "__proto__" key (JSON.parse creates one) must never be merged: it would set the result's prototype.
    if (value === undefined || key === '__proto__') continue;
    const current = out[key];
    out[key] = isPlainObject(current) && isPlainObject(value) ? deepMerge(current, value) : value;
  }
  return /** @type {T} */ (out);
}

/**
 * Keep the head and tail of long text, replacing the middle with a marker that states how much was cut.
 * @param {string} text
 * @param {number} maxChars
 * @param {string} [label] what is being truncated, e.g. `output`
 */
export function truncateMiddle(text, maxChars, label = 'text') {
  if (text.length <= maxChars) return text;
  const keep = Math.max(0, maxChars - 80);
  const head = Math.ceil(keep * 0.6);
  const tail = keep - head;
  const cut = text.length - head - tail;
  return `${text.slice(0, head)}\n… [${cut} characters of ${label} omitted] …\n${tail > 0 ? text.slice(-tail) : ''}`;
}

/**
 * Read a dotted path (`a.b.0.c`) from nested objects/arrays. Returns undefined when any hop is missing.
 * @param {unknown} obj
 * @param {string} path
 * @returns {unknown}
 */
export function getPath(obj, path) {
  if (path === '') return obj;
  /** @type {any} */
  let cur = obj;
  for (const part of path.split('.')) {
    // Own properties only: a path from untrusted input must not reach prototype members such as "constructor".
    if (cur == null || typeof cur !== 'object' || !Object.hasOwn(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}

/** @param {number} ms @returns {string} compact human duration such as `850 ms`, `12.4 s`, `3 min 5 s`, `2 h 10 min` */
export function formatDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${Math.round(s - m * 60)} s`;
  const h = Math.floor(m / 60);
  return `${h} h ${m - h * 60} min`;
}

/**
 * Mask a secret for display: keeps at most the last 4 characters.
 * @param {string} secret
 */
export function maskSecret(secret) {
  if (!secret) return '';
  if (secret.length <= 8) return '••••';
  return `••••${secret.slice(-4)}`;
}

/**
 * Run async `fn` over `items` with at most `limit` in flight. Results keep input order.
 * Rejects on the first failure (remaining started tasks still settle).
 * @template T, R
 * @param {readonly T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
export async function mapLimit(items, limit, fn) {
  /** @type {R[]} */
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}
