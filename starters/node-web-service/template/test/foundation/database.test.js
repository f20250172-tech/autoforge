// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DATABASE_FILE, openDatabase } from '../../lib/database.js';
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
  assert.throws(() => openDatabase(dir, [NOTES, broken]), /Migration 2 failed, nothing of it was kept/);
  const db = open(t, dir, [NOTES, broken.replace('WRONG', 'INTEGER')]);
  assert.deepEqual(db.all('SELECT * FROM a, b, notes'), []);
});

test('changing a migration that has run is refused when there is data', (t) => {
  const dir = tempDir(t);
  const first = openDatabase(dir, [NOTES]);
  first.run("INSERT INTO notes (text) VALUES ('precious')");
  first.close();
  assert.throws(() => openDatabase(dir, [NOTES.replace('done', 'finished')]),
    /Migration 1 has already run.*new migration/);
  assert.throws(() => openDatabase(dir, []), /changed or removed/);
  assert.equal(open(t, dir, [`\n  ${NOTES.replace(', text', ',\n  text')}\n`]).all('SELECT * FROM notes').length, 1,
    'other line breaks are no change');
});

test('while nothing is stored yet, a changed migration starts with a new database and keeps the old file', (t) => {
  const dir = tempDir(t);
  openDatabase(dir, [NOTES]).close();
  const db = open(t, dir, [NOTES.replace('done', 'finished')]);
  db.run("INSERT INTO notes (text, finished) VALUES ('x', 1)");
  assert.equal(fs.readdirSync(dir).filter((name) => name.includes('.unused-')).length, 1);
});

test('an owner who has signed in is data as well', (t) => {
  const dir = tempDir(t);
  const first = openDatabase(dir, [NOTES]);
  first.run("INSERT INTO lib_account VALUES (1, 'hash', NULL, 5)");
  first.close();
  assert.throws(() => openDatabase(dir, [`${NOTES} CREATE INDEX i ON notes (done);`]), /has already run/);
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
  assert.deepEqual(fs.readdirSync(dir), []);
});
