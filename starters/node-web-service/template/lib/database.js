// @ts-check
/**
 * The database: one SQLite file, readable by this account only, brought up to date by migrations.
 *
 * Why not `node:sqlite` directly: it silently stores NULL for a parameter that was forgotten, refuses booleans, and has
 * no transactions helper. All of that is settled here once.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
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

/** Without texts, quoted names and comments. @param {string} sql */
const bareSql = (sql) => (
  sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g, ' '));

/** Whether an INSERT or UPDATE failed because the value must be unique and exists already. @param {unknown} err */
export function isUniqueViolation(err) {
  return [2067, 1555, 2579].includes(Number(/** @type {{ errcode?: number }} */ (err)?.errcode));
}

/** Whether the code that runs now belongs to a request that must change nothing. @type {AsyncLocalStorage<true>} */
const reading = new AsyncLocalStorage();

/** Run `fn`, and everything it starts, without the right to change the database. @template T @param {() => T} fn */
export const readingOnly = (fn) => reading.run(true, fn);

const refuseChange = () => new Error('A GET must not change anything: use POST, PUT, PATCH or DELETE');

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
    if (reading.getStore()) throw refuseChange();
    const { statement, bound } = this.#prepare(sql, values);
    const result = statement.run(...bound);
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }

  /** The first row, or undefined. @param {string} sql @param {...any} values @returns {Row | undefined} */
  get(sql, ...values) {
    const { statement, bound } = this.#prepare(sql, values);
    const row = this.#read(() => statement.get(...bound));
    return row === undefined ? undefined : { ...row };
  }

  /** All rows. @param {string} sql @param {...any} values @returns {Row[]} */
  all(sql, ...values) {
    const { statement, bound } = this.#prepare(sql, values);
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

  /** @param {string} sql @param {any[]} values */
  #prepare(sql, values) {
    let entry = this.#statements.get(sql);
    this.#statements.delete(sql);
    if (!entry) {
      const bare = bareSql(sql);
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
) STRICT;`, `
CREATE TABLE lib_links (
  token_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
) STRICT;
ALTER TABLE lib_account ADD COLUMN generated INTEGER NOT NULL DEFAULT 0;
UPDATE lib_account SET generated = 1 WHERE generated_digest IS NOT NULL;
ALTER TABLE lib_account DROP COLUMN generated_digest;
ALTER TABLE lib_account DROP COLUMN first_login_at;`];

/** Tables whose references point to a table that does not exist. @param {Database} db @returns {Set<string>} */
const withLostReference = (db) => new Set(db.all(`SELECT DISTINCT t.name FROM sqlite_schema t
  JOIN pragma_foreign_key_list(t.name) f WHERE t.type = 'table'
  AND NOT EXISTS (SELECT 1 FROM sqlite_schema p WHERE p.type = 'table' AND lower(p.name) = lower(f."table"))`)
  .map((row) => row.name));

/** @param {Database} db @returns {string[]} */
const tableNames = (db) => db.all("SELECT name FROM sqlite_schema WHERE type = 'table'").map((row) => row.name);

/** BEGIN, COMMIT and ROLLBACK as statements of their own; the BEGIN of a trigger stands inside of one. */
const TRANSACTION = /(?:^|;)\s*(?:BEGIN|COMMIT|ROLLBACK|END\s+TRANSACTION)\b/i;

/**
 * Run one migration of the project inside the transaction that is open.
 * @param {DatabaseSync} raw @param {Database} db @param {string} sql @throws {Error} when it would damage the data
 */
function applyChecked(raw, db, sql) {
  if (TRANSACTION.test(bareSql(sql))) {
    throw new Error('Each migration is a transaction already. Remove BEGIN, COMMIT and ROLLBACK.');
  }
  const [tables, lostBefore] = [tableNames(db), withLostReference(db)];
  raw.exec(sql);
  const reserved = tableNames(db).find((name) => /^lib_/i.test(name) && !tables.includes(name));
  if (reserved) {
    throw new Error(`The table "${reserved}" needs another name: names that begin with lib_ belong to the foundation.`);
  }
  const lost = [...withLostReference(db)].find((name) => tables.includes(name) && !lostBefore.has(name));
  if (lost) {
    throw new Error(`The table "${lost}" would refer to a table that does not exist any more. To rebuild a table: `
      + 'create the new one under another name, copy the rows, drop the old one, then rename the new one.');
  }
  let orphan;
  try {
    [orphan] = db.all('PRAGMA foreign_key_check');
  } catch (err) {
    throw new Error(`${errorMessage(err)}. A table can refer only to a column that is PRIMARY KEY or UNIQUE.`);
  }
  if (orphan) {
    throw new Error(`Rows of the table "${orphan.table}" would refer to rows of "${orphan.parent}" that do not exist.`);
  }
}

/**
 * @param {DatabaseSync} raw @param {Database} db @param {'foundation' | 'project'} owner
 * @param {readonly string[]} migrations @param {number} now @param {string} folder named in the advice
 */
function migrate(raw, db, owner, migrations, now, folder) {
  raw.exec(`CREATE TABLE IF NOT EXISTS lib_migrations (
    owner TEXT NOT NULL, number INTEGER NOT NULL, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL,
    PRIMARY KEY (owner, number)) STRICT`);
  // Spaces and line breaks may be tidied up later.
  const checksum = (/** @type {string} */ sql) => sha256(sql.replace(/\s+/g, ' ').trim());
  /** @returns {number} how many have run, all of them with the text they have now */
  const countDone = () => {
    const done = db.all('SELECT number, checksum FROM lib_migrations WHERE owner = ? ORDER BY number', owner);
    for (const { number, checksum: before } of done) {
      const sql = migrations[number - 1];
      if (sql !== undefined && checksum(sql) === before) continue;
      throw new Error(`Migration ${number} of the ${owner} has already run on this database, but its text was changed `
        + 'or removed since. Nothing was changed. While you are still developing, stop the program and delete the data '
        + `folder ${path.resolve(folder)}. If it holds real data, put back the old text and add the change as a new `
        + 'migration at the end of the list.');
    }
    return done.length;
  };
  for (let i = countDone(); i < migrations.length; i++) {
    const sql = migrations[i];
    // Otherwise dropping a table that is being rebuilt would delete every row that refers to it. SQLite ignores this
    // setting inside a transaction.
    raw.exec('PRAGMA foreign_keys = OFF');
    try {
      db.tx(() => {
        if (countDone() > i) return; // done just now by another process
        try {
          if (owner === 'project') applyChecked(raw, db, sql);
          else raw.exec(sql);
        } catch (err) {
          throw new Error(`Migration ${i + 1} failed, nothing of it was kept: ${errorMessage(err)}`, { cause: err });
        }
        db.run('INSERT INTO lib_migrations VALUES (?, ?, ?, ?)', owner, i + 1, checksum(sql), now);
      });
    } finally {
      raw.exec('PRAGMA foreign_keys = ON');
    }
  }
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
  return openMigrated(folder, [['foundation', FOUNDATION], ['project', migrations]], now);
}

/** A database file is never renamed, moved or deleted here, whatever is wrong with it.
 * @param {string} folder @param {['foundation' | 'project', readonly string[]][]} lists @param {number} now */
function openMigrated(folder, lists, now) {
  const raw = openFile(path.join(folder, DATABASE_FILE));
  const db = new Database(raw);
  try {
    for (const [owner, migrations] of lists) migrate(raw, db, owner, migrations, now, folder);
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
  return openMigrated(folder, [['foundation', FOUNDATION]], Date.now());
}
