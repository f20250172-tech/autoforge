// @ts-check
/**
 * The database: one SQLite file, readable by this account only, brought up to date by migrations.
 *
 * Why not `node:sqlite` directly: it silently stores NULL for a parameter that was forgotten, refuses booleans,
 * runs only the first of several statements without a word, and has no transactions helper. All of that is settled here once.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage, namesWhatExists } from './errors.js';
import { requireKeepingAtStart } from './keep-data.js';
import { tablesMadeBy } from './keep-rules.js';
import { bareSql, FOUNDATION, migrate } from './migrations.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */
/** @typedef {import('node:sqlite').StatementSync} StatementSync */
/** @typedef {Record<string, any>} Row */
/** @typedef {{ number: string, file: string, migrations: readonly string[] }} FeatureMigrations */

export const DATABASE_FILE = 'app.db';
const MAX_STATEMENTS = 300;
const OF_FOUNDATION = { owner: 'foundation', name: 'the foundation', migrations: FOUNDATION };

/** Load `node:sqlite` without its notice about being experimental; every other warning stays. */
function loadSqlite() {
  const original = process.emitWarning;
  process.emitWarning = /** @type {typeof process.emitWarning} */ ((/** @type {any[]} */ ...args) => {
    if (!/sqlite/i.test(String(args[0]))) Reflect.apply(original, process, args);
  });
  try {
    const sqlite = process.getBuiltinModule('node:sqlite');
    if (!sqlite) throw new Error('This Node.js has no built-in SQLite. Please install Node.js 22.16 or newer.');
    return sqlite;
  } finally {
    process.emitWarning = original;
  }
}

/** @param {unknown} value @param {string} where @returns {string | number | bigint | null | Uint8Array} */
function toSql(value, where) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'bigint' || value instanceof Uint8Array) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const kind = typeof value === 'number' ? value : 'an object';
  throw new TypeError(`SQL value ${where} is ${kind}; store a text or a number`);
}

/** Whether a text holds more than one statement. Those in the body of a trigger belong to it. @param {string} sql */
const hasSeveral = (sql) => (
  /;[\s;]*[^\s;]/.test(bareSql(sql).replace(/^\s*CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b[\s\S]*?;\s*END\b/i, ' ')));

/**
 * @typedef {object} Placeholders of a statement; those in texts and comments do not count
 * @property {string[]} names those written as `:name`
 * @property {Map<string, number>} numbered those written as `?1`, and their number
 * @property {number} count how many values belong to `?` or `?1`
 */

/** @param {string} sql @returns {Placeholders} */
function readPlaceholders(sql) {
  const bare = bareSql(sql);
  const names = [...bare.matchAll(/[:@$]([A-Za-z_]\w*)/g)].map((match) => match[1]);
  const marks = [...bare.matchAll(/\?\d*/g)].map((match) => match[0]);
  const numbered = new Map(marks.filter((mark) => mark !== '?').map((mark) => [mark, Number(mark.slice(1))]));
  if (numbered.size === 0) return { names, numbered, count: marks.length };
  if (names.length > 0 || marks.includes('?')) {
    throw new TypeError(`SQL cannot mix numbered placeholders (?1) with other kinds: ${sql.trim().slice(0, 120)}`);
  }
  const numbers = new Set(numbered.values());
  const count = Math.max(...numbers);
  for (let i = 1; i <= count; i++) {
    if (!numbers.has(i)) throw new TypeError(`The placeholder ?${i} is missing in: ${sql.trim().slice(0, 120)}`);
  }
  return { names, numbered, count };
}

/** Whether an INSERT or UPDATE failed because the value must be unique and exists already. @param {unknown} err */
export function isUniqueViolation(err) {
  return [2067, 1555, 2579].includes(Number(/** @type {{ errcode?: number }} */ (err)?.errcode));
}

/** Whether the code that runs now belongs to a request that must change nothing. @type {AsyncLocalStorage<true>} */
const reading = new AsyncLocalStorage();

/** Run `fn`, and everything it starts, without the right to change the database. @template T @param {() => T} fn */
export const readingOnly = (fn) => reading.run(true, fn);

const refuseChange = () => new Error('A GET must not change anything: use POST, PUT, PATCH or DELETE');

