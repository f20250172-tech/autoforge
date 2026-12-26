// @ts-check
/**
 * What the features do to a site that is in use. All other tests start with an empty database, and so see neither that
 * stored rows go or change nor that something works only while there are none, or while no two of them are alike.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../../lib/database.js';
import { losses, measure } from '../../lib/keep-data.js';
import { tokensOf } from '../../lib/keep-rules.js';
import { startTestService } from '../../lib/testing.js';

/** @typedef {import('../../lib/database.js').Database} Database */
/** @typedef {import('../../lib/database.js').FeatureMigrations} FeatureMigrations */
/** @typedef {{ name: string, type: string, notnull: number, dflt_value: string | null, pk: number, hidden: number }} Column */
/** What a column can hold: `make(0)`, `make(1)` … are different where that is possible. @typedef {(n: number) => unknown} Make */
/** A row by its columns; `null`: empty. A column that is not named has its default. @typedef {Map<string, { make: Make, n: number } | null>} Row */

const quoted = (/** @type {string} */ name) => `"${name.replaceAll('"', '""')}"`;
const messageOf = (/** @type {unknown} */ err) => /** @type {Error} */ (err).message;

/** Values in the usual forms, the simplest first. @param {string} type as it was declared @returns {Make[]} */
function forms(type) {
  if (/INT/i.test(type)) return [(n) => 1 + n, (n) => n, (n) => 10 + n, (n) => 1000 + n, (n) => 2030 + n, (n) => 1.8e12 + n];
  if (/REAL|FLOA|DOUB|NUM|DEC/i.test(type)) return [(n) => 1.5 + n, (n) => n / 10, (n) => 100.5 + n];
  if (/BLOB/i.test(type)) return [(n) => new Uint8Array([1 + n])];
  return [(n) => `stored${n || ''}`, (n) => new Date(Date.UTC(2030, 0, 10 + n)).toISOString().slice(0, 10),
    (n) => `1${n % 10}:${String(Math.floor(n / 10)).padStart(2, '0')}`, (n) => `+4930123456${n}`, (n) => `a${n}@example.com`,
    (n) => `https://example.com/${n}`, (n) => `[${n}]`, (n) => `{"n":${n}}`, (n) => `${n}`, (n) => `A${n}`];
}

