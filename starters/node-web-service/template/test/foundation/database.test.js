// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DATABASE_FILE, openDatabase, readingOnly } from '../../lib/database.js';
import { sha256 } from '../../lib/security.js';
import { createService, isUniqueViolation } from '../../lib/service.js';
import { tempDir } from './helper.js';

const NOTES = 'CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL UNIQUE, done INTEGER) STRICT;';

/** Windows has no file modes, so there is nothing to test. @type {(name: string, fn: (t: any) => void) => void} */
const onlyWithFileModes = (name, fn) => { if (process.platform !== 'win32') void test(name, fn); };

/** @param {import('node:test').TestContext} t @param {string} dir @param {string[]} [migrations] */
function open(t, dir, migrations = [NOTES]) {
  const db = openDatabase(dir, migrations);
  t.after(() => db.close());
  return db;
}

test('rows are written and read with placeholders, by position or by name', (t) => {
  const db = open(t, tempDir(t));
  const text = "Robert'); DROP TABLE notes;--";
  assert.deepEqual(db.run('INSERT INTO notes (text, done) VALUES (?, ?)', text, true),
    { changes: 1, lastInsertRowid: 1 });
  assert.deepEqual(db.get('SELECT * FROM notes WHERE text = :text', { text }), { id: 1, text, done: 1 });
  db.run('INSERT INTO notes (text, done) VALUES (?, ?)', ['as a list', undefined]);
  assert.deepEqual(db.all('SELECT done FROM notes ORDER BY id'), [{ done: 1 }, { done: null }]);
  assert.equal(db.get('SELECT * FROM notes WHERE id = ?', 99), undefined);
});

test('a forgotten value is an error and never stored as NULL', (t) => {
  const db = open(t, tempDir(t));
  assert.throws(() => db.run('INSERT INTO notes (text, done) VALUES (?, ?)', 'x'), /needs 2 value\(s\) but got 1/);
  assert.throws(() => db.run('INSERT INTO notes (text, done) VALUES (:text, :done)', { text: 'x' }),
    /:done is missing/);
  assert.throws(() => db.get('SELECT * FROM notes WHERE id = ?'), /needs 1 value/);
  assert.equal(db.all("SELECT * FROM notes WHERE text = 'a ? in a text' -- and ? here").length, 0);
  assert.equal(db.all('SELECT * FROM notes').length, 0);
});

// Node.js 22.16 and 24.0 refuse numbered placeholders that are given by position ("column index out of range").
test('numbered placeholders take their value on every supported Node.js version', (t) => {
  const db = open(t, tempDir(t));
  db.run('INSERT INTO notes (done, text) VALUES (?2, ?1)', 'first', true);
  db.run('INSERT INTO notes (text, done) VALUES (?1, ?2)', ['as a list', undefined]);
  assert.deepEqual(db.all('SELECT text, done FROM notes ORDER BY id'),
    [{ text: 'first', done: 1 }, { text: 'as a list', done: null }]);
  assert.equal(db.all('SELECT * FROM notes WHERE text = ?1 OR done = ?1', 'first').length, 1);
  assert.equal(db.get("SELECT '?7' AS a, ?1 AS b -- ?9", 5)?.b, 5, 'only real placeholders count');
  assert.throws(() => db.get('SELECT ?1 AS a, ?2 AS b', 1), /needs 2 value\(s\) but got 1/);
  assert.throws(() => db.get('SELECT ?1 AS a', 1, 2), /needs 1 value\(s\) but got 2/);
  assert.throws(() => db.get('SELECT ?1 AS a, ? AS b', 1, 2), /numbered placeholders.*other kinds/);
  assert.throws(() => db.get('SELECT ?1 AS a, :b AS b', { b: 2 }), /numbered placeholders.*other kinds/);
  assert.throws(() => db.get('SELECT ?1 AS a, ?3 AS b', 1, 2, 3), /\?2 is missing/);
});

