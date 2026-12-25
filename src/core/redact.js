// @ts-check
/**
 * Keeping secrets out of text that other people wrote.
 *
 * Servers repeat what they were sent: "Cannot POST /v1/t/<token>/chat/completions", "Incorrect API key provided: …".
 * Such text ends up in errors, the log, the database and the dashboard, so it is cleaned where it comes in.
 */
import { maskSecret } from './util.js';

/** Replaces every known secret in a text by its masked form. @typedef {(text: string) => string} Redactor */

/** Shorter values (`X-Version: 1`) are no secrets, and replacing them would make every message unreadable. */
const MIN_CHARS = 4;
/** "Bearer <key>" is cleaned as a whole and also word by word; the word "Bearer" itself may stay. */
const MIN_WORD_CHARS = 8;
const MAX_DEPTH = 20;

/**
 * @param {ReadonlyArray<string | undefined>} secrets API keys, and header values that contain some
 * @returns {Redactor}
 */
export function createRedactor(secrets) {
  /** Spelling → what is shown instead. @type {Map<string, string>} */
  const masks = new Map();
  for (const secret of secrets) {
    if (typeof secret !== 'string') continue;
    const words = secret.split(/\s+/).filter((word) => word.length >= MIN_WORD_CHARS);
    for (const value of new Set([secret, secret.trim(), ...words])) {
      if (value.length < MIN_CHARS) continue;
      for (const spelling of spellings(value)) if (!masks.has(spelling)) masks.set(spelling, maskSecret(value));
    }
  }
  if (masks.size === 0) return (text) => text;
  // The longest first: one secret may be the beginning of another spelling.
  const ordered = [...masks.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(ordered.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  return (text) => text.replace(pattern, (found) => masks.get(found) ?? '••••');
}

/** The ways in which a server may write a value: as it is, in an address, in JSON, in HTML. @param {string} value */
function spellings(value) {
  const inUrl = urlEncoded(value);
  const inHtml = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
  return new Set([
    value,
    inUrl,
    inUrl.replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase()),
    JSON.stringify(value).slice(1, -1),
    inHtml,
    inHtml.replaceAll("'", '&#39;'),
  ]);
}

/** @param {string} value */
function urlEncoded(value) {
  try {
    return encodeURIComponent(value);
  } catch {
    return value; // half a surrogate pair, which cannot be part of an address
  }
}

/**
 * Copy of JSON-like data with every text cleaned, property names included.
 * @template T
 * @param {T} value @param {Redactor} redact @param {number} [depth]
 * @returns {T}
 */
export function redactData(value, redact, depth = 0) {
  if (typeof value === 'string') return /** @type {T} */ (redact(value));
  if (typeof value !== 'object' || value === null) return value;
  if (depth > MAX_DEPTH) return /** @type {T} */ (/** @type {unknown} */ ('[nested too deeply]'));
  if (Array.isArray(value)) {
    return /** @type {T} */ (/** @type {unknown} */ (value.map((item) => redactData(item, redact, depth + 1))));
  }
  return /** @type {T} */ (Object.fromEntries(
    Object.entries(value).map(([key, item]) => [redact(key), redactData(item, redact, depth + 1)]),
  ));
}

/**
 * Clean an error in place: message, stack, details, and the errors that caused it.
 * @template T
 * @param {T} err @param {Redactor} redact @param {number} [depth]
 * @returns {T} the same error
 */
export function redactError(err, redact, depth = 0) {
  if (!(err instanceof Error) || depth > MAX_DEPTH) return err;
  const target = /** @type {Error & { details?: unknown, cause?: unknown }} */ (err);
  const message = redact(target.message);
  if (message !== target.message) {
    // Defined instead of assigned: some errors of the platform (DOMException) only have a getter.
    Object.defineProperty(target, 'message', { value: message, writable: true, configurable: true });
  }
  if (typeof target.stack === 'string') target.stack = redact(target.stack);
  if (target.details !== undefined) target.details = redactData(target.details, redact);
  if (target.cause !== undefined) redactError(target.cause, redact, depth + 1);
  return err;
}

/* ───────────── headers whose values are secret ───────────── */

/** Shown instead of the value of a custom header, which may be a key. */
export const HIDDEN = '••••';

/** Hidden header objects and how to get their real values. @type {WeakMap<object, () => Record<string, string>>} */
const revealers = new WeakMap();

/**
 * Headers that can be printed, logged and sent to the dashboard: every value reads `••••`. Only `revealHeaders` gets
 * the real ones, and only from this very object, not from a copy.
 * @param {readonly string[]} names @param {() => Record<string, string>} reveal called when a request is made
 * @returns {Record<string, string>}
 */
export function hideHeaders(names, reveal) {
  const shown = Object.fromEntries(names.map((name) => [name, HIDDEN]));
  revealers.set(shown, reveal);
  return shown;
}

/**
 * The real values of `hideHeaders`; any other object is returned as it is.
 * @param {Record<string, string> | undefined} headers @returns {Record<string, string>}
 */
export function revealHeaders(headers) {
  return headers ? revealers.get(headers)?.() ?? headers : {};
}
