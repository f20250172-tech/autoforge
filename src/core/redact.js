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
/** Shorter ones can be part of ordinary text; no provider gives out keys that short. */
const MIN_KEY_CHARS = 12;
/** Fewer characters of base64 than this could stand in a text by accident. */
const MIN_BASE64_CHARS = 8;
const MAX_DEPTH = 20;

/** What ends just before the place where a short or ordinary value counts as a secret. */
const KEY_BEFORE = new RegExp(
  // A word for a key: "api_key", "apiKey", "Bearer", but not "monkey".
  '(?:(?:^|[^a-z])(?:key|token|secret|password|passwd|passphrase|credentials?|bearer|authori[sz]ation)'
    + '|(?:api|access|auth|secret|private|client)[-_ ]?(?:key|token|secret))'
    // `": "`, `=`, ` provided: `, ` is '`
    + '["\'`]*\\s*(?:(?:provided|given|supplied|specified|received|sent|used|value|was|is)\\s*){0,2}'
    + '[:=]?\\s*["\'`(<[]*(?:(?:bearer|basic|token)\\s+)?$'
    // The address of a provider that takes its key there: /v1/t/<token>/chat/completions
    + '|/t/$',
  'i',
);
/** As much text as KEY_BEFORE can cover. */
const MAX_BEFORE_CHARS = 80;
const SCHEME = /^(?:bearer|basic|token|digest|apikey)$/i;

/**
 * Long values are masked wherever they appear. Values that can be part of ordinary text, such as the "ollama" that
 * local servers accept as a key, or the date in `api-version: 2024-10-21`, are masked only where they are used as a
 * key; otherwise "run `ollama pull x`" would lose the word that matters.
 * @param {ReadonlyArray<string | undefined>} secrets API keys, and header values that contain some
 * @returns {Redactor}
 */
export function createRedactor(secrets) {
  /** @type {Set<string>} */
  const values = new Set();
  for (const secret of secrets) {
    if (typeof secret !== 'string') continue;
    // "Bearer <key>" is cleaned as a whole and also word by word; the word "Bearer" itself may stay.
    const words = secret.split(/\s+/).filter((word) => !SCHEME.test(word));
    for (const value of [secret, secret.trim(), ...words]) if (value.length >= MIN_CHARS) values.add(value);
  }
  if (values.size === 0) return (text) => text;
  const needles = [...values].flatMap(needlesOf);
  return (text) => mask(text, needles);
}

/**
 * Something to look for. `isKeyOnly`: only where it stands alone and is used as a key. `edge`: it is a piece of base64,
 * whose neighbours hold some bits of the secret; `left` says whether that is so in front of it.
 * @typedef {{ text: string, shown: string, isKeyOnly?: boolean, edge?: { left: boolean } }} Needle
 */

/** @param {string} value @returns {Needle[]} */
function needlesOf(value) {
  const shown = maskSecret(value);
  const isKeyOnly = isOrdinary(value);
  // An address is decoded byte by byte, which turns other letters than those of ASCII into this.
  const bytes = Buffer.from(value).toString('latin1');
  // A value that looks encoded itself ("a%41b") is decoded together with the text around it.
  let decoded = value;
  for (let i = 0; i < MAX_LAYERS; i++) decoded = decodeLayer(decoded, undefined)?.layer ?? decoded;
  const texts = new Set([value, bytes, decoded].filter((text) => text.length >= MIN_CHARS));
  return [
    ...[...texts].map((text) => ({ text, shown, isKeyOnly: isKeyOnly || isOrdinary(text) })),
    ...base64Of(value).map(({ text, left }) => ({ text, shown, edge: { left } })),
  ];
}

/**
 * What a value looks like inside base64, as in the header of "user:key". How the text around it is encoded is not
 * known, so only the characters that depend on nothing but the value are used, for each of the three ways in which it
 * can be aligned.
 * @param {string} value
 */
function base64Of(value) {
  return [0, 1, 2].map((offset) => {
    const bytes = Buffer.concat([Buffer.alloc(offset), Buffer.from(value)]);
    const text = bytes.toString('base64').slice(Math.ceil((offset * 8) / 6), Math.floor((bytes.length * 8) / 6));
    return { text, left: offset > 0 };
  }).filter(({ text }) => text.length >= MIN_BASE64_CHARS);
}

/**
 * Whether a value could also stand in a text by itself: it is short, a word, a few words, or a date.
 * @param {string} value
 */
function isOrdinary(value) {
  if (value.length < MIN_KEY_CHARS) return true;
  if (/^\d{4}-\d{2}-\d{2}(?:-(?:preview|beta|alpha|stable|latest)|T[\d:.]{5,12}Z?)?$/.test(value)) return true;
  // Random letters have no pattern of vowels, and a phrase of many words is a password.
  return value.length <= 20 && value.split(/[-_. ]/).every((word) => word.length <= 15
    && /^[A-Za-z]?[a-z]*$|^[A-Z]*$/.test(word) && !/[^aeiouy]{5}|^[^aeiouy]{4}$/i.test(word));
}

/* ───────────── finding a value, however it is written ───────────── */

