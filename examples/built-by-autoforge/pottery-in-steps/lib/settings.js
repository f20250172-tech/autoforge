// @ts-check
/**
 * Settings from the environment and the file `.env`. A variable of the environment wins over the file; an empty value
 * means "use the default". The variables are explained in `.env.example`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { errorMessage } from './errors.js';

/** @typedef {Record<string, string | undefined>} Env */
/** @typedef {false | number | string} TrustProxy number of proxies, or the header with the visitor's address */

/**
 * @typedef {object} Settings
 * @property {number} port
 * @property {string} host
 * @property {string} dataDir        as written; relative to the folder of the project
 * @property {TrustProxy} trustProxy
 * @property {string} publicUrl      without a slash at the end; '' when not set
 * @property {string} adminPassword  '' when not set
 * @property {string} defaultCountry calling code in digits; '' when not set
 */

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

/** @param {string} raw */
function readPort(raw) {
  const port = /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
  if (!(port <= 65535)) throw new Error('must be a whole number from 0 to 65535');
  return port;
}

/** @param {string} raw @returns {TrustProxy} */
function readTrustProxy(raw) {
  if (/^(0|false|no|off)$/i.test(raw)) return false;
  if (/^(true|yes|on)$/i.test(raw)) return 1;
  if (/^[1-9]$/.test(raw)) return Number(raw);
  // Such headers always contain a hyphen (Fly-Client-IP, CF-Connecting-IP); a typing mistake such as "ture" does not.
  if (/^[A-Za-z][A-Za-z0-9]*(-[A-Za-z0-9]+)+$/.test(raw)) return raw.toLowerCase();
  throw new Error('must be 0, the number of proxies in front of this service (usually 1), or the name of the header '
    + 'that carries the address of the visitor, such as Fly-Client-IP');
}

/** @param {string} raw */
function readUrl(raw) {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('must be the full address of the site, such as https://example.com');
  }
  return url.href.replace(/\/+$/, '');
}

/** @param {string} raw @returns {string} */
function readCallingCode(raw) {
  const code = /^(?:\+|00)?([1-9]\d{0,2})$/.exec(raw)?.[1];
  if (!code) throw new Error(`must be a calling code such as 49 or 44, not ${raw}`);
  return code;
}

/** @param {string} raw */
function readPassword(raw) {
  const length = [...raw].length;
  if (length < PASSWORD_MIN || length > PASSWORD_MAX) {
    throw new Error(`must have ${PASSWORD_MIN} to ${PASSWORD_MAX} characters`);
  }
  return raw;
}

/**
 * @param {Env} env
 * @returns {Settings}
 * @throws {Error} that names every wrong variable, without the values of secrets
 */
export function readSettings(env) {
  /** @type {string[]} */
  const problems = [];
  /** @template T @param {string} name @param {T} fallback @param {(raw: string) => T} read @returns {T} */
  const setting = (name, fallback, read) => {
    const raw = String(env[name] ?? '');
    if (raw.trim() === '') return fallback;
    try {
      // Spaces at the ends of a password belong to it.
      return read(name === 'ADMIN_PASSWORD' ? raw : raw.trim());
    } catch (err) {
      problems.push(`${name} ${errorMessage(err)}.`);
      return fallback;
    }
  };
  const settings = {
    port: setting('PORT', 3000, readPort),
    host: setting('HOST', '127.0.0.1', String),
    dataDir: setting('DATA_DIR', './data', String),
    trustProxy: setting('TRUST_PROXY', /** @type {TrustProxy} */ (false), readTrustProxy),
    publicUrl: setting('PUBLIC_URL', '', readUrl),
    adminPassword: setting('ADMIN_PASSWORD', '', readPassword),
    defaultCountry: setting('DEFAULT_COUNTRY', '', readCallingCode),
  };
  if (problems.length > 0) throw new Error(`Please correct these settings: ${problems.join(' ')}`);
  return settings;
}

/**
 * @param {string} folder where `.env` may be
 * @param {Env} [processEnv]
 * @returns {Env}
 */
export function readEnvironment(folder, processEnv = process.env) {
  const file = path.join(folder, '.env');
  if (!fs.existsSync(file)) return { ...processEnv };
  const bytes = fs.readFileSync(file);
  // Windows PowerShell writes UTF-16; both decoders drop a byte-order mark.
  const text = new TextDecoder(bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes);
  return { .../** @type {Env} */ (parseEnv(text)), ...processEnv };
}