test('several statements in one text are refused before any of them runs', (t) => {
  const db = open(t, tempDir(t));
  db.run("INSERT INTO notes (text) VALUES ('kept')");
  const several = 'takes one statement; this SQL has several. Tables belong into migrations.';
  assert.throws(() => db.run("DELETE FROM notes WHERE text = 'kept'; DELETE FROM notes"), { message: `db.run ${several}` });
  assert.throws(() => db.run('CREATE TABLE a (x INTEGER) STRICT;\nCREATE TABLE b (x INTEGER) STRICT;'), TypeError);
  assert.throws(() => db.get('SELECT 1; SELECT 2'), { message: `db.get ${several}` });
  assert.throws(() => db.all('SELECT 1; SELECT 2'), { message: `db.all ${several}` });
  assert.throws(() => db.run(`CREATE TRIGGER t AFTER INSERT ON notes BEGIN DELETE FROM notes; END; DELETE FROM notes`), TypeError);
  assert.deepEqual(db.all('SELECT text FROM notes'), [{ text: 'kept' }]);
});

test('one statement may hold semicolons in texts, comments and the body of a trigger', (t) => {
  const db = open(t, tempDir(t));
  db.run("INSERT INTO notes (text) VALUES ('a; b') ;; -- done; really\n /* ; */ ");
  assert.equal(db.get("SELECT text FROM notes WHERE text = 'a; b';")?.text, 'a; b');
  db.run(`CREATE TRIGGER IF NOT EXISTS t AFTER INSERT ON notes BEGIN
    UPDATE notes SET done = CASE WHEN new.text = '' THEN 0 ELSE 1 END WHERE id = new.id;
    DELETE FROM notes WHERE text = 'a; b';
  END;`);
  db.run("INSERT INTO notes (text) VALUES ('c')");
  assert.deepEqual(db.all('SELECT text, done FROM notes'), [{ text: 'c', done: 1 }]);
});

test('objects, dates and NaN are refused with a readable message', (t) => {
  const db = open(t, tempDir(t));
  for (const value of [{}, new Date(), NaN, [1]]) {
    assert.throws(() => db.run('INSERT INTO notes (text, done) VALUES (?, ?)', 'x', value), /store a text or a number/);
  }
});

test('a value that exists already can be told apart from other errors', (t) => {
  const db = open(t, tempDir(t));
  const insert = (/** @type {any} */ text) => db.run('INSERT INTO notes (text) VALUES (?)', text);
  insert('a');
  assert.throws(() => insert('a'), (err) => isUniqueViolation(err));
  assert.throws(() => insert(null), (err) => !isUniqueViolation(err));
});

test('a transaction keeps everything or nothing, also when it is nested', (t) => {
  const db = open(t, tempDir(t));
  const insert = (/** @type {string} */ text) => db.run('INSERT INTO notes (text) VALUES (?)', text);
  assert.throws(() => db.tx(() => {
    insert('lost');
    throw new Error('stop');
  }), /stop/);
  const result = db.tx(() => {
    insert('outer');
    assert.throws(() => db.tx(() => { insert('inner'); insert('outer'); }));
    return 'kept';
  });
  assert.equal(result, 'kept');
  assert.deepEqual(db.all('SELECT text FROM notes'), [{ text: 'outer' }]);
});

test('an async function in a transaction is refused and undone', (t) => {
  const db = open(t, tempDir(t));
  assert.throws(() => db.tx(async () => { db.run("INSERT INTO notes (text) VALUES ('x')"); }), /without async/);
  assert.equal(db.all('SELECT * FROM notes').length, 0);
});

test('references between tables are enforced', (t) => {
  const db = open(t, tempDir(t), [NOTES, 'CREATE TABLE tags (note_id INTEGER NOT NULL REFERENCES notes (id)) STRICT;']);
  assert.throws(() => db.run('INSERT INTO tags VALUES (5)'), /FOREIGN KEY/);
});

test('each migration runs once, and new ones are added to existing data', (t) => {
  const dir = tempDir(t);
  const first = openDatabase(dir, [NOTES]);
  first.run("INSERT INTO notes (text) VALUES ('old')");
  first.close();
  const db = open(t, dir, [NOTES, "ALTER TABLE notes ADD COLUMN mood TEXT NOT NULL DEFAULT 'calm';"]);
  assert.deepEqual(db.all('SELECT text, mood FROM notes'), [{ text: 'old', mood: 'calm' }]);
});

