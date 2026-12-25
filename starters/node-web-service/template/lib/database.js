// @ts-check
/**
 * The database: one SQLite file, readable by this account only, brought up to date by migrations.
 *
 * Why not `node:sqlite` directly: it silently stores NULL for a parameter that was forgotten, refuses booleans, and has
 * no transactions helper. All of that is settled here once.
 */
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage } from './errors.js';
import { sha256 } from './security.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */
/** @typedef {import('node:sqlite').StatementSync} StatementSync */
/** @typedef {Record<string, any>} Row */

export const DATABASE_FILE = 'app.db';
const MAX_STATEMENTS = 300;

/** Load `node:sqlite` without its notice about being experimental; every other warning stays. */
function loadSqlite() {
  const original = process.emitWarning;
  process.emitWarning = /** @type {typeof process.emitWarning} */ ((/** @type {any[]} */ ...args) => {
    if (!/sqlite/i.test(String(args[0]))) Reflect.apply(original, process, args);
  });
  try {
    const sqlite = process.getBuiltinModule('node:sqlite');
    if (!sqlite) throw new Error('This Node.js has no built-in SQLite. Please install Node.js 22.13 or newer.');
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

/** Whether an INSERT or UPDATE failed because the value must be unique and exists already. @param {unknown} err */
export function isUniqueViolation(err) {
  return [2067, 1555, 2579].includes(Number(/** @type {{ errcode?: number }} */ (err)?.errcode));
}

/** Open it with `openDatabase()`. */
export class Database {
  /** @type {DatabaseSync} */
  #db;
  /** @type {Map<string, { statement: StatementSync, count: number, names: string[] }>} least recently used first */
  #statements = new Map();
  #depth = 0;
  #open = true;

  /** @param {DatabaseSync} db */
  constructor(db) {
    this.#db = db;
  }

  /**
   * INSERT, UPDATE, DELETE. Values take the place of `?` in order, or of `:name` from one object.
   * @param {string} sql @param {...any} values
   * @returns {{ changes: number, lastInsertRowid: number }}
   */
  run(sql, ...values) {
    const { statement, bound } = this.#prepare(sql, values);
    const result = statement.run(...bound);
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }

  /** The first row, or undefined. @param {string} sql @param {...any} values @returns {Row | undefined} */
  get(sql, ...values) {
    const { statement, bound } = this.#prepare(sql, values);
    const row = statement.get(...bound);
    return row === undefined ? undefined : { ...row };
  }

  /** All rows. @param {string} sql @param {...any} values @returns {Row[]} */
  all(sql, ...values) {
    const { statement, bound } = this.#prepare(sql, values);
    return statement.all(...bound).map((row) => ({ ...row }));
  }

  /**
   * Do all of it or nothing: an error undoes every change made in `fn` and is thrown again. May be nested.
   * @template T @param {() => T} fn must not be async @returns {T}
   */
  tx(fn) {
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

  /** @param {string} sql @param {any[]} values */
  #prepare(sql, values) {
    let entry = this.#statements.get(sql);
    this.#statements.delete(sql);
    if (!entry) {
      const bare = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
      const names = [...bare.matchAll(/[:@$]([A-Za-z_]\w*)/g)].map((match) => match[1]);
      const count = names.length > 0 || /\?\d/.test(bare) ? -1 : bare.split('?').length - 1;
      entry = { statement: this.#db.prepare(sql), count, names };
      const oldest = String(this.#statements.keys().next().value);
      if (this.#statements.size >= MAX_STATEMENTS) this.#statements.delete(oldest);
    }
    this.#statements.set(sql, entry);
    return { statement: entry.statement, bound: this.#bind(sql, entry, values) };
  }

  /** @param {string} sql @param {{ count: number, names: string[] }} entry @param {any[]} values @returns {any[]} */
  #bind(sql, { count, names }, values) {
    const list = values.length === 1 && Array.isArray(values[0]) ? values[0] : values;
    if (names.length > 0) {
      const given = Object.entries(list[0] ?? {});
      const missing = names.find((name) => !given.some(([key]) => key === name));
      if (missing) throw new TypeError(`The value :${missing} is missing for this SQL: ${sql.trim().slice(0, 120)}`);
      return [Object.fromEntries(given.map(([key, value]) => [key, toSql(value, `:${key}`)]))];
    }
    if (count >= 0 && count !== list.length) {
      throw new TypeError(`This SQL needs ${count} value(s) but got ${list.length}: ${sql.trim().slice(0, 120)}`);
    }
    return list.map((value, i) => toSql(value, `number ${i + 1}`));
  }
}

/* ------------------------------------------------------------------------------------------- migrations */

/** Tables of the foundation begin with `lib_`, so a project can use every other name. */
const FOUNDATION = [`
CREATE TABLE lib_account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  password_hash TEXT NOT NULL,
  generated_digest TEXT,
  first_login_at INTEGER
) STRICT;
CREATE TABLE lib_sessions (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE lib_browsers (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL
) STRICT;`];

/** Thrown when a migration that ran is not the same any more. */
class ChangedMigration extends Error {}

/**
 * @param {DatabaseSync} raw @param {Database} db @param {string} owner @param {readonly string[]} migrations
 * @param {number} now
 */
function migrate(raw, db, owner, migrations, now) {
  raw.exec(`CREATE TABLE IF NOT EXISTS lib_migrations (
    owner TEXT NOT NULL, number INTEGER NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL,
    PRIMARY KEY (owner, number)) STRICT`);
  const done = () => db.all('SELECT number, checksum FROM lib_migrations WHERE owner = ? ORDER BY number', owner);
  // Spaces and line breaks may be tidied up later.
  const checksum = (/** @type {string} */ sql) => sha256(sql.replace(/\s+/g, ' ').trim());
  for (const row of done()) {
    const sql = migrations[row.number - 1];
    if (sql === undefined || checksum(sql) !== row.checksum) {
      throw new ChangedMigration(`Migration ${row.number} has already run on this database, but its text was changed `
        + 'or removed since. Put back the old text and add the change as a new migration at the end of the list. If '
        + 'the data is not needed, stop the program and delete the data folder instead.');
    }
  }
  migrations.forEach((sql, i) => {
    db.tx(() => {
      if (done().length > i) return; // done earlier, or just now by another process
      try {
        raw.exec(sql);
      } catch (err) {
        throw new Error(`Migration ${i + 1} failed, nothing of it was kept: ${errorMessage(err)}`, { cause: err });
      }
      db.run('INSERT INTO lib_migrations VALUES (?, ?, ?, ?)', owner, i + 1, checksum(sql), now);
    });
  });
}

/** Whether nobody has signed in and the tables of the project hold no row at all. @param {Database} db */
function isUnused(db) {
  if (db.get('SELECT 1 AS yes FROM lib_account WHERE first_login_at IS NOT NULL')) return false;
  const tables = db.all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'lib\\_%' ESCAPE '\\' "
    + "AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'");
  return tables.every(({ name }) => (
    db.get(`SELECT 1 AS yes FROM "${name.replaceAll('"', '""')}" LIMIT 1`) === undefined));
}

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
 * @returns {Database}
 */
export function openDatabase(folder, migrations = [], now = Date.now()) {
  if (!Array.isArray(migrations) || migrations.some((sql) => typeof sql !== 'string' || sql.trim() === '')) {
    throw new TypeError('migrations must be a list of SQL texts, for example [`CREATE TABLE … STRICT;`]');
  }
  preparePrivateFolder(folder);
  const file = path.join(folder, DATABASE_FILE);
  const raw = openFile(file);
  const db = new Database(raw);
  try {
    migrate(raw, db, 'foundation', FOUNDATION, now);
    migrate(raw, db, 'project', migrations, now);
    return db;
  } catch (err) {
    const startAgain = err instanceof ChangedMigration && isUnused(db);
    db.close();
    if (!startAgain) throw err;
    // While a project is being built its first migration still changes. A database without any data is set aside.
    fs.renameSync(file, `${file}.unused-${now}`);
    return openDatabase(folder, migrations, now);
  }
}

/** For tools that work on the data of a service: changes no table. @param {string} folder @returns {Database} */
export function openExisting(folder) {
  const file = path.join(folder, DATABASE_FILE);
  if (!fs.existsSync(file)) throw new Error(`There is no database in ${folder}. Start the service once first.`);
  return new Database(openFile(file));
}
