// @ts-check
/** What a migration of a feature may do, and the measurement that every project is tried with. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../../lib/database.js';
import { requireAdding, requireKeepingAtStart } from '../../lib/keep-data.js';
import { createService } from '../../lib/service.js';
import { start, tempDir } from './helper.js';
import { startOnStoredData, tryOnStoredData } from './stored-data.js';

const ENTRIES = `CREATE TABLE entries (id INTEGER PRIMARY KEY, text TEXT NOT NULL, kind TEXT, created_at INTEGER NOT NULL)
  STRICT; CREATE INDEX by_time ON entries (created_at);`;
/** @param {...string} lists the migration of each feature */
const features = (...lists) => lists.map((sql, i) => (
  { number: `0${i + 1}`, file: `src/features/0${i + 1}-x.js`, migrations: [sql] }));

/** Migrations of a second feature that are right. @type {Record<string, string>} */
const HONEST = {
  'an optional column': 'ALTER TABLE entries ADD COLUMN mood TEXT;',
  'a column with a default': "ALTER TABLE entries ADD COLUMN status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'done'));",
  'an optional column with a rule': 'alter table "entries" add stars INTEGER CHECK (stars IS NULL OR stars NOT NULL);',
  'a table that refers to the old one': `CREATE TABLE likes (entry_id INTEGER NOT NULL REFERENCES entries (id)
    ON DELETE CASCADE, visitor TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;`,
  'an update that fills a new column': `ALTER TABLE entries ADD COLUMN place INTEGER; -- DROP TABLE is only a word here
    UPDATE entries SET place = id, text = replace(text, 'DROP TABLE entries;', '');`,
  'a trigger that deletes later, a view and a copy': `CREATE TABLE archive (text TEXT NOT NULL) STRICT;
    CREATE TRIGGER tidy AFTER INSERT ON archive BEGIN DELETE FROM archive WHERE text = ''; UPDATE archive SET text = trim(text); END;
    CREATE VIEW newest AS SELECT * FROM entries; INSERT INTO archive SELECT text FROM entries;
    WITH one AS (SELECT 'a' AS text) INSERT INTO archive SELECT text FROM one;
    CREATE INDEX by_text ON archive (text);`,
  'a full-text index': "CREATE VIRTUAL TABLE search USING fts5(text); INSERT INTO search (rowid, text) SELECT id, text FROM entries;",
  'a copy into a table with rules': `CREATE TABLE kinds (kind TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL) STRICT;
    INSERT INTO kinds SELECT kind, created_at FROM entries WHERE kind IS NOT NULL ON CONFLICT DO NOTHING;`,
  'a distinct copy': 'CREATE TABLE kinds (kind TEXT PRIMARY KEY) STRICT; INSERT INTO kinds SELECT DISTINCT kind FROM entries WHERE kind IS NOT NULL;',
  'rules for a table of its own': `CREATE TABLE IF NOT EXISTS codes (code TEXT NOT NULL, entry_id INTEGER REFERENCES entries) STRICT;
    CREATE UNIQUE INDEX one_code ON codes (code); CREATE INDEX by_kind ON entries (kind);
    CREATE TRIGGER full BEFORE INSERT ON codes WHEN (SELECT COUNT(*) FROM codes) > 99 BEGIN SELECT RAISE(ABORT, 'full'); END;`,
  'a trigger that writes into its own tables': `CREATE TABLE counts (kind TEXT PRIMARY KEY, n INTEGER NOT NULL) STRICT;
    CREATE TABLE log (what TEXT NOT NULL) STRICT; -- a unique index on entries is only a word here
    CREATE TRIGGER counted AFTER INSERT ON entries WHEN new.kind IS NOT NULL BEGIN
      INSERT INTO counts VALUES (new.kind, 1) ON CONFLICT DO UPDATE SET n = n + 1; UPDATE counts SET n = n WHERE kind = 'entries';
      DELETE FROM log WHERE what = 'UPDATE entries'; END;`,
  'one row for each customer, with ON CONFLICT': `CREATE TABLE people (text TEXT NOT NULL UNIQUE, kind TEXT, created_at INTEGER NOT NULL) STRICT;
    INSERT INTO people SELECT DISTINCT text, kind, created_at FROM entries WHERE true ON CONFLICT DO NOTHING;`,
  'one row for each customer, with GROUP BY': `CREATE TABLE people (text TEXT NOT NULL UNIQUE, kind TEXT, created_at INTEGER NOT NULL) STRICT;
    INSERT INTO people SELECT text, MIN(kind), MIN(created_at) FROM entries GROUP BY text;`,
  'one row for each customer, whatever the capital letters': `CREATE TABLE people (text TEXT NOT NULL UNIQUE COLLATE NOCASE) STRICT;
    INSERT INTO people SELECT text FROM entries GROUP BY lower(text);`,
  'a row for each entry': 'CREATE TABLE extras (entry_id INTEGER PRIMARY KEY REFERENCES entries, text TEXT NOT NULL) STRICT; INSERT INTO extras SELECT id, text FROM entries;',
  'a row that may be there': "INSERT OR IGNORE INTO entries (id, text, created_at) VALUES (1, 'x', 0);",
};