test('a migration that fails half-way leaves nothing and runs again after it was corrected', (t) => {
  const dir = tempDir(t);
  const broken = 'CREATE TABLE a (x INTEGER) STRICT; CREATE TABLE b (x WRONG) STRICT;';
  assert.throws(() => openDatabase(dir, [NOTES, broken]), /Migration 2 of the project failed, nothing of it was kept/);
  const db = open(t, dir, [NOTES, broken.replace('WRONG', 'INTEGER')]);
  assert.deepEqual(db.all('SELECT * FROM a, b, notes'), []);
});

test('a changed migration stops the start, says what to do, and touches no file', (t) => {
  const dir = tempDir(t);
  const seeded = `${NOTES} INSERT INTO notes (text) VALUES ('made by the migration');`;
  const first = openDatabase(dir, [seeded, 'CREATE TABLE empty (x INTEGER) STRICT;']);
  first.close();
  const files = () => fs.readdirSync(dir)
    .map((name) => [name, sha256(fs.readFileSync(path.join(dir, name), 'latin1'))]);
  const before = files();
  for (const migrations of [
    [seeded.replace('done', 'finished'), 'CREATE TABLE empty (x INTEGER) STRICT;'], [seeded], [],
  ]) {
    assert.throws(() => openDatabase(dir, migrations), (/** @type {any} */ err) => {
      assert.ok(err.message.startsWith(`Migration ${migrations.length === 1 ? 2 : 1} of the project has already run`));
      assert.ok(err.message.includes(`delete the data folder ${dir}.`), err.message);
      assert.match(err.message, /real data, put back the old text and add the change as a new migration/);
      return true;
    });
  }
  assert.deepEqual(files(), before);
  const tidied = `\n  ${seeded.replace(', text', ',\n  text')}\n`;
  const db = open(t, dir, [tidied, 'CREATE TABLE empty (x INTEGER) STRICT;']);
  assert.equal(db.all('SELECT * FROM notes').length, 1, 'other line breaks are no change');
});

test('a changed migration takes nothing away from a process that is still running', (t) => {
  const dir = tempDir(t);
  const running = open(t, dir); // still empty
  assert.throws(() => openDatabase(dir, [NOTES.replace('done', 'finished')]), /has already run/);
  running.run("INSERT INTO notes (text) VALUES ('booked after the failed update')");
  assert.equal(open(t, dir).get('SELECT COUNT(*) AS n FROM notes')?.n, 1);
  assert.equal(fs.readdirSync(dir).filter((name) => !name.startsWith(DATABASE_FILE) || /unused/.test(name)).length, 0);
});

/* --------------------------------------------------------------------------- migrations of real data */

const ISSUES = `CREATE TABLE issues (id INTEGER PRIMARY KEY, title TEXT NOT NULL) STRICT;
  CREATE TABLE replies (id INTEGER PRIMARY KEY, text TEXT NOT NULL,
    issue_id INTEGER NOT NULL REFERENCES issues (id) ON DELETE CASCADE) STRICT;`;

/** A database with one issue and three replies. @param {import('node:test').TestContext} t */
function withReplies(t) {
  const dir = tempDir(t);
  const db = openDatabase(dir, [ISSUES]);
  db.run("INSERT INTO issues VALUES (1, 'a')");
  for (const text of ['x', 'y', 'z']) db.run('INSERT INTO replies (text, issue_id) VALUES (?, 1)', text);
  db.close();
  return dir;
}