/** A text can be encoded several times: JSON inside JSON, an address inside an address. */
const MAX_LAYERS = 5;
const HTML_NAMES = /** @type {Record<string, string>} */ ({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", sol: '/', plus: '+', equals: '=', lowbar: '_', period: '.',
  colon: ':',
});
/** One character in JSON, in an address or in HTML. PHP writes "/" as "\/", .NET writes "+" as "\u002B". */
const ENCODED = new RegExp(
  '\\\\u([0-9a-f]{4})|\\\\([^a-z0-9])|%([0-9a-f]{2})|&#(\\d{1,7});|&#x([0-9a-f]{1,6});'
    + `|&(${Object.keys(HTML_NAMES).join('|')});`,
  'gi',
);

/**
 * The secrets are looked for in the text as it is and after each layer of encoding was undone, so it does not matter
 * which characters a server chose to encode, and how.
 * @param {string} text @param {Needle[]} needles
 */
function mask(text, needles) {
  /** Places in the original text. @type {Array<{ from: number, to: number, shown: string }>} */
  const found = [];
  let layer = text;
  /**
   * Where each character of the layer is in the original text; undefined: at the same place.
   * @type {number[] | undefined}
   */
  let places;
  for (let i = 0; i <= MAX_LAYERS; i++) {
    for (const { from, to, shown } of search(layer, needles)) {
      found.push({ from: places ? places[from] : from, to: places ? places[to] : to, shown });
    }
    const next = decodeLayer(layer, places);
    if (!next) break;
    ({ layer, places } = next);
  }
  if (found.length === 0) return text;
  // Overlapping ones become one, shown as the longest: "Bearer <key>" contains "<key>".
  found.sort((a, b) => a.from - b.from || b.to - a.to);
  let result = '';
  let end = 0;
  for (const { from, to, shown } of found) {
    if (from >= end) result += text.slice(end, from) + shown;
    end = Math.max(end, to);
  }
  return result + text.slice(end);
}

/** @param {string} text @param {Needle[]} needles */
function* search(text, needles) {
  const standard = text.replace(/[-_]/g, (char) => (char === '-' ? '+' : '/')); // from the base64 of addresses
  for (const { text: needle, shown, isKeyOnly, edge } of needles) {
    const where = edge ? standard : text;
    for (let at = where.indexOf(needle); at !== -1; at = where.indexOf(needle, at + 1)) {
      let from = at;
      let to = at + needle.length;
      if (edge) {
        if (edge.left && /[a-z0-9+/]/i.test(where[from - 1] ?? '')) from--;
        if (/[a-z0-9+/]/i.test(where[to] ?? '')) to++;
        while (where[to] === '=' && to < at + needle.length + 3) to++;
      } else if (isKeyOnly && !isUsedAsKey(text, from, to)) continue;
      yield { from, to, shown };
      at = to - 1;
    }
  }
}

/** @param {string} text @param {number} from @param {number} to */
function isUsedAsKey(text, from, to) {
  if (/[\w-]/.test(text[from - 1] ?? '') || /[\w-]/.test(text[to] ?? '')) return false;
  return KEY_BEFORE.test(text.slice(Math.max(0, from - MAX_BEFORE_CHARS), from));
}

/**
 * @param {string} text @param {number[] | undefined} places
 * @returns {{ layer: string, places: number[] } | null} null when nothing is encoded
 */
function decodeLayer(text, places) {
  if (text.search(ENCODED) === -1) return null;
  /** @type {string[]} */
  const parts = [];
  /** @type {number[]} */
  const next = [];
  let end = 0;
  const copy = (/** @type {number} */ to) => {
    parts.push(text.slice(end, to));
    for (let i = end; i < to; i++) next.push(places ? places[i] : i);
  };
  for (const match of text.matchAll(ENCODED)) {
    copy(match.index);
    const [whole, unit, escaped, byte, decimal, hex, name] = match;
    const char = unit ?? byte ? String.fromCharCode(parseInt(unit ?? byte, 16))
      : escaped ?? (name ? HTML_NAMES[name.toLowerCase()]
        : String.fromCodePoint(Math.min(decimal ? Number(decimal) : parseInt(hex, 16), 0x10ffff)));
    parts.push(char);
    for (let i = 0; i < char.length; i++) next.push(places ? places[match.index] : match.index);
    end = match.index + whole.length;
  }
  copy(text.length);
  next.push(places ? places[text.length] : text.length); // where a secret at the very end ends
  return { layer: parts.join(''), places: next };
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
    Object.entries(value).map(([key, item]) => [redact(key), redactProperty(key, item, redact, depth)]),
  ));
}

/**
 * The name of a property can be what makes its value a secret: `{ "apiKey": "ollama" }`.
 * @param {string} name @param {unknown} value @param {Redactor} redact @param {number} depth
 */
function redactProperty(name, value, redact, depth) {
  if (typeof value !== 'string') return redactData(value, redact, depth + 1);
  const start = `${name}: `;
  const both = redact(start + value);
  return both.startsWith(start) ? both.slice(start.length) : redact(value);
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
