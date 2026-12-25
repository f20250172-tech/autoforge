// @ts-check
/**
 * Small dependency-free helpers shared by every module of the site.
 * Anything with business knowledge belongs in its own module, not here.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';

/** A setting (environment, `.env` or site.config.json) is wrong; the message says which one and how to fix it. */
export class ConfigError extends Error {
  /** @param {string} message @param {string[]} [problems] one entry per wrong field */
  constructor(message, problems = [message]) {
    super(message);
    this.name = 'ConfigError';
    this.code = 'E_CONFIG';
    this.problems = problems;
  }
}

/** @type {Record<number, string>} */
const DEFAULT_ERROR_CODES = {
  400: 'validation',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
  500: 'internal',
  503: 'unavailable',
};

/**
 * An error the HTTP layer turns into `{ error: { code, message, fields? } }` with the given status.
 * `message` is shown to visitors, so it must never contain internals.
 */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {{ code?: string, fields?: Record<string, string>, headers?: Record<string, string>,
   *   cause?: unknown }} [options]
   */
  constructor(status, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'HttpError';
    this.status = status;
    this.code = options.code ?? DEFAULT_ERROR_CODES[status] ?? (status >= 500 ? 'internal' : 'bad_request');
    /** Validation problems keyed by input field. */
    this.fields = options.fields;
    /** Extra response headers, e.g. `Retry-After`. */
    this.headers = options.headers ?? {};
  }
}

/**
 * 400 with one message per wrong field.
 * @param {Record<string, string>} fields
 * @param {string} [message]
 */
export function validationError(fields, message = 'Please check the highlighted fields.') {
  return new HttpError(400, message, { code: 'validation', fields });
}

/**
 * Random 128-bit identifier in hex, optionally prefixed (`msg_…`). Unguessable, so usable as a cookie value.
 * @param {string} [prefix]
 */
export function newId(prefix = '') {
  const id = randomBytes(16).toString('hex');
  return prefix ? `${prefix}_${id}` : id;
}

/** @param {number} [bytes] @returns {string} URL-safe random token (256 bits by default) */
export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

/** @type {Record<string, string>} */
const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * Escape text for HTML element content (also safe inside quoted attributes). `null`/`undefined` become ''.
 * @param {unknown} value
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ENTITIES[c]);
}

/**
 * Escape text for a QUOTED attribute value; additionally keeps line breaks and back-ticks from being reinterpreted.
 * Does not make a URL safe: check the scheme of `href`/`src` values separately.
 * @param {unknown} value
 */
export function escapeAttr(value) {
  return escapeHtml(value).replace(/[`\r\n\t]/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** @param {number} n @param {number} min @param {number} max */
export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/** @param {number} [ms] epoch milliseconds @returns {string} */
export function nowIso(ms = Date.now()) {
  return new Date(ms).toISOString();
}

/** @param {string | Uint8Array} data @returns {string} lower-case hex SHA-256 */
export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * JSON.parse that returns `fallback` instead of throwing.
 * @template T
 * @param {string | null | undefined} text
 * @param {T} fallback
 * @returns {any | T}
 */
export function safeJsonParse(text, fallback) {
  if (text === null || text === undefined || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** @param {unknown} v @returns {v is Record<string, any>} */
export function isPlainObject(v) {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Compare two strings without leaking where (or whether by length) they differ.
 * @param {unknown} a
 * @param {unknown} b
 */
export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/**
 * Mask a secret for display: at most its last 4 characters stay visible.
 * @param {string | null | undefined} secret
 */
export function maskSecret(secret) {
  if (!secret) return '';
  return secret.length <= 8 ? '••••' : `••••${secret.slice(-4)}`;
}

/**
 * @param {number | null | undefined} amount
 * @param {string} currency ISO 4217 code
 * @param {string} [locale] BCP 47 tag
 * @returns {string} e.g. `$450` or `$450.50`; '' when there is no amount
 */
export function formatMoney(amount, currency, locale = 'en') {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '';
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      ...(Number.isInteger(amount) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}),
    }).format(amount);
  } catch {
    return `${amount} ${currency}`.trim();
  }
}

/**
 * @param {number | null | undefined} ms epoch milliseconds
 * @param {string} [locale] BCP 47 tag
 * @param {Intl.DateTimeFormatOptions} [options] defaults to medium date + short time in the server's time zone
 * @returns {string} '' when there is no valid time
 */
export function formatDateTime(ms, locale = 'en', options = { dateStyle: 'medium', timeStyle: 'short' }) {
  if (ms === null || ms === undefined || Number.isNaN(new Date(ms).getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale, options).format(ms);
  } catch {
    return nowIso(ms);
  }
}

/** @param {unknown} err @returns {string} one-line description of anything thrown */
export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Read a text file written by any editor: Windows tools save UTF-8 with a byte-order mark and PowerShell's `>`
 * writes UTF-16, both of which would otherwise corrupt the first key of a `.env` or JSON file.
 * @param {string} file
 */
export function readTextFile(file) {
  const bytes = fs.readFileSync(file);
  const utf16 = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
  return new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes);
}

/**
 * Recursively freeze plain data.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function deepFreeze(value) {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
