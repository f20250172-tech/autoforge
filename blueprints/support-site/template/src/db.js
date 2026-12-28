// @ts-check
/**
 * Thin synchronous wrapper around `node:sqlite`.
 *
 * Why not use DatabaseSync directly: it silently binds NULL for parameters that were forgotten, treats an object
 * passed as the first parameter as named parameters, rejects booleans and `undefined`, returns null-prototype rows
 * and has no transactions helper. All of that is settled here once.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isPlainObject } from './util.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */
/** @typedef {import('node:sqlite').StatementSync} StatementSync */
/** @typedef {string | number | bigint | boolean | null | undefined | Uint8Array} SqlValue */
/** @typedef {Record<string, any>} Row */
/** @typedef {{ changes: number, lastInsertRowid: number }} RunResult */

const MAX_CACHED_STATEMENTS = 300;
const BUSY_TIMEOUT_MS = 5000;

/**
 * Load `node:sqlite` on first use, hiding only its "experimental feature" notice.
 * The notice is raised synchronously while the module loads, so swapping `emitWarning` for that moment is enough and
 * every other warning of the process stays visible.
 * @returns {typeof import('node:sqlite')}
 */
function loadSqlite() {
  const original = process.emitWarning;
  process.emitWarning = /** @type {typeof process.emitWarning} */ (
    /** @param {string | Error} warning @param {any[]} rest */
    (warning, ...rest) => {
      const text = warning instanceof Error ? warning.message : String(warning);
      const type = warning instanceof Error ? warning.name : (rest[0]?.type ?? rest[0]);
      if (type === 'ExperimentalWarning' && /sqlite/i.test(text)) return;
      Reflect.apply(original, process, [warning, ...rest]);
    }
  );
  try {
    const sqlite = process.getBuiltinModule('node:sqlite');
    if (!sqlite) throw new Error('This Node.js has no built-in SQLite. Install Node.js 22.16 or newer.');
    return sqlite;
  } finally {
    process.emitWarning = original;
  }
}

/**
 * The placeholders of a statement; those in texts and comments do not count.
 * @param {string} sql
 * @returns {{ count: number, numbered: Map<string, number> }} count: how many values belong to `?` or `?1`, or -1 for
 *   names (`:name`). numbered: the placeholders written with a number and that number.
 */
function readPlaceholders(sql) {
  const bare = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
  const names = /[:@$][A-Za-z_]/.test(bare);
  const marks = [...bare.matchAll(/\?\d*/g)].map((match) => match[0]);
  const numbered = new Map(marks.filter((mark) => mark !== '?').map((mark) => [mark, Number(mark.slice(1))]));
  if (numbered.size === 0) return { count: names ? -1 : marks.length, numbered };
  if (names || marks.includes('?')) {
    throw new TypeError(`SQL cannot mix numbered placeholders (?1) with other kinds: ${sql.trim().slice(0, 120)}`);
  }
  const numbers = new Set(numbered.values());
  const count = Math.max(...numbers);
  for (let i = 1; i <= count; i++) {
    if (!numbers.has(i)) throw new TypeError(`The placeholder ?${i} is missing in: ${sql.trim().slice(0, 120)}`);
  }
  return { count, numbered };
}

/** @param {SqlValue} value @param {string | number} where @returns {string | number | bigint | null | Uint8Array} */
function toSql(value, where) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'bigint' || value instanceof Uint8Array) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const kind = typeof value === 'number' ? String(value) : Object.prototype.toString.call(value).slice(8, -1);
  throw new TypeError(`SQL parameter ${where} has the unsupported value type ${kind}; convert it first`);
}

/** @param {unknown} err @returns {boolean} whether a UNIQUE or PRIMARY KEY constraint was violated */
export function isUniqueViolation(err) {
  const code = /** @type {{ errcode?: number }} */ (err)?.errcode;
  return code === 2067 || code === 1555 || code === 2579;
}

/** Open with `openDb()`. */
export class Db {
  /** @type {DatabaseSync} */
  #db;
  /**
   * Least recently used first.
   * @type {Map<string, { statement: StatementSync } & ReturnType<typeof readPlaceholders>>}
   */
  #statements = new Map();
  #depth = 0;
  #open = true;

  /** @param {DatabaseSync} database @param {string} file */
  constructor(database, file) {
    this.#db = database;
    /** Absolute path, or `:memory:`. */
    this.file = file;
  }

  get isOpen() {
    return this.#open;
  }

  get inTransaction() {
    return this.#depth > 0;
  }

  /**
   * Run a statement that returns no rows. Parameters are positional (`?`, `?1`) or one plain object (`:name`).
   * `undefined` is stored as NULL and booleans as 0/1; objects and dates are rejected.
   * @param {string} sql
   * @param {...(SqlValue | Record<string, SqlValue>)} params
   * @returns {RunResult}
   */
  run(sql, ...params) {
    const result = this.#prepare(sql).statement.run(...this.#bind(sql, params));
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }

