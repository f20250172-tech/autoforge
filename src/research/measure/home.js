// @ts-check
/**
 * The home of a measurement: an installation of its own next to the results, removed when they are complete.
 *
 * It starts with an empty research base and without lessons. Otherwise the second report about a question would be read
 * from the first one, and the measurement would show how well the bot remembers. It knows the models, the keys for web
 * search and the installed tools of the person, and what was used of the daily limits. In the home of the person only
 * the list of model calls changes: the calls of a measurement count there as well, or the next one would go over the
 * daily limits.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError } from '../../core/errors.js';
import { copyDir, removeDir } from '../../core/fsx.js';
import { getSetting } from '../../core/settings.js';
import { maskSecret } from '../../core/util.js';
import { BRAVE_KEY_SECRET, TAVILY_KEY_SECRET } from '../web.js';

/** @typedef {import('../../app.js').App} App */
/** @typedef {import('../../types.js').Db} Db */
/** @typedef {import('../../types.js').SecretStore} SecretStore */
/** @typedef {import('../../types.js').Services} Services */

const NAME = 'measuring-home';
/** Without this file in it, a folder of that name belongs to somebody else and is never touched. */
const MARKER = '.made-by-a-measurement';
const DAY_MS = 24 * 60 * 60_000;

/**
 * @typedef {object} MeasuringHome
 * @property {App} app
 * @property {(options: { isComplete: boolean }) => Promise<void>} close `isComplete`: nothing is left to do, so the
 *   home is removed. Otherwise it stays for a run that is half done
 */

/**
 * @param {string} folder of the measurement
 * @param {{ from: Services, createApp: typeof import('../../app.js').createApp,
 *   env: Record<string, string | undefined>, root?: string, clock?: import('../../types.js').Clock }} options `from`:
 *   the installation of the person
 * @returns {Promise<MeasuringHome>}
 */
export async function openMeasuringHome(folder, { from, createApp, env, root, clock }) {
  const home = path.join(folder, NAME);
  const isNew = !fs.existsSync(home) || fs.readdirSync(home).length === 0;
  if (!isNew && !fs.existsSync(path.join(home, MARKER))) {
    throw new ConfigError(`${home} was not made by a measurement. Choose another folder with --folder.`);
  }
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, MARKER), '');
  const app = await createApp({
    root, home, clock, logToConsole: false, loadCapabilities: false,
    env: { ...env, FORGE_HOME: home, FORGE_PROJECTS: path.join(home, 'projects') },
  });
  const close = async (/** @type {{ isComplete: boolean }} */ { isComplete }) => {
    try {
      giveBackUse(app.services.db, from.db);
    } finally {
      await app.close();
    }
    if (isComplete) await removeDir(home);
  };
  try {
    keepKeysInMemory(app.services.secrets, keysOf(from.secrets));
    // Measurements from before 28 December 2026 left the keys here when they were killed.
    app.services.db.run('DELETE FROM secrets');
    fs.rmSync(path.join(home, 'secret.key'), { force: true });
    // Calls that a crash kept back belong to the person before the limits are read.
    giveBackUse(app.services.db, from.db);
    replaceRows(from.db, app.services.db, 'llm_providers');
    copyUse(from.db, app.services.db, app.services.clock.now(), isNew);
    copySettings(from, app.services);
    await copyTools(from, app.services);
    await app.services.capabilities.loadAll();
    // A run that was cut off by a crash counts as running until somebody takes it over, and nobody else is here.
    /** @type {any} */ (app.services.engine).recoverOrphans({ force: true });
  } catch (err) {
    await close({ isComplete: isNew });
    throw err;
  }
  return { app, close };
}

/** @param {SecretStore} secrets @returns {Map<string, string>} those for models and for the search on the web */
function keysOf(secrets) {
  const searchKeys = [BRAVE_KEY_SECRET, TAVILY_KEY_SECRET];
  const names = secrets.list().map(({ name }) => name)
    .filter((name) => name.startsWith('llm.') || searchKeys.includes(name));
  return new Map(names.map((name) => [name, secrets.get(name) ?? '']));
}

/**
 * The folder of a measurement can be a shared place, and nothing cleans up after a crash or when the window is closed.
 * So the keys are never written there. Every part of the app asks this one store each time it needs a key, so it is
 * enough to answer from memory.
 * @param {SecretStore} store of the measuring home
 * @param {Map<string, string>} keys
 */
