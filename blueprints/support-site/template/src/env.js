// @ts-check
/**
 * Runtime settings: `.env` file + process environment → one frozen, typed object keyed by variable name (SPEC §2.2).
 *
 * Precedence: a variable that exists in the real environment always wins over `.env`, even when it is empty
 * (`SMTP_HOST= node server.js` switches e-mail off for one run). An empty value means "use the default".
 *
 * Variables marked with a ★ in the spec can also be changed in the admin UI. `env.explicit` lists the variables that
 * were really set, so src/settings.js can tell "WHATSAPP_DRIVER=mock" apart from the default; read those through
 * `app.settings.effective(section)`, not directly from here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, errorMessage, readTextFile } from './util.js';

/**
 * @typedef {object} Env
 * @property {number} PORT
 * @property {string} HOST
 * @property {string} PUBLIC_URL            no trailing slash; prefer `app.publicUrl`, which knows the real port
 * @property {string} DATA_DIR              absolute path
 * @property {false | number | string} TRUST_PROXY   false, the number of proxies, or the header with the visitor address
 * @property {string} ADMIN_USERNAME
 * @property {string} ADMIN_PASSWORD
 * @property {string} AI_BASE_URL
 * @property {string} AI_API_KEY
 * @property {string} AI_MODEL
 * @property {'mock' | 'cloud' | 'baileys' | 'callmebot'} WHATSAPP_DRIVER
 * @property {string} OWNER_WHATSAPP        as typed; normalise with the phone helpers before use
 * @property {string} WA_DEFAULT_COUNTRY    digits
 * @property {'customers_only' | 'all' | 'off'} WA_AUTOREPLY
 * @property {string} WA_CLOUD_PHONE_NUMBER_ID
 * @property {string} WA_CLOUD_ACCESS_TOKEN
 * @property {string} WA_CLOUD_APP_SECRET
 * @property {string} WA_CLOUD_VERIFY_TOKEN
 * @property {string} WA_CLOUD_API_VERSION
 * @property {string} WA_CLOUD_API_BASE     no trailing slash
 * @property {string} WA_CLOUD_TEMPLATE_OWNER
 * @property {string} WA_CLOUD_TEMPLATE_UPDATE
 * @property {string} WA_CLOUD_TEMPLATE_LANG
 * @property {string} CALLMEBOT_API_KEY
 * @property {string} SMTP_HOST
 * @property {number} SMTP_PORT
 * @property {boolean} SMTP_SECURE          TLS from the first byte; defaults to true for port 465, else false
 * @property {string} SMTP_USER
 * @property {string} SMTP_PASS
 * @property {string} SMTP_FROM
 * @property {string} OWNER_EMAIL
 * @property {readonly string[]} explicit   names of the variables that were set to a non-empty value
 */

/**
 * @typedef {object} VarSpec
 * @property {string | number | boolean} default
 * @property {(raw: string) => string | number | boolean} parse   receives a non-empty string; throws Error on bad input
 * @property {boolean} [secret]       never echoed in messages nor returned by an API
 * @property {boolean} [keepSpaces]   a password: spaces at either end are part of the value
 */

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+$/;