  /**
   * First row, or undefined.
   * @param {string} sql
   * @param {...(SqlValue | Record<string, SqlValue>)} params
   * @returns {Row | undefined}
   */
  get(sql, ...params) {
    const row = this.#prepare(sql).statement.get(...this.#bind(sql, params));
    return row === undefined ? undefined : { ...row };
  }

  /**
   * @param {string} sql
   * @param {...(SqlValue | Record<string, SqlValue>)} params
   * @returns {Row[]}
   */
  all(sql, ...params) {
    return this.#prepare(sql).statement.all(...this.#bind(sql, params)).map((row) => ({ ...row }));
  }

  /**
   * Run a script of several statements without parameters (DDL, PRAGMA). Never build it from user input.
   * @param {string} sql
   */
  exec(sql) {
    this.#assertOpen();
    this.#db.exec(sql);
  }

  /**
   * Run `fn` atomically and return its result; any exception rolls everything back and is rethrown.
   * Nested calls use savepoints, so an inner failure that the caller catches undoes only the inner part.
   * `fn` must be synchronous. Emit bus events after the transaction: listeners cannot be rolled back.
   * @template T
   * @param {() => T} fn
   * @returns {T}
   */
  tx(fn) {
    this.#assertOpen();
    const level = this.#depth;
    // IMMEDIATE takes the write lock up front; a deferred transaction could fail with SQLITE_BUSY half-way through.
    this.#db.exec(level === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT tx_${level}`);
    this.#depth++;
    try {
      const result = fn();
      if (typeof (/** @type {any} */ (result)?.then) === 'function') {
        // The promise is abandoned; its own failure must not take the process down on top of this error.
        Promise.resolve(result).catch(() => {});
        throw new TypeError('db.tx() needs a synchronous function; do asynchronous work before or after it');
      }
      this.#db.exec(level === 0 ? 'COMMIT' : `RELEASE tx_${level}`);
      return result;
    } catch (err) {
      try {
        this.#db.exec(level === 0 ? 'ROLLBACK' : `ROLLBACK TO tx_${level}; RELEASE tx_${level}`);
      } catch {
        // SQLite already rolled back by itself (disk full, I/O error); the original error is the useful one.
      }
      throw err;
    } finally {
      this.#depth--;
    }
  }

  /** Close the database. Safe to call more than once. */
  close() {
    if (!this.#open) return;
    this.#open = false;
    this.#statements.clear();
    this.#db.close();
  }

  #assertOpen() {
    if (!this.#open) throw new Error('The database is closed.');
  }

  /** @param {string} sql */
  #prepare(sql) {
    this.#assertOpen();
    let entry = this.#statements.get(sql);
    if (entry) {
      this.#statements.delete(sql);
    } else {
      entry = { statement: this.#db.prepare(sql), ...readPlaceholders(sql) };
      const oldest = this.#statements.keys().next().value;
      if (this.#statements.size >= MAX_CACHED_STATEMENTS && oldest !== undefined) this.#statements.delete(oldest);
    }
    this.#statements.set(sql, entry);
    return entry;
  }

  /** @param {string} sql @param {(SqlValue | Record<string, SqlValue>)[]} params @returns {any[]} */
  #bind(sql, params) {
    const [first] = params;
    if (params.length === 1 && isPlainObject(first)) {
      /** @type {Record<string, any>} */
      const named = {};
      for (const [key, value] of Object.entries(first)) named[key] = toSql(value, `:${key}`);
      return [named];
    }
    const { count, numbered } = this.#prepare(sql);
    if (count >= 0 && count !== params.length) {
      throw new TypeError(`SQL expects ${count} parameter(s) but got ${params.length}: ${sql.trim().slice(0, 120)}`);
    }
    const values = params.map((value, i) => toSql(/** @type {SqlValue} */ (value), i + 1));
    // By their own name: Node.js 22.16 and 24.0 refuse numbered placeholders whose values are given by position.
    return numbered.size === 0 ? values : [Object.fromEntries([...numbered].map(([mark, n]) => [mark, values[n - 1]]))];
  }
}

/**
 * Open (and create) a database. The folder of a file database is created, readable by the owner only.
 * @param {string} file path, or `:memory:`
 * @returns {Db}
 */
export function openDb(file) {
  const memory = file === ':memory:';
  const target = memory ? file : path.resolve(file);
  if (!memory) fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const { DatabaseSync } = loadSqlite();
  /** @type {DatabaseSync | undefined} */
  let database;
  try {
    database = new DatabaseSync(target);
    database.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}; PRAGMA foreign_keys = ON;`);
    if (!memory) {
      try {
        database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
      } catch {
        // Some network file systems cannot do WAL; the slower default works too. When the file itself is the problem
        // (not a database, unreadable), this read fails as well and reports it.
        database.exec('PRAGMA schema_version');
      }
      try {
        // Customer data: keep other accounts of a shared machine out (no effect on Windows).
        fs.chmodSync(target, 0o600);
      } catch {
        // A mounted volume may belong to another user; the database is usable all the same.
      }
    }
    return new Db(database, target);
  } catch (err) {
    database?.close();
    throw new Error(`Cannot open the database ${target}: ${err instanceof Error ? err.message : err}`, { cause: err });
  }
}
