// @ts-check
/**
 * Migrations: the SQL texts that bring a database up to date, each of them once, completely or not at all, and the
 * checks that one of the project has not damaged the data.
 */
import path from 'node:path';
import { errorMessage } from './errors.js';
import { losses, measure, requireAdding } from './keep-data.js';
import { requireNoNewRule } from './keep-rules.js';
import { sha256 } from './security.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */
/** @typedef {import('./database.js').Database} Database */

/** Without texts, quoted names and comments. @param {string} sql */
export const bareSql = (sql) => (
  sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?\*\//g, ' '));

/** Tables of the foundation begin with `lib_`, so a project can use every other name. */
export const FOUNDATION = [`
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

/** @param {string} name */
const quoted = (name) => `"${name.replaceAll('"', '""')}"`;

/**
 * Rows that refer to nothing. `value` is what such a row refers to: it stays the same when a migration builds the table
 * anew or gives it another name, so rows that were like this before can be told from those a migration broke.
 * @param {Database} db @returns {{ table: string, parent: string, value: string }[]}
 */
function orphans(db) {
  /** @type {Map<string, string>} the SQL that reads the value, for each reference */
  const reads = new Map();
  return db.all('PRAGMA foreign_key_check').map(({ table, parent, rowid, fkid }) => {
    const key = JSON.stringify([table, fkid]);
    if (!reads.has(key)) {
      const columns = db.all('SELECT "from" FROM pragma_foreign_key_list(?) WHERE id = ? ORDER BY seq', table, fkid)
        .map((row) => `CAST(${quoted(row.from)} AS TEXT)`);
      reads.set(key, `SELECT ${columns.join(" || ',' || ")} AS value FROM ${quoted(table)} WHERE rowid = ?`);
    }
    // A table WITHOUT ROWID has no number to find the row by.
    return { table, parent, value: rowid === null ? '' : String(db.get(String(reads.get(key)), rowid)?.value) };
  });
}

/** Indexes and triggers that somebody wrote.
 * @param {Database} db @returns {{ name: string, tbl_name: string, type: string }[]} */
const attached = (db) => /** @type {any[]} */ (
  db.all("SELECT name, tbl_name, type FROM sqlite_schema WHERE type IN ('index', 'trigger') AND sql IS NOT NULL"));

/**
 * Run one migration of the project inside the transaction that is open.
 * @param {DatabaseSync} raw @param {Database} db @param {string} sql
 * @returns {string[]} what the owner should know although nothing is broken
 * @throws {Error} when it would damage the data
 */
function applyChecked(raw, db, sql) {
  if (TRANSACTION.test(bareSql(sql))) {
    throw new Error('Each migration is a transaction already. Remove BEGIN, COMMIT and ROLLBACK.');
  }
  const [tables, lostBefore, attachedBefore] = [tableNames(db), withLostReference(db), attached(db)];
  /** @type {Map<string, number>} how many rows referred to the same thing in vain */
  const orphansBefore = new Map();
  let mismatch = '';
  try {
    for (const { value } of orphans(db)) orphansBefore.set(value, (orphansBefore.get(value) ?? 0) + 1);
  } catch (err) {
    mismatch = errorMessage(err); // a reference that never worked; it is not the fault of this migration
  }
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
  /** @type {ReturnType<typeof orphans>} */
  let found = [];
  try {
    found = orphans(db);
  } catch (err) {
    if (errorMessage(err) !== mismatch) {
      throw new Error(`${errorMessage(err)}. A table can refer only to a column that is PRIMARY KEY or UNIQUE.`);
    }
  }
  /** @type {Map<string, number>} */
  const old = new Map();
  for (const { table, parent, value } of found) {
    const left = orphansBefore.get(value) ?? 0;
    if (left === 0 && mismatch === '') {
      throw new Error(`Rows of the table "${table}" would refer to rows of "${parent}" that do not exist.`);
    }
    orphansBefore.set(value, left - 1);
    const which = `the table "${table}" refer to rows of "${parent}"`;
    old.set(which, (old.get(which) ?? 0) + 1);
  }
  const notes = [...old].map(([which, count]) => `${count} row(s) of ${which} that do not exist. This was so before `
    + 'the migration; they were left as they are.');
  const lower = (/** @type {string} */ name) => name.toLowerCase();
  const [tablesNow, namesNow] = [tableNames(db).map(lower), attached(db).map((one) => lower(one.name))];
  for (const { name, tbl_name: table, type } of attachedBefore) {
    if (namesNow.includes(lower(name)) || !tablesNow.includes(lower(table))) continue;
    const literal = name.replace(/[^\w\s]/g, '\\$&');
    if (new RegExp(`\\bDROP\\s+${type}\\b[^;]*(?<!\\w)${literal}(?!\\w)`, 'i').test(sql)) continue; // on purpose
    notes.push(`The ${type} "${name}" of the table "${table}" is gone, because the migration dropped the table it `
      + 'belonged to. If it is still needed, create it again in a new migration at the end of the list.');
  }
  return notes;
}

/**
 * One of a feature: as above, and nothing that is stored may go or be under a new rule.
 * @param {DatabaseSync} raw @param {Database} db @param {string} sql
 * @param {ReadonlySet<string>} earlier the tables of the features before it @returns {string[]}
 */
function applyAdding(raw, db, sql, earlier) {
  requireAdding(sql);
  requireNoNewRule(sql, earlier);
  const before = measure(db);
  const notes = applyChecked(raw, db, sql);
  const lost = losses(before, measure(db));
  if (lost.length > 0) throw new Error(`Stored data would be lost: ${lost.join('; ')}. A migration only adds.`);
  return notes;
}

/**
 * A list of migrations. In the database one is known by the list it belongs to and its position in it. Each feature
 * module has a list of its own, named by its number: 02 and 1 is the first migration of src/features/02-…js. So a
 * module that is added later, or gets one more migration, never changes the number of another one.
 * @typedef {{ owner: string, name: string, migrations: readonly string[], earlier?: ReadonlySet<string> }} MigrationList
 *   `name`: for messages; `earlier`: the tables, in lower case, that the lists before it make;
 *   `owner`: `foundation`, `project` for the list given to createService, or the number of a feature, which only adds
 */

/**
 * @param {DatabaseSync} raw @param {Database} db @param {MigrationList} list @param {number} now
 * @param {string} folder named in the advice @param {(message: string) => void} warn
 */
export function migrate(raw, db, { owner, name, migrations, earlier = new Set() }, now, folder, warn) {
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
      throw new Error(`Migration ${number} of ${name} has already run on this database, but its text was changed `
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
    /** @type {string[]} */
    let notes = [];
    try {
      db.tx(() => {
        if (countDone() > i) return; // done just now by another process
        try {
          if (owner === 'foundation') raw.exec(sql);
          else notes = owner === 'project' ? applyChecked(raw, db, sql) : applyAdding(raw, db, sql, earlier);
        } catch (err) {
          throw new Error(`Migration ${i + 1} of ${name} failed, nothing of it was kept: ${errorMessage(err)}`, { cause: err });
        }
        db.run('INSERT INTO lib_migrations VALUES (?, ?, ?, ?)', owner, i + 1, checksum(sql), now);
      });
    } finally {
      raw.exec('PRAGMA foreign_keys = ON');
    }
    for (const note of notes) warn(`Migration ${i + 1} of ${name}: ${note}`);
  }
}