/** Those of a service that does not listen yet. @type {WeakSet<Database>} */
const starting = new WeakSet();
/** Until `started(db)` nothing stored can be deleted, rebuilt or put back. @param {Database} db */
export const starts = (db) => void starting.add(db);
/** @param {Database} db */
export const started = (db) => void starting.delete(db);

/** Open it with `openDatabase()`. */
export class Database {
  /** @type {DatabaseSync} */
  #db;
  /** @type {Map<string, { statement: StatementSync } & Placeholders>} least recently used first */
  #statements = new Map();
  #depth = 0;
  #open = true;

  /** @param {DatabaseSync} db */
  constructor(db) {
    this.#db = db;
  }

  /**
   * INSERT, UPDATE, DELETE. Values take the place of `?` (or `?1`) in order, or of `:name` from one object.
   * @param {string} sql @param {...any} values
   * @returns {{ changes: number, lastInsertRowid: number }}
   */
  run(sql, ...values) {
    if (reading.getStore()) throw refuseChange();
    const { statement, bound } = this.#prepare('run', sql, values);
    const result = statement.run(...bound);
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }

  /** The first row, or undefined. @param {string} sql @param {...any} values @returns {Row | undefined} */
  get(sql, ...values) {
    const { statement, bound } = this.#prepare('get', sql, values);
    const row = this.#read(() => statement.get(...bound));
    return row === undefined ? undefined : { ...row };
  }

  /** All rows. @param {string} sql @param {...any} values @returns {Row[]} */
  all(sql, ...values) {
    const { statement, bound } = this.#prepare('all', sql, values);
    return this.#read(() => statement.all(...bound)).map((row) => ({ ...row }));
  }

  /** SQL that changes something can be given to `get` and `all` as well; SQLite itself refuses it here. @template T
   * @param {() => T} query @returns {T} */
  #read(query) {
    if (!reading.getStore()) return query();
    this.#db.exec('PRAGMA query_only = ON');
    try {
      return query();
    } catch (err) {
      throw Number(/** @type {{ errcode?: number }} */ (err)?.errcode) === 8 ? refuseChange() : err;
    } finally {
      this.#db.exec('PRAGMA query_only = OFF');
    }
  }

  /**
   * Do all of it or nothing: an error undoes every change made in `fn` and is thrown again. May be nested.
   * @template T @param {() => T} fn must not be async @returns {T}
   */
  tx(fn) {
    if (reading.getStore()) throw refuseChange();
    const level = this.#depth;
    // IMMEDIATE takes the write lock at once; otherwise the transaction could fail half-way as "database is locked".
    this.#db.exec(level === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT tx_${level}`);
    this.#depth++;
    try {
      const result = fn();
      if (typeof (/** @type {any} */ (result)?.then) === 'function') {
        Promise.resolve(result).catch(() => {}); // abandoned; its own failure must not end the program as well
        throw new TypeError('db.tx() needs a function without async; do slow work before or after it');
      }
      this.#db.exec(level === 0 ? 'COMMIT' : `RELEASE tx_${level}`);
      return result;
    } catch (err) {
      try {
        this.#db.exec(level === 0 ? 'ROLLBACK' : `ROLLBACK TO tx_${level}; RELEASE tx_${level}`);
      } catch {
        // SQLite has undone it already (disk full); the first error is the useful one.
      }
      throw err;
    } finally {
      this.#depth--;
    }
  }

  close() {
    if (!this.#open) return;
    this.#open = false;
    this.#statements.clear();
    this.#db.close();
  }

  /** @param {string} method @param {string} sql @param {any[]} values */
  #prepare(method, sql, values) {
    if (starting.has(this)) requireKeepingAtStart(sql);
    let entry = this.#statements.get(sql);
    this.#statements.delete(sql);
    if (!entry) {
      if (hasSeveral(sql)) {
        throw new TypeError(`db.${method} takes one statement; this SQL has several. Tables belong into migrations.`);
      }
      entry = { statement: this.#db.prepare(sql), ...readPlaceholders(sql) };
      const oldest = String(this.#statements.keys().next().value);
      if (this.#statements.size >= MAX_STATEMENTS) this.#statements.delete(oldest);
    }
    this.#statements.set(sql, entry);
    return { statement: entry.statement, bound: this.#bind(sql, entry, values) };
  }

  /** @param {string} sql @param {Placeholders} placeholders @param {any[]} values @returns {any[]} */
  #bind(sql, { count, names, numbered }, values) {
    const list = values.length === 1 && Array.isArray(values[0]) ? values[0] : values;
    if (names.length > 0) {
      const given = Object.entries(list[0] ?? {});
      const missing = names.find((name) => !given.some(([key]) => key === name));
      if (missing) throw new TypeError(`The value :${missing} is missing for this SQL: ${sql.trim().slice(0, 120)}`);
      return [Object.fromEntries(given.map(([key, value]) => [key, toSql(value, `:${key}`)]))];
    }
    if (count !== list.length) {
      throw new TypeError(`This SQL needs ${count} value(s) but got ${list.length}: ${sql.trim().slice(0, 120)}`);
    }
    const bound = list.map((value, i) => toSql(value, `number ${i + 1}`));
    // By their own name: Node.js 22.16 and 24.0 refuse numbered placeholders whose values are given by position.
    return numbered.size === 0 ? bound : [Object.fromEntries([...numbered].map(([mark, n]) => [mark, bound[n - 1]]))];
  }
}

Object.setPrototypeOf(Database.prototype, namesWhatExists('db', ['run', 'get', 'all', 'tx']));

/** @param {string} file @returns {DatabaseSync} */
function openFile(file) {
  // Created with the private mode before anything is in it; SQLite gives its side files (-wal, -shm) the same one.
  fs.closeSync(fs.openSync(file, 'a', 0o600));
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // A mounted folder may belong to another account; the database can be used all the same.
  }
  const { DatabaseSync } = loadSqlite();
  const raw = new DatabaseSync(file);
  try {
    raw.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    try {
      raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    } catch {
      raw.exec('PRAGMA schema_version'); // some network drives cannot do WAL; a damaged file fails here as well
    }
    return raw;
  } catch (err) {
    raw.close();
    throw new Error(`The database ${file} cannot be opened: ${errorMessage(err)}`, { cause: err });
  }
}

/** @param {string} folder */
function preparePrivateFolder(folder) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  // A folder that somebody uses for other things as well keeps its mode, or they would be locked out.
  if (!fs.readdirSync(folder).every((name) => name.startsWith(DATABASE_FILE))) return;
  try {
    fs.chmodSync(folder, 0o700);
  } catch {
    // See above.
  }
}