function keepKeysInMemory(store, keys) {
  /** @type {SecretStore} */
  const inMemory = {
    get: (name) => keys.get(name),
    has: (name) => keys.has(name),
    set: (name, value) => void keys.set(name, value),
    delete: (name) => void keys.delete(name),
    hint: (name) => (keys.has(name) ? maskSecret(keys.get(name) ?? '') : undefined),
    list: () => [...keys].map(([name, value]) => ({ name, hint: maskSecret(value), updatedAt: 0 })),
  };
  Object.assign(store, inMemory);
}

const COPIED = 'copied:';
/** One call is the same row in both lists. Together these are never the same for two calls. */
const SAME_CALL = ['ts', 'provider_id', 'model', 'status', 'latency_ms', 'prompt_tokens', 'completion_tokens'];

/** @param {Record<string, unknown>} call */
const callKey = (call) => SAME_CALL.map((name) => String(call[name])).join('|');

/**
 * The daily limits of free models and sources belong to the person, not to a home.
 * @param {Db} from @param {Db} to @param {number} now @param {boolean} isNew
 */
function copyUse(from, to, now, isNew) {
  to.run('DELETE FROM llm_calls WHERE purpose LIKE ?', [`${COPIED}%`]);
  addCalls(from.all('SELECT * FROM llm_calls WHERE ts >= ?', [now - DAY_MS]), to, COPIED);
  if (isNew) replaceRows(from, to, 'research_sources');
}

/** @param {Db} home of the measurement @param {Db} person */
function giveBackUse(home, person) {
  const calls = home.all('SELECT * FROM llm_calls WHERE purpose IS NULL OR purpose NOT LIKE ?', [`${COPIED}%`]);
  addCalls(calls, person, 'measuring:');
}

/**
 * Those that are not there yet: a measurement that stopped and went on gave some of them back before.
 * @param {Array<Record<string, any>>} calls @param {Db} to @param {string} prefix of the purpose
 */
function addCalls(calls, to, prefix) {
  if (calls.length === 0) return;
  const since = calls.reduce((earliest, { ts }) => Math.min(earliest, ts), Infinity);
  const known = new Set(to.all('SELECT * FROM llm_calls WHERE ts >= ?', [since]).map(callKey));
  // Without its run: the calls of a run are counted by its id. Without the text of an error, nobody needs it.
  for (const { id: _id, ...call } of calls.filter((one) => !known.has(callKey(one)))) {
    insert(to, 'llm_calls', { ...call, run_id: null, purpose: `${prefix}${call.purpose ?? ''}`, error: null });
  }
}

/** @param {Services} from @param {Services} to */
function copySettings({ settings: from }, { settings: to }) {
  for (const key of /** @type {const} */ (['llm.routes', 'research', 'safety'])) to.set(key, getSetting(from, key));
  // With stored answers the second and third report about a question would be copies of the first.
  to.set('llm.defaults', { ...getSetting(from, 'llm.defaults'), cacheEnabled: false });
  to.set('lessons.defaults', { ...getSetting(from, 'lessons.defaults'), enabled: false });
}

/**
 * All that are in use, with their files. Their stored data stays behind.
 * @param {Services} from
 * @param {Services} to
 */
async function copyTools(from, to) {
  for (const row of from.db.all("SELECT * FROM capabilities WHERE status = 'active'")) {
    const dir = path.join(to.paths.capabilitiesDir, String(row.name), String(row.version));
    if (!fs.existsSync(String(row.dir))) continue; // it does not work for the person either
    await copyDir(String(row.dir), dir);
    to.db.run('DELETE FROM capabilities WHERE name = ?', [String(row.name)]);
    insert(to.db, 'capabilities', { ...row, dir });
  }
}

/** @param {Db} from @param {Db} to @param {'llm_providers' | 'research_sources'} table */
function replaceRows(from, to, table) {
  to.run(`DELETE FROM ${table}`);
  for (const row of from.all(`SELECT * FROM ${table}`)) insert(to, table, row);
}

/** @param {Db} db @param {string} table @param {any} row */
function insert(db, table, row) {
  const names = Object.keys(row);
  const places = names.map(() => '?').join(', ');
  db.run(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${places})`, names.map((name) => row[name]));
}