/** Validators shared with the admin settings, so both places accept exactly the same values. */
const parsers = {
  /** @param {string} raw */
  text: (raw) => raw,
  /** @param {string} raw */
  bool(raw) {
    if (/^(1|true|yes|on)$/i.test(raw)) return true;
    if (/^(0|false|no|off)$/i.test(raw)) return false;
    throw new Error('must be 1 or 0');
  },
  /**
   * How many proxies stand in front of the site, or which header carries the visitor's address (src/http/security.js).
   * @param {string} raw @returns {false | number | string}
   */
  trustProxy(raw) {
    if (/^(0|false|no|off)$/i.test(raw)) return false;
    if (/^(true|yes|on)$/i.test(raw)) return 1;
    if (/^[1-9]$/.test(raw)) return Number(raw);
    // Visitors can send these themselves, and proxies add to them: only the place counted from the end can be believed.
    if (/^(x-forwarded-for|forwarded)$/i.test(raw)) {
      throw new Error('must be the number of proxies in front of the site, such as 1, instead of the name of this '
        + 'header: visitors can write into it');
    }
    // Header names always contain a hyphen (Fly-Client-IP, CF-Connecting-IP, X-Real-IP); a typo such as "ture" does not.
    if (/^[A-Za-z][A-Za-z0-9]*(-[A-Za-z0-9]+)+$/.test(raw) && raw.length <= 64) return raw.toLowerCase();
    throw new Error('must be 0, the number of proxies in front of the site (1 or 2), or the name of the header that '
      + 'carries the visitor address, such as Fly-Client-IP');
  },
  /** @param {number} min @returns {(raw: string) => number} */
  port: (min) => (raw) => {
    const n = /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
    if (!(n >= min && n <= 65535)) throw new Error(`must be a whole number between ${min} and 65535`);
    return n;
  },
  /** @param {readonly string[]} values @returns {(raw: string) => string} */
  oneOf: (values) => (raw) => {
    const value = raw.toLowerCase();
    if (!values.includes(value)) throw new Error(`must be one of: ${values.join(', ')}`);
    return value;
  },
  /** @param {string} raw */
  url(raw) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      throw new Error('must be a full address such as https://example.com');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('must start with http:// or https://');
    if (url.username || url.password) throw new Error('must not contain a user name or password');
    if (url.search || url.hash) throw new Error('must not contain "?" or "#"');
    return url.href.replace(/\/+$/, '');
  },
  /** @param {RegExp} pattern @param {string} hint @returns {(raw: string) => string} */
  match: (pattern, hint) => (raw) => {
    if (!pattern.test(raw)) throw new Error(hint);
    return raw;
  },
  /** @param {string} raw */
  phone(raw) {
    const digits = raw.replace(/\D/g, '');
    if (!/^\+?[\d\s().-]+$/.test(raw) || digits.length < 5 || digits.length > 15) {
      throw new Error('must be a phone number, best with the country code, such as +1 555 010 0200');
    }
    return raw;
  },
  /** @param {string} raw */
  countryCode(raw) {
    const digits = raw.replace(/^(\+|00)/, '');
    if (!/^[1-9]\d{0,3}$/.test(digits)) throw new Error('must be a country calling code in digits, such as 44');
    return digits;
  },
  /** @param {string} raw */
  mailbox(raw) {
    const address = /^[^<>]*<([^<>]+)>$/.exec(raw)?.[1] ?? raw;
    if (!EMAIL.test(address)) throw new Error('must be an e-mail address, or Name <address>');
    return raw;
  },
};

const slug = parsers.match(/^[A-Za-z0-9_-]{1,512}$/, 'may contain only letters, digits, "-" and "_"');
const url = parsers.url;

/**
 * Every variable of SPEC §2.2.
 * @type {Readonly<Record<string, VarSpec>>}
 */
export const ENV_VARS = Object.freeze({
  PORT: { default: 8080, parse: parsers.port(0) },
  HOST: {
    default: '127.0.0.1',
    parse: parsers.match(/^[A-Za-z0-9.:_%-]+$/, 'must be a host name or IP address without http://'),
  },
  PUBLIC_URL: { default: '', parse: url },
  DATA_DIR: { default: './data', parse: parsers.text },
  TRUST_PROXY: { default: false, parse: parsers.trustProxy },
  ADMIN_USERNAME: {
    default: 'admin',
    parse: parsers.match(/^[A-Za-z0-9._@+-]{1,64}$/, 'must be 1–64 letters, digits or . _ @ + -'),
  },
  ADMIN_PASSWORD: {
    default: '',
    secret: true,
    keepSpaces: true,
    parse: parsers.match(/^.{8,200}$/u, 'must be 8–200 characters long'),
  },
  AI_BASE_URL: { default: '', parse: url },
  AI_API_KEY: { default: '', secret: true, parse: parsers.text },
  AI_MODEL: { default: 'auto', parse: parsers.text },
  WHATSAPP_DRIVER: { default: 'mock', parse: parsers.oneOf(['mock', 'cloud', 'baileys', 'callmebot']) },
  OWNER_WHATSAPP: { default: '', parse: parsers.phone },
  WA_DEFAULT_COUNTRY: { default: '', parse: parsers.countryCode },
  WA_AUTOREPLY: { default: 'customers_only', parse: parsers.oneOf(['customers_only', 'all', 'off']) },
  WA_CLOUD_PHONE_NUMBER_ID: { default: '', parse: slug },
  WA_CLOUD_ACCESS_TOKEN: { default: '', secret: true, parse: parsers.text },
  WA_CLOUD_APP_SECRET: { default: '', secret: true, parse: parsers.text },
  WA_CLOUD_VERIFY_TOKEN: { default: '', secret: true, parse: parsers.text },
  WA_CLOUD_API_VERSION: { default: 'v27.0', parse: parsers.match(/^v\d{1,3}\.\d{1,2}$/, 'must look like v27.0') },
  WA_CLOUD_API_BASE: { default: 'https://graph.facebook.com', parse: url },
  WA_CLOUD_TEMPLATE_OWNER: { default: '', parse: slug },
  WA_CLOUD_TEMPLATE_UPDATE: { default: '', parse: slug },
  WA_CLOUD_TEMPLATE_LANG: {
    default: 'en',
    parse: parsers.match(/^[a-z]{2,3}([_-][A-Za-z]{2,4})?$/, 'must be a language code such as en or en_US'),
  },
  CALLMEBOT_API_KEY: { default: '', secret: true, parse: parsers.text },
  SMTP_HOST: { default: '', parse: parsers.match(/^[A-Za-z0-9.:_-]+$/, 'must be a host name without http://') },
  SMTP_PORT: { default: 587, parse: parsers.port(1) },
  SMTP_SECURE: { default: false, parse: parsers.bool },
  SMTP_USER: { default: '', parse: parsers.text },
  SMTP_PASS: { default: '', secret: true, keepSpaces: true, parse: parsers.text },
  SMTP_FROM: { default: '', parse: parsers.mailbox },
  OWNER_EMAIL: { default: '', parse: parsers.match(EMAIL, 'must be an e-mail address') },
});