test('a migration that rebuilds a table keeps every row that refers to it', (t) => {
  const dir = withReplies(t);
  const rebuild = `CREATE TABLE issues_new (id INTEGER PRIMARY KEY, title TEXT NOT NULL, email TEXT) STRICT;
    INSERT INTO issues_new SELECT id, title, NULL FROM issues; DROP TABLE issues;
    ALTER TABLE issues_new RENAME TO issues;`;
  const db = open(t, dir, [ISSUES, rebuild]);
  assert.deepEqual(db.all('SELECT * FROM issues'), [{ id: 1, title: 'a', email: null }]);
  assert.equal(db.all('SELECT * FROM replies').length, 3);
  assert.throws(() => db.run("INSERT INTO replies (text, issue_id) VALUES ('w', 9)"), /FOREIGN KEY/, 'enforced again');
  db.run('DELETE FROM issues');
  assert.equal(db.all('SELECT * FROM replies').length, 0, 'the project\'s own rule still works');
});

test('a migration that breaks a reference is refused, names the table and changes nothing', (t) => {
  const dir = withReplies(t);
  /** @type {[string, RegExp][]} */
  const broken = [
    ['DELETE FROM issues;', /Migration 2 of the project failed, nothing of it was kept: Rows of the table "replies".*"issues"/],
    ['DROP TABLE issues;', /The table "replies" would refer to a table that does not exist/],
    // Renaming the old table first takes the references along.
    [`ALTER TABLE issues RENAME TO old; CREATE TABLE issues (id INTEGER PRIMARY KEY) STRICT;
      INSERT INTO issues SELECT id FROM old; DROP TABLE old;`,
    /The table "replies".*To rebuild a table: create the new/],
  ];
  for (const [sql, message] of broken) assert.throws(() => openDatabase(dir, [ISSUES, sql]), message);
  const db = open(t, dir, [ISSUES]);
  assert.deepEqual([db.all('SELECT * FROM issues').length, db.all('SELECT * FROM replies').length], [1, 3]);
});

test('a row that referred to nothing before does not stop a migration; the owner is told', (t) => {
  const dir = withReplies(t);
  // As an SQLite tool does it that leaves references unchecked.
  const orphan = (/** @type {string} */ sql) => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const raw = new DatabaseSync(path.join(dir, DATABASE_FILE), { enableForeignKeyConstraints: false });
    raw.exec(sql);
    raw.close();
  };
  orphan("INSERT INTO replies (text, issue_id) VALUES ('old 1', 7), ('old 2', 7)");
  /** @type {string[]} */
  const warnings = [];
  const warn = (/** @type {string} */ message) => warnings.push(message);
  const list = [ISSUES];
  const update = (/** @type {string} */ sql) => {
    openDatabase(dir, [...list, sql], 0, warn).close();
    list.push(sql);
  };
  update('ALTER TABLE issues ADD COLUMN mood TEXT;');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^Migration 2 of the project: 2 row\(s\) of the table "replies" refer to rows of "issues" that do not exist\./);
  assert.match(warnings[0], /was so before the migration; they were left as they are/);

  // New ones are refused all the same, also when the migration removes as many old ones.
  const refused = /Migration 3 of the project failed, nothing of it was kept: Rows of the table "replies" would refer to rows of "issues"/;
  for (const sql of ['DELETE FROM issues;', "DELETE FROM replies WHERE text LIKE 'old%'; DELETE FROM issues WHERE id = 1;",
    "INSERT INTO replies (text, issue_id) VALUES ('one more', 7);"]) {
    assert.throws(() => openDatabase(dir, [...list, sql], 0, warn), refused, sql);
  }
  // The old ones are known again after the table was built anew and after it got another name.
  update(`CREATE TABLE replies_new (text TEXT NOT NULL, issue_id TEXT NOT NULL REFERENCES issues (id), id INTEGER PRIMARY KEY) STRICT;
    INSERT INTO replies_new SELECT text, issue_id, id + 100 FROM replies; DROP TABLE replies;
    ALTER TABLE replies_new RENAME TO replies;`);
  update('ALTER TABLE replies RENAME TO answers;');
  const db = open(t, dir, list);
  assert.equal(db.all('SELECT * FROM answers').length, 5);
  assert.equal(warnings.length, 3, 'a start without a new migration says nothing');
});

