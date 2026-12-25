// @ts-check
/**
 * Synchronous SQLite access through `node:sqlite`: the `Db` wrapper, transactions and schema migrations.
 *
 * Facts about node:sqlite this module is built on (checked on Node 22.24):
 *  - Loading the module emits an ExperimentalWarning, so it is loaded on first use with only that warning filtered.
 *  - Rows have a null prototype; they are copied into ordinary objects.
 *  - Integers outside ±2^53 cannot be read as numbers: SELECTing one throws ERR_OUT_OF_RANGE.
 *  - Placeholders that receive no value are bound as NULL without an error. Extra values and unknown names do throw.
 *  - `prepare()` compiles only the first statement of its SQL text; use `exec()` for scripts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { systemClock } from './clock.js';
import { ConfigError, ForgeError, ValidationError, errorMessage } from './errors.js';
import { PRIVATE_DIR, PRIVATE_FILE, makePrivate } from './paths.js';
import { MIGRATIONS } from './schema.js';

/** @typedef {import('../types.js').Db} Db */
/** @typedef {import('../types.js').Clock} Clock */
/** @typedef {import('../types.js').SqlParams} SqlParams */
/** @typedef {import('../types.js').SqlValue} SqlValue */
/** @typedef {import('./schema.js').Migration} Migration */
/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */
/** @typedef {import('node:sqlite').StatementSync} StatementSync */

const MEMORY = ':memory:';
const MAX_CACHED_STATEMENTS = 200;
const SQLITE_BUSY = 5;
const WAL_ATTEMPTS = 100;
const WAL_PAUSE_MS = 50;

/**
 * Open (creating if needed) a SQLite database with AutoForge's connection settings.
 *
 * Parameters for `run` / `get` / `all` are either a positional array for `?` placeholders, or an object with bare
 * names: `{ id: 1 }` fills `:id`, `$id` or `@id`. A statement must not use one name with two different prefixes
 * (`:id` and `$id`), because the bare name would be ambiguous and node:sqlite throws. Prefixed keys work too.
 * A placeholder without a value silently becomes NULL (see the file header), so pass every name.
 * @param {string} file path, or `:memory:` for a private in-memory database
 * @returns {Db}
 */
export function openDb(file) {
  if (typeof file !== 'string' || file === '') {
    throw new ValidationError('openDb needs a database file path or ":memory:".');
  }
  const { DatabaseSync } = loadSqlite();
  const location = file === MEMORY ? MEMORY : path.resolve(file);
  /** @type {DatabaseSync | undefined} */
  let native;
  try {
    if (location !== MEMORY) {
      fs.mkdirSync(path.dirname(location), { recursive: true, mode: PRIVATE_DIR });
      protectFiles(location);
    }
    native = new DatabaseSync(location);
    // First, so that the pragmas below already wait for other processes instead of failing with "database is locked".
    native.exec('PRAGMA busy_timeout = 5000');
    if (location !== MEMORY) useWal(native);
    native.exec('PRAGMA synchronous = NORMAL');
    native.exec('PRAGMA foreign_keys = ON');
  } catch (err) {
    native?.close();
    throw new ForgeError(
      `Cannot open the database ${location}: ${errorMessage(err)}. ` +
        'Check that the folder is writable, the disk is not full and the file is an AutoForge database.',
      { code: 'E_DB_OPEN', details: { file: location }, cause: err },
    );
  }
  return wrap(native, location);
}

/**
 * Switch to write-ahead logging. SQLite does not apply `busy_timeout` to this step, so when several processes start
 * with a new database at the same moment, one of them would fail with "database is locked".
 * @param {DatabaseSync} native
 */
function useWal(native) {
  for (let attempt = 1; ; attempt++) {
    try {
      native.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (err) {
      const code = Number(/** @type {{ errcode?: number }} */ (err).errcode) & 0xff; // without the extended part
      if (code !== SQLITE_BUSY || attempt === WAL_ATTEMPTS) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAL_PAUSE_MS); // openDb is synchronous
    }
  }
}

/**
 * Keep other accounts out of the database. SQLite gives its side files the mode of the main file, so a new database is
 * created here, empty, with the right one. An existing file is never opened: closing it again would release the locks
 * that SQLite holds on it in this process.
 * @param {string} file
 */
