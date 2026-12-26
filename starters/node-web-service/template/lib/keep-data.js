// @ts-check
/**
 * A feature can add to the database and takes nothing away: neither in a migration nor while the service starts. The
 * checks of a project start with an empty database, where dropping a table and making it anew looks fine; on the site in
 * use everything stored would be gone. What a migration says is checked before it runs, what it did is measured
 * afterwards. Rules for what the tables of earlier features may hold are in lib/keep-rules.js.
 */

/** @typedef {import('./database.js').Database} Database */

const INSTEAD = "To change a table, add a column: ALTER TABLE orders ADD COLUMN note TEXT. The stored data stays.";
const MAY = 'A migration may CREATE tables, indexes, views and triggers, add a column, INSERT and UPDATE.';

/** Texts and quoted names become one word each, comments a space. @param {string} sql */
const plain = (sql) => (
  sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
    (found) => (/^(?:--|\/\*)/.test(found) ? ' ' : ' quoted ')));

/** The statements of a text; those in the body of a trigger belong to it. @param {string} sql @returns {string[]} */
function statementsOf(sql) {
  /** @type {string[]} */
  const statements = [];
  let trigger = '';
  for (const piece of plain(sql).split(';').map((one) => one.replace(/\s+/g, ' ').trim())) {
    if (trigger !== '') {
      trigger += `; ${piece}`;
      if (!/^END$/i.test(piece)) continue;
      statements.push(trigger);
      trigger = '';
    } else if (/^CREATE (?:TEMP |TEMPORARY )?TRIGGER\b/i.test(piece)) trigger = piece;
    else if (piece !== '') statements.push(piece);
  }
  return trigger === '' ? statements : [...statements, trigger];
}

/** Without what stands in brackets. @param {string} text @returns {string} */
const outside = (text) => {
  const less = text.replace(/\([^()]*\)/g, ' ');
  return less === text ? text : outside(less);
};

/** @param {string} statement @returns {string} why a feature may not do this, or '' */
function refusal(statement) {
  if (/^(?:BEGIN|COMMIT|ROLLBACK)\b/i.test(statement)) return ''; // refused by lib/migrations.js, with its own advice
  const start = statement.split(' ').slice(0, 6).join(' ');
  if (/^(?:CREATE|INSERT|UPDATE|WITH)\b/i.test(statement)) {
    // REPLACE as a function is something else.
    if (/^CREATE\b/i.test(statement) || !/\bDELETE FROM\b|\bOR REPLACE\b/i.test(statement)) return '';
    return `"${start} …" deletes stored rows. Use INSERT … ON CONFLICT DO NOTHING or DO UPDATE, or UPDATE. ${MAY}`;
  }
  const column = /^ALTER TABLE [^ ]+(?: ?\. ?[^ ]+)? ADD (.*)/i.exec(statement)?.[1];
  if (column === undefined) return `"${start} …" is not possible in a feature. ${MAY} ${INSTEAD}`;
  const rule = outside(column);
  const needsValue = /\bNOT NULL\b/i.test(rule) && !/\bAS\b/i.test(rule);
  if (!needsValue || (/\bDEFAULT\b/i.test(rule) && !/\bDEFAULT NULL\b/i.test(rule))) return '';
  return `"${start} …" adds a column that is NOT NULL and has no DEFAULT. The rows that are stored already would have no `
    + "value for it. Leave NOT NULL out, or add a value for them: status TEXT NOT NULL DEFAULT 'new'";
}

/** @param {string} sql a migration of a feature @throws {Error} when it is not one that only adds */
export function requireAdding(sql) {
  for (const statement of statementsOf(sql)) {
    const why = refusal(statement);
    if (why !== '') throw new Error(why);
  }
}

/** What would delete or rebuild, also behind a WITH. */
const DESTROYS = /^(?:DROP|ALTER|DELETE|REPLACE)\b|\bDELETE FROM\b|\bOR REPLACE\b|\bREPLACE INTO\b/i;
/** The row that is there already gets other values. DO and UPDATE stand together nowhere else. */
const PUTS_BACK = /\bDO UPDATE\b/i;
/** A condition that is always true is none. */
const FOR_SOME_ROWS = /\bWHERE\b(?! (?:TRUE|[\d.]+(?: ?=+ ?[\d.]+)?) ?(?:$|RETURNING\b))/i;

/**
 * While the service starts: `routes()` of a feature runs at every start, also on the site in use.
 * @param {string} sql one statement @throws {Error} when it could take stored data away or put other values in its place
 */
export function requireKeepingAtStart(sql) {
  for (const statement of statementsOf(sql)) {
    const start = `"${statement.split(' ').slice(0, 6).join(' ')} …"`;
    if (/^CREATE (?:(?:TEMP|TEMPORARY) )?(?:TRIGGER|UNIQUE INDEX)\b/i.test(statement)) {
      throw new Error(`${start} is not possible while the service starts. Write it into the migrations of the feature.`);
    }
    if (!/^CREATE\b/i.test(statement) && PUTS_BACK.test(statement)) {
      throw new Error(`${start} with DO UPDATE is not possible while the service starts: routes() runs at every start, and it `
        + 'would put the value from the code in place of what the owner has entered since. Write ON CONFLICT DO NOTHING '
        + 'instead of ON CONFLICT … DO UPDATE SET …, so that what the owner has entered stays');
    }
    const changed = /^(?:UPDATE|WITH\b.*? UPDATE) (?!SET\b)(.*)/i.exec(outside(statement).replace(/\s+/g, ' ').trim())?.[1];
    if (/^CREATE\b/i.test(statement) || (!DESTROYS.test(statement) && (changed === undefined || FOR_SOME_ROWS.test(changed)))) {
      continue;
    }
    throw new Error(`${start} is not possible while the service starts: routes() runs at every start, and on the site in `
      + 'use it would take away what is stored. Do it inside a request, for example when the owner asks for it. Rows that '
      + 'have expired are left out when they are read: … WHERE expires_at > ?');
  }
}

/** @param {string} name */
const quoted = (name) => `"${name.replaceAll('"', '""')}"`;

/**
 * What is stored: how many rows and which columns each table has. The tables behind a full-text index are left out;
 * SQLite moves rows between them as it likes.
 * @param {Database} db @returns {Map<string, { rows: number, columns: string[] }>}
 */
export const measure = (db) => new Map(
  db.all("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT GLOB 'sqlite_*'")
    .map(({ name }) => [name, {
      rows: Number(db.get(`SELECT COUNT(*) AS n FROM ${quoted(name)}`)?.n),
      columns: db.all('SELECT name FROM pragma_table_xinfo(?)', name).map((column) => column.name),
    }]));

/**
 * @param {ReturnType<typeof measure>} before @param {ReturnType<typeof measure>} after
 * @returns {string[]} what is gone
 */
export const losses = (before, after) => [...before].flatMap(([name, { rows, columns }]) => {
  const now = after.get(name);
  if (!now) return [`the table "${name}" is gone`];
  const gone = columns.filter((column) => !now.columns.includes(column));
  return [
    ...(now.rows < rows ? [`the table "${name}" had ${rows} row(s) and has ${now.rows}`] : []),
    ...(gone.length > 0 ? [`the table "${name}" has lost the column(s) ${gone.join(', ')}`] : []),
  ];
});