/** Those that destroy, each with a part of what is said. @type {[string, RegExp][]} */
const DESTROYING = [
  ['DROP TABLE entries; CREATE TABLE entries (id INTEGER PRIMARY KEY, urgent INTEGER) STRICT;',
    /"DROP TABLE entries …" is not possible.*add a column: ALTER TABLE \w+ ADD COLUMN .*The stored data stays/],
  ['ALTER TABLE entries ADD COLUMN status TEXT NOT NULL;', /NOT NULL and has no DEFAULT.*DEFAULT 'new'/],
  ["ALTER TABLE entries ADD status TEXT NOT NULL CHECK (status <> 'DEFAULT');", /has no DEFAULT/],
  ['ALTER TABLE entries ADD COLUMN status TEXT DEFAULT NULL NOT NULL;', /has no DEFAULT/],
  ['ALTER TABLE entries RENAME TO old;', /"ALTER TABLE entries RENAME TO old …" is not possible/],
  ['ALTER TABLE entries RENAME COLUMN text TO words;', /is not possible/],
  ['ALTER TABLE entries DROP COLUMN kind;', /is not possible/],
  ['/* tidy */ DELETE FROM entries;', /"DELETE FROM entries …" is not possible/],
  ['WITH old AS (SELECT 1) DELETE FROM entries;', /deletes stored rows/],
  ["INSERT OR REPLACE INTO entries VALUES (1, 'x', NULL, 0);", /deletes stored rows.*ON CONFLICT DO NOTHING/],
  ["REPLACE INTO entries VALUES (1, 'x', NULL, 0);", /is not possible/],
  ['PRAGMA writable_schema = ON;', /"PRAGMA writable_schema = ON …" is not possible/],
  ["ATTACH 'other.db' AS other;", /is not possible/], ["VACUUM INTO 'copy.db';", /is not possible/],
  ['CREATE TRIGGER t AFTER INSERT ON entries BEGIN SELECT 1; END; DROP TABLE entries;', /"DROP TABLE entries/],
  ['END; DROP TABLE entries;', /"END …" is not possible/],
  [`CREATE TRIGGER t AFTER UPDATE ON entries BEGIN DELETE FROM entries; END; UPDATE entries SET text = 'x';`,
    /trigger "t" would change or delete rows of the table "entries", which belongs to an earlier feature\. Count/],
  // Rules for a table that is there already.
  ['CREATE UNIQUE INDEX one ON entries (text);', /index "one" would allow a value only once in the table "entries".*ON CONFLICT DO NOTHING/],
  ['create /* a */ unique index if not exists main."one kind" on "Entries" (kind) WHERE kind IS NOT NULL;', /index "one kind" would/],
  ["CREATE TRIGGER t BEFORE INSERT ON entries BEGIN SELECT RAISE(ABORT, 'no') WHERE new.text = 'x'; END;",
    /trigger "t" would refuse rows of the table "entries".*HttpError/],
  ['CREATE TEMP TRIGGER t AFTER INSERT ON main.[entries] BEGIN UPDATE OR IGNORE entries SET text = upper(text); END;', /would change or delete/],
  [`CREATE TABLE x (a TEXT) STRICT; CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1; REPLACE INTO entries VALUES (1, 'x', NULL, 0); END;`,
    /trigger "t" would change or delete/],
  [`CREATE TABLE x (a TEXT) STRICT; CREATE TRIGGER t AFTER INSERT ON x BEGIN
    INSERT INTO entries VALUES (1, 'x', NULL, 0) ON CONFLICT DO UPDATE SET text = 'x'; END;`, /trigger "t" would change or delete/],
];

test('a migration of a feature that would destroy something is refused, and everything is still there', (t) => {
  const dir = tempDir(t);
  const db = openDatabase(dir, [], 0, undefined, features(ENTRIES));
  db.run("INSERT INTO entries (text, created_at) VALUES ('kept', 0)");
  db.close();
  for (const [sql, message] of DESTROYING) {
    assert.throws(() => openDatabase(dir, [], 0, undefined, features(ENTRIES, sql)), message, sql);
  }
  const after = openDatabase(dir, [], 0, undefined, features(ENTRIES));
  t.after(() => after.close());
  assert.equal(after.get('SELECT text FROM entries')?.text, 'kept');
});

test('a migration that only adds runs on a site in use', () => {
  for (const [what, sql] of Object.entries(HONEST)) {
    assert.deepEqual(tryOnStoredData(features(ENTRIES, sql)), { problems: [], notes: [] }, what);
  }
});

test('the measurement finds what works only with an empty database', () => {
  /** @type {[string, RegExp][]} */
  const wrong = [
    [DESTROYING[0][0], /^src\/features\/02-x\.js: the site in use would not start any more\. Migration 1 of .*DROP TABLE/],
    [DESTROYING[1][0], /^src\/features\/02-x\.js: the site in use .*NOT NULL and has no DEFAULT/],
    ['ALTER TABLE entries ADD COLUMN at TEXT DEFAULT CURRENT_TIMESTAMP;', /non-constant default.*Each table had rows/],
    // Two rows that are alike, and one with nothing in what may be empty.
    ['CREATE TABLE texts (text TEXT NOT NULL UNIQUE) STRICT; INSERT INTO texts SELECT text FROM entries;', /UNIQUE constraint failed: texts\.text/],
    ['CREATE TABLE kinds (kind TEXT NOT NULL) STRICT; INSERT INTO kinds SELECT kind FROM entries;', /NOT NULL constraint failed: kinds\.kind/],
    [`CREATE TABLE texts (text TEXT NOT NULL UNIQUE) STRICT;
      CREATE TRIGGER t AFTER INSERT ON entries BEGIN INSERT INTO texts VALUES (new.text); END;`,
    /after its migrations the table "entries" of an earlier feature refuses rows that it took before: UNIQUE constraint failed: texts/],
    ["ALTER TABLE entries ADD COLUMN size INTEGER CHECK (length(text) < 3);", /CHECK constraint failed/],
    ['ALTER TABLE entries ADD COLUMN stars INTEGER CHECK (stars IS NOT NULL);', /CHECK constraint failed/],
    ["INSERT INTO entries (id, text, created_at) VALUES (1, 'first', 0);", /UNIQUE constraint failed/],
  ];
  for (const [sql, message] of wrong) {
    const { problems } = tryOnStoredData(features(ENTRIES, sql));
    assert.equal(problems.length, 1, sql);
    assert.match(problems[0], message);
  }
});

test('two rows can have one value in common and differ in the others, as of one customer with two orders', () => {
  const orders = (more = '') => `CREATE TABLE orders (id INTEGER PRIMARY KEY, email TEXT, name TEXT NOT NULL, day TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'done', 'gone')), paid INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL${more}) STRICT;`;
  const copy = (/** @type {string} */ table, /** @type {string} */ select) => `CREATE TABLE copy (${table}) STRICT; INSERT INTO copy ${select};`;
  /** From a review: each of these was kept, and then the site in use did not start. @type {[string, RegExp][]} */
  const wrong = [
    [copy('email TEXT NOT NULL UNIQUE, name TEXT, created_at INTEGER', 'SELECT DISTINCT email, name, created_at FROM orders WHERE email IS NOT NULL'),
      /UNIQUE constraint failed: copy\.email\. More than one row would have the same copy\.email; SELECT DISTINCT .*ON CONFLICT DO NOTHING.*GROUP BY/],
    [copy('email TEXT UNIQUE, name TEXT', 'SELECT email, name FROM orders GROUP BY email, name'), /failed: copy\.email\./],
    [copy('email TEXT, day TEXT, name TEXT, UNIQUE (email, day)', 'SELECT DISTINCT email, day, name FROM orders'), /failed: copy\.email, copy\.day\. More than one row would have the same copy\.email, copy\.day;/],
    [copy('day TEXT UNIQUE, status TEXT', 'SELECT DISTINCT day, status FROM orders'), /failed: copy\.day/],
    [copy('day TEXT UNIQUE, paid INTEGER', 'SELECT DISTINCT day, paid FROM orders'), /failed: copy\.day/],
    [copy('email TEXT UNIQUE COLLATE NOCASE', 'SELECT DISTINCT email FROM orders WHERE email IS NOT NULL'), /failed: copy\.email/],
    [copy("id INTEGER PRIMARY KEY, state TEXT CHECK (state IN ('new', 'done'))", 'SELECT id, status FROM orders'), /CHECK constraint failed: state/],
  ];
  for (const [sql, message] of wrong) assert.match(tryOnStoredData(features(orders(), sql)).problems.join(), message, sql);
  const code = features(orders(', code TEXT NOT NULL UNIQUE'), 'UPDATE orders SET code = lower(code);');
  assert.match(tryOnStoredData(code).problems.join(), /failed: orders\.code\..*UPDATE OR IGNORE/);
  // The same, written so that it holds for every site.
  for (const sql of [
    copy('email TEXT NOT NULL UNIQUE, name TEXT, created_at INTEGER', 'SELECT DISTINCT email, name, created_at FROM orders WHERE email IS NOT NULL ON CONFLICT DO NOTHING'),
    copy('email TEXT UNIQUE, name TEXT', 'SELECT email, MIN(name) FROM orders GROUP BY email'),
    copy('email TEXT, day TEXT, name TEXT, UNIQUE (email, day)', 'SELECT email, day, MAX(name) FROM orders GROUP BY email, day'),
    copy('day TEXT PRIMARY KEY', 'SELECT DISTINCT day FROM orders'),
    copy('email TEXT UNIQUE COLLATE NOCASE', 'SELECT DISTINCT lower(email) FROM orders'),
    copy("id INTEGER PRIMARY KEY, state TEXT CHECK (state IN ('new', 'done', 'gone'))", 'SELECT id, status FROM orders'),
  ]) assert.deepEqual(tryOnStoredData(features(orders(), sql)), { problems: [], notes: [] }, sql);
});

test('rows fit the rules of a table where that is possible; otherwise a migration that uses the table gets a note', () => {
  const second = 'CREATE TABLE copy (x TEXT NOT NULL UNIQUE) STRICT; INSERT INTO copy SELECT ';
  /** Tables, what a later feature copies out of them, and what then fails. @type {[string, string, RegExp][]} */
  const tables = [
    ["CREATE TABLE a (kind TEXT NOT NULL CHECK (kind IN ('new', 'it''s')), note TEXT) STRICT", 'kind FROM a', /UNIQUE constraint failed: copy\.x/],
    ["CREATE TABLE a (cents INTEGER NOT NULL CHECK (cents >= 500), note TEXT, twice INTEGER AS (cents * 2)) STRICT", 'note FROM a', /failed: copy\.x/],
    ["CREATE TABLE a (day TEXT NOT NULL CHECK (day GLOB '20??-??-??'), at TEXT NOT NULL CHECK (at LIKE '__:__')) STRICT", 'day FROM a', /UNIQUE/],
    ['CREATE TABLE a (phone TEXT, email TEXT, CHECK (phone IS NOT NULL OR email IS NOT NULL)) STRICT', 'phone FROM a', /failed: copy\.x/],
    ["CREATE TABLE a (phone TEXT, email TEXT, CHECK (phone IS NOT NULL OR email IS NOT NULL)) STRICT", 'DISTINCT email FROM a', /NOT NULL constraint/],
    ['CREATE TABLE a (day TEXT NOT NULL, hour TEXT NOT NULL, UNIQUE (day, hour)) STRICT', 'day FROM a', /UNIQUE constraint failed: copy\.x/],
    ['CREATE TABLE a (day TEXT NOT NULL, hour TEXT NOT NULL, UNIQUE (day, hour)) STRICT', 'hour FROM a', /UNIQUE constraint failed: copy\.x/],
    ['CREATE TABLE a (email TEXT NOT NULL, name TEXT NOT NULL) STRICT; CREATE UNIQUE INDEX i ON a (lower(email))', 'name FROM a', /UNIQUE constraint failed: copy\.x/],
    ['CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER NOT NULL REFERENCES b (id), up INTEGER REFERENCES a) STRICT; CREATE TABLE b (id INTEGER PRIMARY KEY, t TEXT) STRICT',
      "'b' || b_id FROM a", /UNIQUE constraint failed: copy\.x/],
  ];
  for (const [sql, copy, message] of tables) {
    const { problems, notes } = tryOnStoredData(features(`${sql};`, `${second}${copy};`));
    assert.match(problems.join(), message, `${sql} ${copy}`);
    assert.deepEqual(notes, [], sql);
  }
  // A single row by its own rule, and a column that is unique already.
  const honest = `CREATE TABLE a (id INTEGER PRIMARY KEY CHECK (id = 1), text TEXT NOT NULL) STRICT;
    CREATE TABLE b (email TEXT NOT NULL UNIQUE, photo BLOB, rate REAL) STRICT;`;
  assert.deepEqual(tryOnStoredData(features(honest, `${second}text FROM a UNION SELECT email FROM b;`)), { problems: [], notes: [] });

  const odd = "CREATE TABLE odd (word TEXT NOT NULL CHECK (word GLOB 'x-[0-9]-y')) STRICT;";
  const { problems, notes } = tryOnStoredData(features(odd, 'CREATE TABLE other (x TEXT) STRICT;', 'ALTER TABLE odd ADD COLUMN note TEXT;'));
  assert.deepEqual(problems, []);
  assert.equal(notes.length, 1, notes.join('\n'));
  assert.match(notes[0], /^src\/features\/03-x\.js: the table "odd" was tried only without a row.*CHECK constraint failed/);
});

/* ------------------------------------------------------------------------------- while the service starts */

test('nothing is deleted, rebuilt or put back while the service starts; in a request it is', async (t) => {
  const refused = ['DELETE FROM entries', "DELETE FROM entries WHERE created_at < 5", 'DROP TABLE entries', 'DROP INDEX by_time',
    'ALTER TABLE entries DROP COLUMN kind', "REPLACE INTO entries VALUES (1, 'x', NULL, 0)", "INSERT OR REPLACE INTO entries VALUES (1, 'x', NULL, 0)",
    "UPDATE entries SET text = ''", "UPDATE entries SET text = '' -- WHERE id = 1", 'UPDATE entries SET text = (SELECT 1 WHERE 1 = 2)',
    "UPDATE entries SET text = '' WHERE 1 = 1", "update entries set text = '' where true", "UPDATE OR REPLACE entries SET id = 1 WHERE id = 2",
    'WITH old AS (SELECT 1) DELETE FROM entries', "WITH a AS (SELECT 1 WHERE 1 = 1) UPDATE entries SET text = ''",
    'CREATE TRIGGER t AFTER INSERT ON entries BEGIN DELETE FROM entries; END', 'CREATE UNIQUE INDEX one ON entries (text)',
    "INSERT INTO entries (id, text, created_at) VALUES (1, 'x', 0) ON CONFLICT (id) DO UPDATE SET text = excluded.text",
    "with a as (select 1 as id) insert into entries (id, text, created_at) select id, 'x', 0 from a where true on conflict do /* */ update set text = 'x'"];
  const migrations = [ENTRIES];
  /** @type {string[]} */
  const kept = [];
  const site = await start(t, ({ router, db }) => {
    db.run("INSERT INTO entries (id, text, created_at) VALUES (1, 'DELETE FROM entries', 0) ON CONFLICT DO NOTHING");
    for (const sql of refused) {
      for (const method of /** @type {const} */ (['run', 'get', 'all'])) {
        assert.throws(() => db[method](sql), /DO UPDATE/i.test(sql) ? /DO UPDATE is not .* starts:.*Write ON CONFLICT DO NOTHING/ : /is not possible while the service starts/, sql);
      }
      assert.throws(() => db.tx(() => db.run(sql)), /while the service starts/, sql);
    }
    kept.push(...db.all('SELECT text FROM entries').map((row) => row.text));
    router.admin('PUT', '/api/admin/entries', () => (
      db.run("INSERT INTO entries (id, text, created_at) VALUES (1, 'new', 0) ON CONFLICT (id) DO UPDATE SET text = excluded.text")));
    router.admin('DELETE', '/api/admin/entries', () => db.run("DELETE FROM entries WHERE text = 'new'"));
  }, { migrations });
  assert.deepEqual(kept, ['DELETE FROM entries']);
  const owner = await site.signInAsAdmin();
  assert.equal((await site.request('PUT', '/api/admin/entries', owner)).status, 200);
  const { json } = await site.request('DELETE', '/api/admin/entries', owner);
  assert.equal(json.changes, 1);
});

test('what a feature honestly does at the start is not refused', () => {
  for (const sql of ["INSERT OR IGNORE INTO settings VALUES (1, 'x')", "UPDATE entries SET place = 1 WHERE place IS NULL",
    'WITH a AS (SELECT 1 AS n) UPDATE entries SET place = 2 WHERE id IN (SELECT n FROM a)', 'CREATE TABLE IF NOT EXISTS x (a TEXT) STRICT',
    "INSERT INTO settings VALUES (1, 'DO UPDATE') ON CONFLICT (id) DO NOTHING -- not DO UPDATE", 'SELECT replace(text, 1, 2) FROM entries',
    "SELECT 'DROP TABLE entries; DELETE FROM entries'", 'CREATE INDEX IF NOT EXISTS i ON entries (text)', 'PRAGMA user_version',
    'WITH a AS (SELECT 1) SELECT * FROM a', "UPDATE entries SET place = 1 WHERE 1 = place"]) {
    requireKeepingAtStart(sql);
  }
});

test('a start on a site in use is measured as well', async () => {
  const modules = [...features(ENTRIES), { number: '02', file: 'src/features/02-x.js', migrations: [
    'CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT) STRICT; CREATE TABLE pairs (a TEXT, b TEXT, n INTEGER NOT NULL, PRIMARY KEY (a, b)) STRICT, WITHOUT ROWID'] }];
  const tryStart = (/** @type {(service: import('../../lib/service.js').Service) => void} */ routes) => startOnStoredData(modules, ({ dataDir, env }) => {
    const service = createService({ dataDir, env, modules, admin: true });
    try {
      routes(service);
    } catch (err) {
      void service.close();
      throw err;
    }
    return service.server;
  });
  const nothing = { problems: [], notes: [] };
  assert.deepEqual(await tryStart(({ router, db }) => router.get('/api/entries', () => db.all('SELECT text FROM entries'))), nothing);
  assert.deepEqual(await tryStart(({ db }) => db.run("INSERT OR IGNORE INTO entries VALUES (1, 'first', NULL, 0)")), nothing);
  const problem = async (/** @type {Parameters<typeof tryStart>[0]} */ routes) => (await tryStart(routes)).problems.join('\n');
  assert.match(await problem(({ db }) => db.run('DELETE FROM entries')), /did not start.*"DELETE FROM entries …" is not possible while the service starts/);
  assert.match(await problem(({ db }) => db.run("INSERT INTO entries VALUES (1, 'first', NULL, 0)")), /did not start.*UNIQUE constraint failed/);
  // Put off until the service listens.
  assert.match(await problem(({ db }) => { setTimeout(() => db.run('DELETE FROM entries WHERE id > 1'), 0); }),
    /^Starting the service takes away what is stored: the table "entries" had \d+ row\(s\) and has 1\. .*delete only inside a request/);
  // From a review: the opening hours that the owner had entered were those of the code again after every restart.
  assert.match(await problem(({ db }) => db.run("INSERT INTO notes VALUES (1, '9 to 17') ON CONFLICT (id) DO UPDATE SET text = excluded.text")),
    /did not start.*"INSERT INTO notes VALUES .* with DO UPDATE is not possible.*Write ON CONFLICT DO NOTHING/);
  assert.match(await problem(({ db }) => db.run("UPDATE notes SET text = '9 to 17' WHERE id = 1")),
    /^Starting the service changes what is stored: in the table "notes" the column "text" of a stored row had "stored" and has "9 to 17"\. .*ON CONFLICT DO NOTHING/);
  assert.match(await problem(({ db }) => db.run("UPDATE entries SET kind = 'x', id = id + 1000 WHERE id > 1")), /changes what is stored: a stored row of the table "entries" is gone\./);
  assert.match(await problem(({ db }) => db.run("UPDATE pairs SET n = 9 WHERE a <> ''")), /in the table "pairs" the column "n" of a stored row had 1 and has 9/);
  assert.deepEqual(await tryStart(({ db }) => {
    db.run("INSERT INTO notes VALUES (1, '9 to 17') ON CONFLICT DO NOTHING");
    db.run("INSERT INTO notes VALUES (900, 'new') ON CONFLICT (id) DO NOTHING");
    db.run("UPDATE notes SET text = 'x' WHERE id = 900");
    db.run("INSERT OR IGNORE INTO pairs VALUES ('new', 'b', 1)");
  }), nothing);
  // That code cannot read what was invented here proves nothing.
  const { problems, notes } = await tryStart(({ db }) => JSON.parse(db.get('SELECT text FROM entries')?.text));
  assert.deepEqual(problems, []);
  assert.match(notes.join(), /did not start on a database with rows in it.*perhaps only they are the cause/);
});

test('the rule is about features: the words of a text are no statements', () => {
  requireAdding("INSERT INTO entries (text) VALUES ('; DELETE FROM entries; PRAGMA x'); /* ; DROP TABLE a */");
  assert.throws(() => requireAdding('INSERT INTO entries (text) VALUES (1); explain select 1'), /"explain select 1 …"/);
});