test('an index or a trigger that disappears with a rebuilt table is named in a warning', (t) => {
  const dir = tempDir(t);
  const slots = `CREATE TABLE slots (id INTEGER PRIMARY KEY, slot TEXT NOT NULL UNIQUE) STRICT;
    CREATE UNIQUE INDEX one_per_slot ON slots (slot);
    CREATE TRIGGER tidy AFTER INSERT ON slots BEGIN UPDATE slots SET slot = trim(slot) WHERE id = new.id; END;`;
  const rebuild = `CREATE TABLE slots_new (id INTEGER PRIMARY KEY, slot TEXT NOT NULL) STRICT;
    INSERT INTO slots_new SELECT id, slot FROM slots; DROP TABLE slots; ALTER TABLE slots_new RENAME TO slots;`;
  /** @param {string} name @param {string} sql @returns {string[]} what is said after a first and this migration */
  const warningsOf = (name, sql) => {
    /** @type {string[]} */
    const warnings = [];
    openDatabase(path.join(dir, name), [slots, sql], 0, (message) => warnings.push(message)).close();
    return warnings;
  };
  const lost = warningsOf('lost', rebuild);
  assert.equal(lost.length, 2, lost.join('\n'));
  assert.match(lost[0], /^Migration 2 of the project: The index "one_per_slot" of the table "slots" is gone.*create it again in a new/);
  assert.match(lost[1], /^Migration 2 of the project: The trigger "tidy" of the table "slots" is gone/);
  const again = 'CREATE UNIQUE INDEX one_per_slot ON slots (slot); CREATE TRIGGER tidy AFTER INSERT ON slots BEGIN SELECT 1; END;';
  assert.deepEqual(warningsOf('again', `${rebuild} ${again}`), [], 'made again');
  assert.deepEqual(warningsOf('dropped', 'DROP INDEX one_per_slot; DROP TRIGGER IF EXISTS "tidy";'), [], 'on purpose');
  assert.deepEqual(warningsOf('whole', 'DROP TABLE slots;'), [], 'the table is gone as well');
  assert.deepEqual(warningsOf('renamed', 'ALTER TABLE slots RENAME TO times;'), [], 'they go along');
});

test('a reference to a table that a later migration makes is allowed', (t) => {
  const db = open(t, tempDir(t), ['CREATE TABLE a (b_id INTEGER REFERENCES b (id)) STRICT;',
    'CREATE TABLE b (id INTEGER PRIMARY KEY) STRICT;']);
  assert.throws(() => db.run('INSERT INTO a VALUES (1)'), /FOREIGN KEY/);
});

test('a reference that could never work is refused at once', (t) => {
  const sql = 'CREATE TABLE a (id INTEGER) STRICT; CREATE TABLE b (a_id INTEGER REFERENCES a (id)) STRICT;';
  assert.throws(() => openDatabase(tempDir(t), [sql]), /"b" referencing "a"\. A table can refer only to a column/);
});

test('a migration cannot end its own transaction half-way; a trigger is no transaction', (t) => {
  const dir = tempDir(t);
  assert.throws(() => openDatabase(dir, [`PRAGMA foreign_keys=OFF; BEGIN; ${NOTES} COMMIT;`]),
    /Remove BEGIN, COMMIT and ROLLBACK/);
  const trigger = `CREATE TRIGGER t AFTER INSERT ON notes BEGIN UPDATE notes SET done = 0 WHERE id = new.id; END;
    -- COMMIT; is only a word here
    INSERT INTO notes (text) VALUES ('; COMMIT;');`;
  assert.equal(open(t, dir, [NOTES, trigger]).get('SELECT done FROM notes')?.done, 0);
});

test('names that begin with lib_ are kept for the foundation', (t) => {
  const dir = tempDir(t);
  for (const name of ['lib_books', 'LIB_books']) {
    assert.throws(() => openDatabase(dir, [`CREATE TABLE ${name} (t TEXT) STRICT;`]), /"\w+" needs another name.*lib_/);
  }
  assert.throws(() => openDatabase(dir, [NOTES, 'ALTER TABLE notes RENAME TO lib_notes;']), /"lib_notes" needs/);
  open(t, dir, [NOTES, 'CREATE TABLE library_books (t TEXT) STRICT;']);
});

