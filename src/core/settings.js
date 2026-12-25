// @ts-check
/**
 * JSON key/value settings stored in the `settings` table, with their built-in defaults (ARCHITECTURE.md §14).
 */
import { systemClock } from './clock.js';
import { ValidationError, errorMessage } from './errors.js';
import { deepMerge, isPlainObject, safeJsonParse } from './util.js';

/** @typedef {import('../types.js').Clock} Clock */
/** @typedef {import('../types.js').Db} Db */
/** @typedef {import('../types.js').SettingsStore} SettingsStore */
/** @typedef {import('../types.js').Role} Role */

/**
 * Value type of every known setting.
 * @typedef {{
 *   'server': { host: string, port: number },
 *   'llm.routes': import('../types.js').RoutesByRole,
 *   'llm.defaults': {
 *     temperature: Record<Role, number>,
 *     maxTokens: Record<Role, number>,
 *     cacheEnabled: boolean,
 *     dailyCallCap: number | null,
 *     dailyTokenCap: number | null,
 *   },
 *   'production': import('../types.js').ProductionSettings,
 *   'builder.defaults': {
 *     gates: { spec: boolean, plan: boolean, release: boolean },
 *     maxRepairRounds: number,
 *     maxReviewRounds: number,
 *     maxFiles: number,
 *     research: 'auto' | 'on' | 'off',
 *   },
 *   'safety': import('../types.js').SafetySettings,
 *   'research': {
 *     webEnabled: boolean,
 *     engines: string[],
 *     searxngUrl: string | null,
 *     allowLocal: boolean,
 *     maxPagesPerQuestion: number,
 *   },
 *   'lessons.defaults': { enabled: boolean, maxPerBuild: number, proposeAfterBuilds: boolean, autoApprove: boolean },
 * }} SettingsMap
 */

/** Names of the known settings. */
export const SETTINGS = Object.freeze({
  SERVER: /** @type {const} */ ('server'),
  LLM_ROUTES: /** @type {const} */ ('llm.routes'),
  LLM_DEFAULTS: /** @type {const} */ ('llm.defaults'),
  PRODUCTION: /** @type {const} */ ('production'),
  BUILDER_DEFAULTS: /** @type {const} */ ('builder.defaults'),
  SAFETY: /** @type {const} */ ('safety'),
  RESEARCH: /** @type {const} */ ('research'),
  LESSONS_DEFAULTS: /** @type {const} */ ('lessons.defaults'),
});

/**
 * Built-in defaults, deeply frozen. Read settings with `getSetting`, which returns a private mutable copy.
 * @type {Readonly<SettingsMap>}
 */
export const DEFAULT_SETTINGS = deepFreeze(
  /** @type {SettingsMap} */ ({
    'server': { host: '127.0.0.1', port: 4317 },
    'llm.routes': { plan: [], code: [], review: [], fast: [], chat: [] },
    'llm.defaults': {
      temperature: { plan: 0.2, code: 0.1, review: 0.1, fast: 0.2, chat: 0.5 },
      maxTokens: { plan: 8000, code: 12000, review: 6000, fast: 2000, chat: 1500 },
      cacheEnabled: true,
      dailyCallCap: null,
      dailyTokenCap: null,
    },
    'production': {
      enabled: false,
      windows: [{ days: [0, 1, 2, 3, 4, 5, 6], start: '09:00', end: '15:00' }],
      concurrency: 1,
    },
    'builder.defaults': {
      gates: { spec: false, plan: false, release: false },
      maxRepairRounds: 6,
      maxReviewRounds: 2,
      maxFiles: 40,
      research: 'auto',
    },
    'safety': {
      allowedCommands: ['node', 'npm', 'npx', 'git', 'python', 'python3', 'py', 'pip', 'pip3'],
      deniedPatterns: [],
      allowNetworkInstall: true,
      commandTimeoutMs: 300_000,
      maxOutputBytes: 200_000,
    },
    'research': {
      webEnabled: true,
      engines: ['freellmapi', 'duckduckgo'],
      searxngUrl: null,
      allowLocal: false,
      maxPagesPerQuestion: 6,
    },
    // A proposed lesson may contain text that came from the web, so by default a person decides about it.
    'lessons.defaults': { enabled: true, maxPerBuild: 8, proposeAfterBuilds: true, autoApprove: false },
  }),
);

/** Marks "no usable value", which `null` cannot: `null` is a legitimate stored value. */
const MISSING = Symbol('missing');

/**
 * Settings store over the `settings` table. Every read goes to the database, so changes made by another process
 * (CLI, dashboard) apply immediately. A row whose JSON is damaged is treated as if it were not there.
 * @param {Db} db
 * @param {Clock} [clock]
 * @returns {SettingsStore}
 */
export function createSettingsStore(db, clock = systemClock) {
  return {
    get(key, fallback) {
      const row = /** @type {{ value: string } | undefined} */ (
        db.get('SELECT value FROM settings WHERE key = ?', [key])
      );
      const stored = parse(row?.value);
      if (stored === MISSING) return fallback;
      if (isPlainObject(stored) && isPlainObject(fallback)) return deepMerge(fallback, stored);
      return /** @type {typeof fallback} */ (stored);
    },
    set(key, value) {
      if (typeof key !== 'string' || key === '') throw new ValidationError('A setting needs a non-empty key.');
      db.run(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, toJson(key, value), clock.now()],
      );
    },
    delete(key) {
      db.run('DELETE FROM settings WHERE key = ?', [key]);
    },
    all(prefix = '') {
      const rows = /** @type {{ key: string, value: string }[]} */ (
        db.all('SELECT key, value FROM settings ORDER BY key')
      );
      return Object.fromEntries(
        rows
          .filter((row) => row.key.startsWith(prefix))
          .map((row) => [row.key, parse(row.value)])
          .filter(([, value]) => value !== MISSING),
      );
    },
  };
}

/**
 * Read a known setting: the stored value merged over its default. Always has the shape of the default, even when
 * something that is not an object was stored, and is a fresh copy the caller may change.
 * @template {keyof SettingsMap} K
 * @param {SettingsStore} settings
 * @param {K} key one of `SETTINGS`
 * @returns {SettingsMap[K]}
 */
export function getSetting(settings, key) {
  if (!Object.hasOwn(DEFAULT_SETTINGS, key)) {
    throw new ValidationError(`Unknown setting "${String(key)}". Known: ${Object.keys(DEFAULT_SETTINGS).join(', ')}.`);
  }
  const defaults = structuredClone(DEFAULT_SETTINGS[key]);
  const value = settings.get(key, defaults);
  return isPlainObject(value) ? value : defaults;
}

/** @param {string | undefined} text @returns {unknown} the parsed value, or MISSING */
function parse(text) {
  return safeJsonParse(text, /** @type {unknown} */ (MISSING));
}

/** @param {string} key @param {unknown} value @returns {string} */
function toJson(key, value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch (err) {
    throw new ValidationError(`The setting "${key}" cannot be stored as JSON: ${errorMessage(err)}`);
  }
  // undefined, functions and symbols have no JSON form; storing nothing would look like success.
  if (text === undefined) {
    throw new ValidationError(`The setting "${key}" has no JSON value (${typeof value}). Use delete() to remove it.`);
  }
  return text;
}

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}
