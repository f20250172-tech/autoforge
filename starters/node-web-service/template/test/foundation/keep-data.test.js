// @ts-check
/** What a migration of a feature may do, and the measurement that every project is tried with. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../../lib/database.js';
import { requireAdding } from '../../lib/keep-data.js';
import { tempDir } from './helper.js';
import { tryOnStoredData } from './stored-data.js';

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
    CREATE UNIQUE INDEX one_text ON archive (text);`,
  'a full-text index': "CREATE VIRTUAL TABLE search USING fts5(text); INSERT INTO search (rowid, text) SELECT id, text FROM entries;",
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
  // Nothing in its words is wrong; what it did is measured.
  [`CREATE TRIGGER t AFTER UPDATE ON entries BEGIN DELETE FROM entries; END; UPDATE entries SET text = 'x';`,
    /Stored data would be lost: the table "entries" had 1 row\(s\) and has 0/],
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
    ['ALTER TABLE entries ADD COLUMN at TEXT DEFAULT CURRENT_TIMESTAMP;', /non-constant default.*Each table had one row/],
    ['ALTER TABLE entries ADD COLUMN stars INTEGER CHECK (stars IS NOT NULL);', /CHECK constraint failed/],
    ["INSERT INTO entries (id, text, created_at) VALUES (1, 'first', 0);", /UNIQUE constraint failed/],
  ];
  for (const [sql, message] of wrong) {
    const { problems } = tryOnStoredData(features(ENTRIES, sql));
    assert.equal(problems.length, 1, sql);
    assert.match(problems[0], message);
  }
});

test('the row fits the rules of a table where that is possible; otherwise the table is left out and named', () => {
  const tables = `CREATE TABLE prices (cents INTEGER NOT NULL CHECK (cents > 0), rate REAL, photo BLOB, open INTEGER NOT NULL
      DEFAULT 0 CHECK (open IN (0, 1)), twice INTEGER AS (cents * 2)) STRICT;
    CREATE TABLE orders (id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items (id), parent INTEGER REFERENCES orders)
      STRICT;
    CREATE TABLE items (id INTEGER PRIMARY KEY, phone TEXT CHECK (phone LIKE '+%'), name TEXT) STRICT;
    CREATE TABLE days (day TEXT NOT NULL CHECK (day GLOB '20??-??-??'), PRIMARY KEY (day)) STRICT;`;
  const { problems, notes } = tryOnStoredData(features(tables, "INSERT INTO days VALUES ('2026-01-01');",
    'CREATE UNIQUE INDEX one ON orders (item_id);'));
  assert.deepEqual(problems, []);
  assert.equal(notes.length, 1, notes.join('\n'));
  assert.match(notes[0], /^The table "days" was tried only without a row: CHECK constraint failed/);
});

test('the rule is about features: the words of a text are no statements', () => {
  requireAdding("INSERT INTO entries (text) VALUES ('; DELETE FROM entries; PRAGMA x'); /* ; DROP TABLE a */");
  assert.throws(() => requireAdding('INSERT INTO entries (text) VALUES (1); explain select 1'), /"explain select 1 …"/);
});