/* ------------------------------------------------------------------------------------------ requests that read */

test('code of a request that only reads cannot change the database in any way', async (t) => {
  const db = open(t, tempDir(t));
  db.run("INSERT INTO notes (text) VALUES ('kept')");
  /** @type {(() => unknown)[]} */
  const attempts = [
    () => db.run('DELETE FROM notes'), () => db.tx(() => 1), () => db.all('DELETE FROM notes RETURNING id'),
    () => db.get("INSERT INTO notes (text) VALUES ('x') RETURNING id"), () => db.all('DROP TABLE notes'),
  ];
  for (const attempt of attempts) assert.throws(() => readingOnly(attempt), /^Error: A GET must not change anything/);
  await assert.rejects(readingOnly(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    db.run('DELETE FROM notes');
  }), /use POST, PUT, PATCH or DELETE/);
  assert.equal(readingOnly(() => db.all('SELECT * FROM notes')).length, 1);
  assert.throws(() => readingOnly(() => db.all('SELECT * FROM missing')), /no such table/, 'other errors stay');
  assert.equal(db.run('DELETE FROM notes').changes, 1, 'everybody else may');
});

test('migrations that are no texts are a clear mistake', (t) => {
  const dir = tempDir(t);
  for (const migrations of [NOTES, [undefined], [''], [{ sql: NOTES }]]) {
    assert.throws(() => openDatabase(dir, /** @type {any} */ (migrations)), /must be a list of SQL texts/);
  }
});

onlyWithFileModes('only this account can read the data', (t) => {
  const dir = path.join(tempDir(t), 'new', 'data');
  const mask = process.umask(0);
  t.after(() => process.umask(mask));
  const db = open(t, dir);
  db.run("INSERT INTO notes (text) VALUES ('x')");
  const mode = (/** @type {string} */ file) => (fs.statSync(file).mode & 0o777).toString(8);
  assert.equal(mode(dir), '700');
  const files = fs.readdirSync(dir);
  assert.ok(files.includes(`${DATABASE_FILE}-wal`));
  for (const name of files) assert.equal(mode(path.join(dir, name)), '600', name);
});

onlyWithFileModes('a readable database file is closed at the next start, a shared folder keeps its mode', (t) => {
  const dir = tempDir(t);
  openDatabase(dir, [NOTES]).close();
  const file = path.join(dir, DATABASE_FILE);
  fs.writeFileSync(path.join(dir, 'holiday.jpg'), '');
  fs.chmodSync(file, 0o644);
  fs.chmodSync(dir, 0o755);
  open(t, dir);
  assert.deepEqual([fs.statSync(file).mode & 0o777, fs.statSync(dir).mode & 0o777], [0o600, 0o755]);
});

test('a file that is no database is reported and left alone', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, DATABASE_FILE);
  fs.writeFileSync(file, 'my diary '.repeat(200));
  assert.throws(() => openDatabase(dir, [NOTES]), /cannot be opened: file is not a database/);
  assert.match(fs.readFileSync(file, 'utf8'), /^my diary/);
});

test('two connections write at the same time without losing anything', (t) => {
  const dir = tempDir(t);
  const [one, two] = [open(t, dir), open(t, dir)];
  for (let i = 0; i < 20; i++) (i % 2 ? one : two).run('INSERT INTO notes (text) VALUES (?)', `note ${i}`);
  assert.equal(one.get('SELECT COUNT(*) AS n FROM notes')?.n, 20);
});

test('a service that cannot start leaves no open database', (t) => {
  const dir = tempDir(t);
  assert.throws(() => createService({ dataDir: '', env: {} }), /needs \{ dataDir \}/);
  assert.throws(() => createService({ dataDir: dir, env: { TRUST_PROXY: 'ture' } }), /TRUST_PROXY must be 0/);
  assert.throws(() => createService({ dataDir: dir, env: { DEFAULT_COUNTRY: 'GB' } }), /DEFAULT_COUNTRY must be/);
  assert.deepEqual(fs.readdirSync(dir), []);
});