/**
 * @param {string} folder created when it is missing
 * @param {readonly string[]} [migrations] SQL texts in order; each runs once, completely or not at all
 * @param {number} [now]
 * @param {(message: string) => void} [warn] gets what a migration left behind that the owner should know
 * @param {readonly FeatureMigrations[]} [modules] the migrations of the feature modules, which come after the others
 * @returns {Database}
 */
export function openDatabase(folder, migrations = [], now = Date.now(), warn = () => {}, modules = []) {
  if (!Array.isArray(migrations) || migrations.some((sql) => typeof sql !== 'string' || sql.trim() === '')) {
    throw new TypeError('migrations must be a list of SQL texts, for example [`CREATE TABLE … STRICT;`]');
  }
  preparePrivateFolder(folder);
  /** @type {import('./migrations.js').MigrationList[]} */
  const lists = [{ owner: 'project', name: 'the project', migrations }];
  for (const { number, file, migrations: own } of modules) {
    // From the texts and not from the database: a feature is judged alike on an empty site and on one in use.
    lists.push({ owner: number, name: file, migrations: own,
      earlier: new Set(lists.flatMap((list) => list.migrations).flatMap(tablesMadeBy)) });
  }
  return openMigrated(folder, [OF_FOUNDATION, ...lists], now, warn);
}

/** A database file is never renamed, moved or deleted here, whatever is wrong with it.
 * @param {string} folder @param {import('./migrations.js').MigrationList[]} lists @param {number} now
 * @param {(message: string) => void} [warn] */
function openMigrated(folder, lists, now, warn = () => {}) {
  const raw = openFile(path.join(folder, DATABASE_FILE));
  const db = new Database(raw);
  try {
    for (const list of lists) migrate(raw, db, list, now, folder, warn);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/** For tools that work on the data of a service: leaves the tables of the project as they are.
 * @param {string} folder @returns {Database} */
export function openExisting(folder) {
  const file = path.join(folder, DATABASE_FILE);
  if (!fs.existsSync(file)) throw new Error(`There is no database in ${folder}. Start the service once first.`);
  return openMigrated(folder, [OF_FOUNDATION], Date.now());
}
