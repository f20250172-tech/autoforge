// @ts-check
/**
 * What the migrations of the features do to a site that is in use. All other tests start with an empty database, and so
 * see neither that stored rows go nor that a migration works only while there are none.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../lib/database.js';
import { losses, measure } from '../../lib/keep-data.js';

/** @typedef {import('../../lib/database.js').Database} Database */
/** @typedef {import('../../lib/database.js').FeatureMigrations} FeatureMigrations */
/** @typedef {{ name: string, type: string, notnull: number, dflt_value: string | null, pk: number, hidden: number }} Column */

const quoted = (/** @type {string} */ name) => `"${name.replaceAll('"', '""')}"`;

/** @param {string} type as it was declared */
const valueOf = (type) => {
  if (/INT/i.test(type)) return 1;
  if (/REAL|FLOA|DOUB|NUM|DEC/i.test(type)) return 1.5;
  return /BLOB/i.test(type) ? new Uint8Array([1]) : 'stored';
};

/**
 * Put one row into a table: with a value in every column, or, when its rules refuse that, only in those that need one.
 * @param {Database} db @param {string} table @returns {string} why there is none, or ''
 */
function fill(db, table) {
  const columns = /** @type {Column[]} */ (db.all('SELECT * FROM pragma_table_xinfo(?)', table))
    .filter((column) => column.hidden === 0);
  const numbered = columns.filter((column) => column.pk > 0).length === 1;
  /** @type {Map<string, unknown>} what a reference has to be */
  const parents = new Map();
  for (const { table: parent, from, to } of db.all('SELECT "table", "from", "to" FROM pragma_foreign_key_list(?)', table)) {
    try {
      const key = to ?? db.get('SELECT name FROM pragma_table_info(?) WHERE pk = 1', parent)?.name;
      parents.set(from, db.get(`SELECT ${quoted(key)} AS value FROM ${quoted(parent)} LIMIT 1`)?.value ?? null);
    } catch {
      parents.set(from, null); // there is no such table yet
    }
  }
  let why = '';
  for (const all of [true, false]) {
    const used = columns.filter((column) => {
      if (column.dflt_value !== null) return false;
      if (numbered && column.pk > 0 && /^INTEGER$/i.test(column.type)) return false; // SQLite gives the number
      return column.notnull > 0 || column.pk > 0 || (all && parents.get(column.name) !== null);
    });
    const values = used.map((column) => (parents.has(column.name) ? parents.get(column.name) : valueOf(column.type)));
    try {
      const [names, marks] = [used.map((column) => quoted(column.name)).join(', '), used.map(() => '?').join(', ')];
      if (used.length === 0) db.run(`INSERT INTO ${quoted(table)} DEFAULT VALUES`);
      else db.run(`INSERT INTO ${quoted(table)} (${names}) VALUES (${marks})`, ...values);
      return '';
    } catch (err) {
      why = /** @type {Error} */ (err).message;
    }
  }
  return why;
}

/**
 * For each feature: a database with everything before it and one row in every table, then its own migrations.
 * @param {readonly FeatureMigrations[]} modules in order
 * @returns {{ problems: string[], notes: string[] }} `notes`: tables that were left empty
 */
export function tryOnStoredData(modules) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, string>} */
  const empty = new Map();
  for (const [i, module] of modules.entries()) {
    if (i === 0 || module.migrations.length === 0) continue;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stored-data-'));
    try {
      const db = openDatabase(dir, [], 0, () => {}, modules.slice(0, i));
      const tables = [...measure(db)].filter(([name, { rows }]) => !/^lib_/i.test(name) && rows === 0).map(([name]) => name);
      // Again as long as it helps: a table can refer to one that comes after it.
      for (let left = tables, before = -1; left.length !== before;) {
        before = left.length;
        left = left.filter((name) => {
          const why = fill(db, name);
          if (why === '') empty.delete(name);
          else empty.set(name, why);
          return why !== '';
        });
      }
      const stored = measure(db);
      db.close();
      try {
        const after = openDatabase(dir, [], 0, () => {}, modules.slice(0, i + 1));
        const lost = losses(stored, measure(after));
        after.close();
        if (lost.length > 0) problems.push(`${module.file}: its migrations take away what is stored: ${lost.join('; ')}.`);
      } catch (err) {
        problems.push(`${module.file}: the site in use would not start any more. ${/** @type {Error} */ (err).message}. `
          + 'Each table had one row, as on a site that people use.');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  }
  return { problems, notes: [...empty].map(([name, why]) => `The table "${name}" was tried only without a row: ${why}`) };
}