/**
 * Validate one value for a variable. Used for the environment and for values typed into the admin UI.
 * @param {string} name
 * @param {string} raw
 * @returns {string | number | boolean} the default when `raw` is blank
 * @throws {Error} message without the variable name, e.g. `must be 1 or 0`
 */
export function parseVar(name, raw) {
  const spec = ENV_VARS[name];
  if (!spec) throw new Error(`unknown setting ${name}`);
  if (raw.trim() === '') return spec.default;
  const value = spec.keepSpaces ? raw : raw.trim();
  // A line break here would end up in an HTTP or SMTP header.
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error('must not contain line breaks or control characters');
  return spec.parse(value);
}

/**
 * Parse the text of a `.env` file: `KEY=VALUE` lines, `#` comments, optional `export `, single or double quotes.
 * Quoted text is taken literally (no escapes, no interpolation), so Windows paths and passwords need no care.
 * @param {string} text
 * @returns {Record<string, string>}
 * @throws {ConfigError} naming the line; the content is not repeated because it may be a secret
 */
export function parseEnv(text) {
  /** @type {Record<string, string>} */
  const out = {};
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) throw new ConfigError(`.env line ${index + 1}: expected NAME=value`);
    const [, name, rest] = match;
    const quote = rest[0];
    if (quote === '"' || quote === "'") {
      const end = rest.indexOf(quote, 1);
      if (end < 0) throw new ConfigError(`.env line ${index + 1}: the value of ${name} has no closing ${quote}`);
      if (!/^\s*(#.*)?$/.test(rest.slice(end + 1))) {
        throw new ConfigError(`.env line ${index + 1}: unexpected text after the quoted value of ${name}`);
      }
      out[name] = rest.slice(1, end);
    } else {
      out[name] = rest.replace(/(^|\s+)#.*$/, '').trim();
    }
  });
  return out;
}

/**
 * Read `.env` (when present) and the given environment, validate everything and apply defaults.
 * Nothing is written back to `process.env`.
 * @param {{ cwd?: string, env?: Record<string, string | undefined>, file?: string | false }} [options]
 *   `cwd`: folder of `.env` and base of a relative DATA_DIR; `file: false` skips the `.env` file
 * @returns {Readonly<Env>}
 * @throws {ConfigError} listing every invalid variable by name
 */
export function loadEnv(options = {}) {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const fromFile = options.file === false ? {} : readEnvFile(path.resolve(cwd, options.file ?? '.env'));

  /** @type {Record<string, any>} */
  const out = {};
  /** @type {string[]} */
  const explicit = [];
  /** @type {string[]} */
  const problems = [];
  for (const [name, spec] of Object.entries(ENV_VARS)) {
    const raw = String(env[name] ?? fromFile[name] ?? '');
    if (raw.trim() !== '') explicit.push(name);
    try {
      out[name] = parseVar(name, raw);
    } catch (err) {
      const shown = spec.secret ? '' : ` (got ${JSON.stringify(raw.trim().slice(0, 80))})`;
      problems.push(`${name} ${errorMessage(err)}${shown}`);
    }
  }
  if (problems.length > 0) throw new ConfigError(`Invalid settings:\n  - ${problems.join('\n  - ')}`, problems);

  out.DATA_DIR = path.resolve(cwd, out.DATA_DIR);
  if (out.PUBLIC_URL === '') out.PUBLIC_URL = `http://localhost:${out.PORT}`;
  if (!explicit.includes('SMTP_SECURE')) out.SMTP_SECURE = out.SMTP_PORT === 465;
  out.explicit = Object.freeze(explicit);
  return /** @type {Readonly<Env>} */ (Object.freeze(out));
}

/** @param {string} file @returns {Record<string, string>} */
function readEnvFile(file) {
  if (!fs.existsSync(file)) return {};
  let text;
  try {
    text = readTextFile(file);
  } catch (err) {
    throw new ConfigError(`Cannot read ${file}: ${errorMessage(err)}`);
  }
  return parseEnv(text);
}