function protectFiles(file) {
  try {
    fs.closeSync(fs.openSync(file, 'wx', PRIVATE_FILE));
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'EEXIST') throw err;
    for (const suffix of ['', '-wal', '-shm', '-journal']) makePrivate(`${file}${suffix}`, PRIVATE_FILE);
  }
}

/**
 * @param {DatabaseSync} native
 * @param {string} file
 * @returns {Db}
 */
function wrap(native, file) {
  /** Least recently used first. @type {Map<string, StatementSync>} */
  const statements = new Map();
  let closed = false;
  let depth = 0;
  /** SQLite rolled the whole transaction back by itself while `tx` callbacks are still on the stack. */
  let aborted = false;

  function assertUsable() {
    if (closed) throw new ForgeError(`The database ${file} is already closed.`, { code: 'E_DB_CLOSED' });
    if (aborted) {
      // Without this check a caller that caught the original error would go on writing outside any transaction.
      throw new ForgeError('The transaction was already rolled back by an earlier error; nothing more can run in it.', {
        code: 'E_DB_TX_ABORTED',
      });
    }
  }

  /**
   * @template T
   * @param {() => T} operation
   * @returns {T}
   */
  function guarded(operation) {
    assertUsable();
    try {
      return operation();
    } catch (err) {
      // Full disk, I/O errors and `OR ROLLBACK` end the transaction. `isTransaction` needs Node 22.16; on older
      // versions it is undefined and the problem surfaces when COMMIT fails.
      if (depth > 0 && native.isTransaction === false) aborted = true;
      throw err;
    }
  }

  /** @param {string} sql @returns {StatementSync} */
  function prepare(sql) {
    let statement = statements.get(sql);
    if (statement) statements.delete(sql);
    else statement = native.prepare(sql);
    statements.set(sql, statement);
    if (statements.size > MAX_CACHED_STATEMENTS) {
      statements.delete(/** @type {string} */ (statements.keys().next().value));
    }
    return statement;
  }

  /**
   * Best effort: SQLite may already have ended the transaction, and the error being handled is what matters.
   * @param {string} sql
   * @returns {boolean} whether the rollback ran
   */
  function rollback(sql) {
    try {
      native.exec(sql);
      return true;
    } catch {
      return false;
    }
  }

  return {
    file,
    exec(sql) {
      guarded(() => native.exec(sql));
    },
    run(sql, params) {
      const result = guarded(() => prepare(sql).run(...bindable(params)));
      return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
    },
    get(sql, params) {
      const row = guarded(() => prepare(sql).get(...bindable(params)));
      return /** @type {any} */ (row === undefined ? undefined : { ...row });
    },
    all(sql, params) {
      const rows = guarded(() => prepare(sql).all(...bindable(params)));
      return /** @type {any} */ (rows.map((row) => ({ ...row })));
    },
    tx(fn) {
      assertUsable();
      const outer = depth === 0;
      const savepoint = `forge_sp_${depth}`;
      native.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
      depth += 1;
      try {
        const result = fn();
        if (isThenable(result)) {
          // The callback keeps running after we throw; its own rejection must not crash the process as unhandled.
          Promise.resolve(result).catch(() => {});
          throw new ForgeError(
            'db.tx() was given an async function. Transactions must finish synchronously: await first, then call tx().',
            { code: 'E_DB_ASYNC_TX' },
          );
        }
        assertUsable();
        native.exec(outer ? 'COMMIT' : `RELEASE ${savepoint}`);
        return result;
      } catch (err) {
        if (outer) rollback('ROLLBACK');
        else if (!rollback(`ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`)) aborted = true;
        throw err;
      } finally {
        depth -= 1;
        if (outer) aborted = false;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      statements.clear();
      native.close();
    },
  };
}

/**
 * Bring a database up to the newest schema version.
 *
 * Each pending migration runs in its own transaction together with its bookkeeping row, so a failure leaves the
 * database at the last complete version. Safe when several processes start at once.
 * @param {Db} db
 * @param {readonly Migration[]} migrations numbered 1, 2, 3… (any order)
 * @param {Clock} [clock]
 * @returns {number[]} the versions applied by this call, ascending
 */
export function migrate(db, migrations, clock = systemClock) {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  ordered.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new ConfigError(
        `Migrations must be numbered 1, 2, 3… without gaps or duplicates; found ${migration.version} ` +
          `("${migration.name}") where ${index + 1} was expected.`,
        { expected: index + 1, found: migration.version },
      );
    }
  });
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at INTEGER NOT NULL
  )`);
  assertKnownHistory(db, ordered.length);

  /** @type {number[]} */
  const applied = [];
  for (const { version, name, sql } of ordered) {
    try {
      const ran = db.tx(() => {
        // Checked under the write lock: another process may have applied it since we started.
        if (db.get('SELECT 1 FROM schema_migrations WHERE version = ?', [version])) return false;
        db.exec(sql);
        db.run('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)', [
          version,
          name,
          clock.now(),
        ]);
        return true;
      });
      if (ran) applied.push(version);
    } catch (err) {
      throw new ForgeError(
        `Database migration ${version} ("${name}") failed and was rolled back: ${errorMessage(err)}`,
        { code: 'E_DB_MIGRATION', details: { version, name, file: db.file }, cause: err },
      );
    }
  }
  return applied;
}

/**
 * Open a database and bring it to the current AutoForge schema.
 * @param {string} file path or `:memory:`
 * @param {Clock} [clock]
 * @returns {Db}
 */
export function openDatabase(file, clock = systemClock) {
  const db = openDb(file);
  try {
    migrate(db, MIGRATIONS, clock);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * @param {Db} db
 * @param {number} newestKnown
 */
function assertKnownHistory(db, newestKnown) {
  const versions = db
    .all('SELECT version FROM schema_migrations ORDER BY version')
    .map((row) => /** @type {number} */ (row.version));
  const newest = versions.at(-1) ?? 0;
  if (newest > newestKnown) {
    throw new ConfigError(
      `The database ${db.file} was created by a newer AutoForge (schema version ${newest}, this one knows ` +
        `${newestKnown}). Update AutoForge, or point FORGE_HOME at another data directory.`,
      { file: db.file, databaseVersion: newest, knownVersion: newestKnown },
    );
  }
  if (versions.some((version, index) => version !== index + 1)) {
    throw new ConfigError(
      `The database ${db.file} has an inconsistent migration history (${versions.join(', ')}). ` +
        'Restore it from a backup, or point FORGE_HOME at another data directory.',
      { file: db.file, versions },
    );
  }
}

/**
 * Arguments for a node:sqlite statement call.
 * @param {SqlParams} [params]
 * @returns {any[]}
 */
function bindable(params) {
  if (params === undefined) return [];
  if (!Array.isArray(params)) return [params];
  const [first] = params;
  if (typeof first === 'object' && first !== null && !ArrayBuffer.isView(first)) {
    // node:sqlite would take a leading object for a set of named parameters and could bind NULL instead of failing.
    throw new ValidationError('SQL parameter 1 is an object. Store objects as JSON text (JSON.stringify).');
  }
  return params;
}

/** @param {unknown} value @returns {value is PromiseLike<unknown>} */
function isThenable(value) {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (/** @type {any} */ (value).then) === 'function'
  );
}

/**
 * Load node:sqlite without its "SQLite is an experimental feature" warning. The filter exists only during this
 * synchronous call, so it cannot affect warnings raised by anybody else.
 * @returns {typeof import('node:sqlite')}
 */
function loadSqlite() {
  const original = process.emitWarning;
  process.emitWarning = /** @type {typeof process.emitWarning} */ (
    (/** @type {string | Error} */ warning, /** @type {any[]} */ ...rest) => {
      const type = warning instanceof Error ? warning.name : (rest[0]?.type ?? rest[0]);
      const text = warning instanceof Error ? warning.message : String(warning);
      if (type === 'ExperimentalWarning' && text.startsWith('SQLite is an experimental feature')) return;
      Reflect.apply(original, process, [warning, ...rest]);
    }
  );
  /** @type {typeof import('node:sqlite') | undefined} */
  let sqlite;
  try {
    sqlite = process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = original;
  }
  if (!sqlite) {
    throw new ConfigError(
      `This Node.js (${process.version}) has no built-in SQLite. Install Node.js 22.13 or newer ` +
        'and do not start it with --no-experimental-sqlite.',
    );
  }
  return sqlite;
}