/** A text or a number as SQL has it. @param {string} text */
const literal = (text) => (/^'/.test(text) ? text.slice(1, -1).replaceAll("''", "'") : Number(text));

/** The values that `CHECK (kind IN ('a', 'b'))` or `CHECK (id = 1)` names, by column. @param {string} sql of the table */
function listed(sql) {
  const tokens = tokensOf(sql);
  /** @type {Map<string, unknown[]>} */
  const lists = new Map();
  for (const [i, { word, text }] of tokens.entries()) {
    const isList = word === 'IN' && tokens[i + 1]?.text === '(';
    if (!isList && text !== '=') continue;
    const end = isList ? tokens.findIndex((token, at) => at > i && token.text === ')') : i + 2;
    const values = tokens.slice(isList ? i + 2 : i + 1, end).filter((token) => /^(?:'|\d)/.test(token.text));
    const column = tokens[i - 1]?.name;
    if (values.length > 0 && column && !lists.has(column)) lists.set(column, values.map((token) => literal(token.text)));
  }
  return lists;
}

/** @param {Database} db @param {string} table @param {Row} row @returns {string} why it is refused, or '' */
function insert(db, table, row) {
  const names = [...row.keys()];
  const values = [...row.values()].map((one) => (one === null ? null : one.make(one.n)));
  try {
    if (names.length === 0) db.run(`INSERT INTO ${quoted(table)} DEFAULT VALUES`);
    else db.run(`INSERT INTO ${quoted(table)} (${names.map(quoted).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, ...values);
    return '';
  } catch (err) {
    return messageOf(err);
  }
}

/**
 * Store a row that is as much like the others as the UNIQUE rules of the table allow.
 * @param {Database} db @param {string} table @param {Row} row is changed @param {boolean} [first] change the first column
 *   of a rule for several, and not the last @returns {string} why it is refused, or ''
 */
function store(db, table, row, first = false) {
  let why = insert(db, table, row);
  for (let tries = 0; tries < 40 && /^UNIQUE constraint failed: /.test(why); tries++) {
    const named = why.slice('UNIQUE constraint failed: '.length).split(', ').filter((one) => one.startsWith(`${table}.`))
      .map((one) => one.slice(table.length + 1));
    // An index over an expression names no column. The clash can also be in another table, which a trigger fills.
    const columns = (/failed: index /.test(why) ? [...row.keys()] : named).filter((name) => row.get(name));
    if (columns.length === 0) return why;
    const isUsed = (/** @type {string} */ name) => /** @type {any} */ (row.get(name)).n >= 6;
    const open = columns.filter((name) => !isUsed(name));
    const one = row.get((first ? open[0] : open.at(-1)) ?? columns[0]);
    if (one) one.n++;
    why = insert(db, table, row);
  }
  return why;
}

/** @param {Row} row @returns {Row} */
const copyOf = (row) => new Map([...row].map(([name, one]) => [name, one && { ...one }]));

/**
 * Put rows into a table as people leave them there: two that are alike, as far as no UNIQUE rule forbids it, one in
 * which everything is empty that may be (when a rule asks for one of several, each of those is left empty once), and
 * those of `vary`.
 * @param {Database} db @param {string} table @returns {{ why: string, rows: Row[] }} `why`: when there is none
 */
function fill(db, table) {
  const columns = /** @type {Column[]} */ (db.all('SELECT * FROM pragma_table_xinfo(?)', table))
    .filter((column) => column.hidden === 0);
  const numbered = columns.filter((column) => column.pk > 0).length === 1;
  const lists = listed(String(db.get("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?", table)?.sql));
  /** @type {Map<string, Make[]>} the forms to try for each column */
  const makes = new Map(columns.map(({ name, type }) => {
    const list = lists.get(name.toLowerCase());
    return [name, [...(list ? [(/** @type {number} */ n) => list[n % list.length]] : []), ...forms(type)]];
  }));
  for (const { table: parent, from, to } of db.all('SELECT "table", "from", "to" FROM pragma_foreign_key_list(?)', table)) {
    /** @type {unknown[]} */
    let keys = [];
    try {
      const key = to ?? db.get('SELECT name FROM pragma_table_info(?) WHERE pk = 1', parent)?.name;
      keys = db.all(`SELECT ${quoted(key)} AS value FROM ${quoted(parent)}`).map((row) => row.value);
    } catch {
      // there is no such table yet
    }
    makes.set(from, keys.length > 0 ? [(n) => keys[n % keys.length]] : []);
  }
  const isGiven = (/** @type {Column} */ column) => numbered && column.pk > 0 && /^INTEGER$/i.test(column.type) // by SQLite
    && !lists.has(column.name.toLowerCase());
  const mayBeEmpty = columns.filter((column) => column.notnull === 0 && column.pk === 0).map((column) => column.name);

  /** @type {Row} */
  const full = new Map(columns.filter((column) => column.dflt_value === null && !isGiven(column)).map(({ name }) => {
    const make = makes.get(name)?.at(0);
    return [name, make ? { make, n: 0 } : null];
  }));
  let why = store(db, table, full);
  // A rule refuses it: other forms, one column after the other, as long as that changes what is refused.
  for (let helps = true; helps && /^CHECK constraint failed/.test(why);) {
    helps = false;
    for (const [name, one] of full) {
      for (const make of one ? makes.get(name) ?? [] : []) {
        const [before, last] = [why, full.get(name) ?? null];
        full.set(name, { make, n: 0 });
        why = store(db, table, full);
        if (why !== before) { helps = true; break; }
        full.set(name, last);
      }
      if (why === '') break;
    }
  }
  if (why !== '') {
    // Perhaps a rule says that something must be empty.
    for (const name of mayBeEmpty) if (full.has(name)) full.set(name, null);
    why = store(db, table, full);
    if (why !== '') return { why, rows: [] };
  }
  const rows = [full];
  /** @param {Row} row @param {boolean} [first] @returns {boolean} whether the table took it */
  const add = (row, first) => {
    const isStored = store(db, table, row, first) === '';
    if (isStored) rows.push(row);
    return isStored;
  };
  const without = (/** @type {string[]} */ empty) => {
    const row = copyOf(full);
    for (const name of empty) row.set(name, null);
    return row;
  };
  add(copyOf(full));
  if (!add(without(mayBeEmpty), true)) for (const name of mayBeEmpty) add(without([name]), true);
  vary({ full, columns: columns.filter((column) => !isGiven(column)), makes, lists, add });
  return { why: '', rows };
}

/**
 * More rows, so that for every column there are two rows with only this value in common, as of one customer with two
 * orders, and two that differ in nothing else. What is unique in its table differs always. Then a row whose texts are
 * those of the first one in capital letters, and one for each value that a rule lists.
 * @param {{ full: Row, columns: Column[], makes: Map<string, Make[]>, lists: Map<string, unknown[]>,
 *   add: (row: Row) => boolean }} table `full`: the first row, which all others are made from
 */
function vary({ full, columns, makes, lists, add }) {
  /** Another value than in the first row. @param {Column} column @returns {Array<[string, { make: Make, n: number } | null]>} */
  const another = ({ name, type, dflt_value: standard }) => {
    const first = full.get(name);
    if (first !== undefined) return [[name, first && { make: first.make, n: 1 }]];
    const forms = makes.get(name) ?? [];
    // What is 0 or 1 is often a yes or no.
    const make = lists.has(name.toLowerCase()) || !/INT/i.test(type) ? forms[0] : forms[1] ?? forms[0];
    return make ? [[name, { make: (n) => (make(n) === literal(String(standard)) ? make(n - 1) : make(n)), n: 1 }]] : [];
  };
  const other = new Map(columns.flatMap(another));
  for (const shared of [null, ...other.keys()]) {
    const row = copyOf(other);
    const first = shared === null ? null : full.get(shared);
    if (first) row.set(String(shared), { ...first });
    else if (shared !== null) row.delete(shared); // the default
    // A rule may be against another value than the default.
    if (!add(row)) add(new Map([...row].filter(([name]) => full.has(name))));
  }

  /** @param {string} name @returns {{ make: Make, n: number } | null} `null`: capital letters change nothing */
  const inCapitals = (name) => {
    const one = full.get(name);
    const text = one?.make(one.n);
    if (!one || typeof text !== 'string' || lists.has(name.toLowerCase()) || /^[[{]/.test(text)) return null;
    return text.toUpperCase() === text ? null : { make: (n) => String(one.make(n)).toUpperCase(), n: one.n };
  };
  const capitals = [...full.keys()].flatMap((name) => { const one = inCapitals(name); return one ? [/** @type {const} */ ([name, one])] : []; });
  if (capitals.length > 0 && !add(new Map([...copyOf(full), ...capitals]))) {
    for (const [name, one] of capitals) add(new Map([...copyOf(full), [name, one]]));
  }

  for (const { name } of columns) {
    const list = lists.get(name.toLowerCase()) ?? [];
    for (const value of list) add(new Map([...copyOf(full), [name, { make: () => value, n: 0 }]]));
  }
}

/** @param {Database} db @returns {{ rows: Map<string, Row[]>, empty: Map<string, string> }} `empty`: tables without a row, and why */
function fillAll(db) {
  const tables = [...measure(db).keys()].filter((name) => !/^lib_/i.test(name));
  /** @type {{ rows: Map<string, Row[]>, empty: Map<string, string> }} */
  const done = { rows: new Map(), empty: new Map() };
  // Again as long as it helps: a table can refer to one that comes after it.
  for (let left = tables, before = -1; left.length !== before;) {
    before = left.length;
    left = left.filter((name) => {
      const { why, rows } = fill(db, name);
      done.rows.set(name, rows);
      if (why === '') done.empty.delete(name);
      else done.empty.set(name, why);
      return why !== '';
    });
  }
  for (const [name, { rows }] of measure(db)) if (rows > 0) done.empty.delete(name);
  return done;
}

const USED = 'Each table had rows, as on a site that people use: some alike, some that have one value in common and differ in '
  + 'the others, some texts that differ only in capital letters, some with nothing in what may be empty.';

/** What to write when a copy or an update breaks a UNIQUE rule. @param {string} message @returns {string} */
function wayOut(message) {
  const column = /UNIQUE constraint failed: (\w+\.\w+(?:, \w+\.\w+)*)/.exec(message)?.[1];
  return column === undefined ? '' : ` More than one row would have the same ${column}; SELECT DISTINCT over more columns than `
    + 'this does not prevent it. End an INSERT with ON CONFLICT DO NOTHING, or take one row for each value with GROUP BY this '
    + 'column alone. An UPDATE can be written as UPDATE OR IGNORE.';
}

/** @template T @param {(dir: string) => T} fn @returns {T} */
function inFolder(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stored-data-'));
  const remove = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  let result;
  try {
    result = fn(dir);
  } catch (err) {
    remove();
    throw err;
  }
  if (result instanceof Promise) return /** @type {T} */ (result.finally(remove));
  remove();
  return result;
}

/**
 * For each feature: a database with everything before it and rows in every table, then its own migrations.
 * @param {readonly FeatureMigrations[]} modules in order
 * @returns {{ problems: string[], notes: string[] }} `notes`: tables that a migration uses and that were left empty
 */
export function tryOnStoredData(modules) {
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const notes = [];
  for (const [i, module] of modules.entries()) {
    if (i === 0 || module.migrations.length === 0) continue;
    inFolder((dir) => {
      const db = openDatabase(dir, [], 0, () => {}, modules.slice(0, i));
      const { rows, empty } = fillAll(db);
      const stored = measure(db);
      db.close();
      const used = new Set(module.migrations.flatMap(tokensOf).map((token) => token.name));
      for (const [name, why] of empty) {
        if (!used.has(name.toLowerCase())) continue;
        notes.push(`${module.file}: the table "${name}" was tried only without a row, so it is not known what its migrations do to `
          + `stored ones: ${why}`);
      }
      try {
        const after = openDatabase(dir, [], 0, () => {}, modules.slice(0, i + 1));
        try {
          const lost = losses(stored, measure(after));
          if (lost.length > 0) problems.push(`${module.file}: its migrations take away what is stored: ${lost.join('; ')}.`);
          for (const [name, own] of rows) {
            const why = own.map((row) => store(after, name, copyOf(row))).find((one) => one !== '');
            // No further row fits its own UNIQUE rule; a new one for this table cannot be made.
            if (why === undefined || why.startsWith(`UNIQUE constraint failed: ${name}.`)) continue;
            problems.push(`${module.file}: after its migrations the table "${name}" of an earlier feature refuses rows that it took `
              + `before: ${why}. A trigger that copies them needs ON CONFLICT DO NOTHING, and WHEN new.… IS NOT NULL for what may be empty.`);
          }
        } finally {
          after.close();
        }
      } catch (err) {
        problems.push(`${module.file}: the site in use would not start any more. ${messageOf(err)}.${wayOut(messageOf(err))} ${USED}`);
      }
    });
  }
  return { problems, notes };
}

/** Every stored row of the project by its number or, in a table WITHOUT ROWID, by its key.
 * @param {Database} db @returns {Map<string, Map<string, Record<string, unknown>>>} */
const contents = (db) => new Map([...measure(db).keys()].filter((name) => !/^lib_/i.test(name)).map((name) => {
  const isNumbered = db.get("SELECT wr FROM pragma_table_list WHERE schema = 'main' AND name = ?", name)?.wr === 0;
  const keys = isNumbered ? ['lib_number']
    : db.all('SELECT name FROM pragma_table_info(?) WHERE pk > 0', name).map((column) => column.name);
  const rows = db.all(`SELECT ${isNumbered ? '_rowid_ AS lib_number, ' : ''}* FROM ${quoted(name)}`);
  return [name, new Map(rows.map((row) => [JSON.stringify(keys.map((key) => row[key])), row]))];
}));

/**
 * What has another value than before, or is gone although as many rows are there. New rows are fine.
 * @param {ReturnType<typeof contents>} before @param {ReturnType<typeof contents>} after
 * @returns {string[]} for each table the first such row
 */
const overwritten = (before, after) => [...before].flatMap(([name, rows]) => {
  const short = (/** @type {unknown} */ value) => String(JSON.stringify(value)).slice(0, 80);
  for (const [key, row] of rows) {
    const now = after.get(name)?.get(key);
    if (now === undefined) return [`a stored row of the table "${name}" is gone`];
    const changed = Object.keys(row).filter((column) => JSON.stringify(row[column]) !== JSON.stringify(now[column]));
    if (changed.length === 0) continue;
    return [`in the table "${name}" ${changed.map((column) => (
      `the column "${column}" of a stored row had ${short(row[column])} and has ${short(now[column])}`)).join(', ')}`];
  }
  return [];
});

/** The line of a feature that an error came from. @param {unknown} err @returns {string} '' when there is none */
const lineOf = (err) => (err instanceof Error
  ? lineOf(err.cause) || (/src[/\\]features[/\\][^\s:()]+:\d+/.exec(String(err.stack))?.[0].replaceAll('\\', '/') ?? '') : '');

/** Whether the database said no, and not code that could not use the values invented here. @param {unknown} err @returns {boolean} */
const isOfDatabase = (err) => err instanceof Error
  && ('errcode' in err || err.message.includes('while the service starts') || isOfDatabase(err.cause));

/**
 * All features on a database with rows in every table: the service is started once, as after an update of the site.
 * @param {readonly FeatureMigrations[]} modules
 * @param {(options: { dataDir: string, env: any }) => import('node:http').Server | Promise<import('node:http').Server>} createApp
 * @returns {Promise<{ problems: string[], notes: string[] }>}
 */
export const startOnStoredData = (modules, createApp) => inFolder(async (dataDir) => {
  const open = () => openDatabase(dataDir, [], 0, () => {}, modules);
  const look = (/** @type {Database} */ db) => ({
    size: new Map([...measure(db)].filter(([name]) => !/^lib_/i.test(name))), rows: contents(db) });
  const db = open();
  fillAll(db);
  const before = look(db);
  db.close();
  try {
    const site = await startTestService(createApp, { dataDir, quiet: true });
    try {
      await site.request('GET', '/healthz'); // what was put off until after the start has run as well
    } finally {
      await site.close();
    }
  } catch (err) {
    const line = lineOf(err);
    const what = `The service did not start on a database with rows in it: ${messageOf(err)}${line && ` (${line})`}.`;
    return isOfDatabase(err) ? { problems: [`${what} ${USED}`], notes: [] }
      : { problems: [], notes: [`${what} The rows were invented for this, so perhaps only they are the cause.`] };
  }
  const again = open();
  const after = look(again);
  again.close();
  const lost = losses(before.size, after.size);
  if (lost.length > 0) {
    return { notes: [], problems: [`Starting the service takes away what is stored: ${lost.join('; ')}. `
      + 'routes() runs at every start: delete only inside a request, and leave out what has expired when it is read.'] };
  }
  const changed = overwritten(before.rows, after.rows);
  return { notes: [], problems: changed.length === 0 ? [] : [`Starting the service changes what is stored: ${changed.join('; ')}. `
    + 'routes() runs at every start, and what the owner has entered since would be lost each time. Store a first value with '
    + 'INSERT … ON CONFLICT DO NOTHING, and write an UPDATE that is needed once into "migrations".'] };
});
