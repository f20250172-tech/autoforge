// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isUniqueViolation, openDb } from '../src/db.js';
import { migrate, MIGRATIONS, schemaVersion } from '../src/schema.js';
import { removeDir, tempDir } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {import('node:test').TestContext} t */
function memoryDb(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  return db;
}

/** @param {import('node:test').TestContext} t */
function migratedDb(t) {
  const db = memoryDb(t);
  migrate(db);
  return db;
}

test('run, get and all return plain values', (t) => {
  const db = memoryDb(t);
  db.exec('CREATE TABLE x (id INTEGER PRIMARY KEY, a TEXT, b INTEGER) STRICT');
  assert.deepEqual(db.run('INSERT INTO x (a, b) VALUES (?, ?)', 'one', true), { changes: 1, lastInsertRowid: 1 });
  db.run('INSERT INTO x (a, b) VALUES (:a, :b)', { a: undefined, b: 1_700_000_000_000 });
  const row = db.get('SELECT * FROM x WHERE id = ?', 1);
  assert.deepEqual(row, { id: 1, a: 'one', b: 1 });
  assert.equal(Object.getPrototypeOf(row), Object.prototype);
  assert.deepEqual(db.all('SELECT a, b FROM x ORDER BY id'), [{ a: 'one', b: 1 }, { a: null, b: 1_700_000_000_000 }]);
  assert.equal(db.get('SELECT * FROM x WHERE id = 99'), undefined);
  assert.deepEqual(db.all('SELECT * FROM x WHERE id = 99'), []);
});

test('parameters that SQLite would silently misinterpret are errors', (t) => {
  const db = memoryDb(t);
  db.exec('CREATE TABLE x (a, b)');
  assert.throws(() => db.run('INSERT INTO x VALUES (?, ?)', 'only one'), /expects 2 parameter\(s\) but got 1/);
  assert.throws(() => db.run('INSERT INTO x VALUES (?, ?)', 1, 2, 3), /expects 2 parameter\(s\) but got 3/);
  assert.throws(() => db.get('SELECT ? AS a', NaN), /unsupported value type NaN/);
  assert.throws(() => db.run('INSERT INTO x VALUES (?, ?)', /** @type {any} */ (new Date()), 1), /value type Date/);
  assert.throws(() => db.run('INSERT INTO x VALUES (?, ?)', { a: 1 }, 1), /value type Object/);
  assert.throws(() => db.run('INSERT INTO x VALUES (?, ?)', /** @type {any} */ ([1, 2])), /got 1/);
  assert.throws(() => db.run('INSERT INTO x VALUES (:a, :b)', { a: 1, b: 2, c: 3 }), /c/);
  assert.deepEqual(db.all('SELECT * FROM x'), []);
  // Question marks that are not placeholders do not count.
  assert.deepEqual(db.get(`SELECT 'what?' AS "a?", ? AS b -- why?\n /* ? */`, 5), { 'a?': 'what?', b: 5 });
});

// Node.js 22.16 and 24.0 refuse numbered placeholders that are given by position ("column index out of range").
test('numbered placeholders take their value on every supported Node.js version', (t) => {
  const db = memoryDb(t);
  db.exec('CREATE TABLE x (a, b)');
  db.run('INSERT INTO x VALUES (?2, ?1)', 'first', true);
  db.run('INSERT INTO x VALUES (?1, ?1)', undefined);
  assert.deepEqual(db.all('SELECT a, b FROM x ORDER BY rowid'), [{ a: 1, b: 'first' }, { a: null, b: null }]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM x WHERE a = ?1 OR b = ?1', 'first')?.n, 1);
  assert.equal(db.get("SELECT '?7' AS a, ?1 AS b -- ?9", 5)?.b, 5, 'only real placeholders count');
  assert.throws(() => db.get('SELECT ?1 AS a, ?2 AS b', 1), /expects 2 parameter\(s\) but got 1/);
  assert.throws(() => db.get('SELECT ?1 AS a', 1, 2), /expects 1 parameter\(s\) but got 2/);
  assert.throws(() => db.get('SELECT ?1 AS a', NaN), /unsupported value type NaN/);
  assert.throws(() => db.get('SELECT ?1 AS a, ? AS b', 1, 2), /numbered placeholders.*other kinds/);
  assert.throws(() => db.get('SELECT ?1 AS a, :b AS b', { b: 2 }), /numbered placeholders.*other kinds/);
  assert.throws(() => db.get('SELECT ?1 AS a, ?3 AS b', 1, 2, 3), /\?2 is missing/);
});

test('values are bound, never interpolated', (t) => {
  const db = migratedDb(t);
  const evil = "'); DROP TABLE customers; --";
  db.run('INSERT INTO customers (name, created_at, updated_at) VALUES (?, 1, 1)', evil);
  assert.equal(db.get('SELECT name FROM customers')?.name, evil);
});

test('tx commits, rolls back on error and nests with savepoints', (t) => {
  const db = memoryDb(t);
  db.exec('CREATE TABLE x (a)');
  const count = () => db.get('SELECT COUNT(*) AS n FROM x')?.n;
  const insert = () => db.run('INSERT INTO x VALUES (1)');

  assert.equal(db.tx(() => { insert(); return 'result'; }), 'result');
  assert.equal(count(), 1);
  assert.throws(() => db.tx(() => { insert(); throw new Error('no'); }), /^Error: no$/);
  assert.equal(count(), 1);

  db.tx(() => {
    insert();
    assert.throws(() => db.tx(() => {
      insert();
      db.tx(insert);
      throw new Error('inner');
    }), /inner/);
    assert.equal(count(), 2, 'only the inner part is undone');
    db.tx(insert);
    assert.equal(db.inTransaction, true);
  });
  assert.equal(count(), 3);
  assert.equal(db.inTransaction, false);

  assert.throws(() => db.tx(() => { db.tx(insert); throw new Error('outer'); }), /outer/);
  assert.equal(count(), 3, 'an outer failure also undoes finished inner transactions');
});

test('tx refuses asynchronous functions and stays usable', async (t) => {
  const db = memoryDb(t);
  db.exec('CREATE TABLE x (a)');
  assert.throws(() => db.tx(async () => { db.run('INSERT INTO x VALUES (1)'); throw new Error('late'); }), /synchronous/);
  await new Promise((resolve) => setImmediate(resolve)); // an unhandled rejection would fail the test here
  assert.equal(db.get('SELECT COUNT(*) AS n FROM x')?.n, 0);
  db.tx(() => db.run('INSERT INTO x VALUES (1)'));
  assert.equal(db.get('SELECT COUNT(*) AS n FROM x')?.n, 1);
});

test('tx survives a failing COMMIT and a rollback done by SQLite itself', (t) => {
  const db = memoryDb(t);
  db.exec('CREATE TABLE p (id INTEGER PRIMARY KEY); '
    + 'CREATE TABLE c (p INTEGER REFERENCES p (id) DEFERRABLE INITIALLY DEFERRED); CREATE TABLE u (a UNIQUE)');
  assert.throws(() => db.tx(() => db.run('INSERT INTO c VALUES (9)')), /FOREIGN KEY/);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM c')?.n, 0);
  db.run('INSERT INTO u VALUES (1)');
  assert.throws(() => db.tx(() => db.run('INSERT OR ROLLBACK INTO u VALUES (1)')), /UNIQUE/);
  assert.equal(db.tx(() => 'ok'), 'ok');
});

test('file databases: WAL, foreign keys, created folder, private file, idempotent close', (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const file = path.join(dir, 'new folder', 'ünï', 'site.db');
  const db = openDb(file);
  assert.equal(db.get('PRAGMA journal_mode')?.journal_mode, 'wal');
  assert.equal(db.get('PRAGMA foreign_keys')?.foreign_keys, 1);
  assert.equal(db.get('PRAGMA busy_timeout')?.timeout, 5000);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  db.exec('CREATE TABLE x (a)');
  db.run('INSERT INTO x VALUES (?)', 'kept');
  const copy = path.join(dir, 'copy.db');
  db.run('VACUUM INTO ?', copy);
  db.close();
  db.close();
  assert.equal(db.isOpen, false);
  assert.throws(() => db.get('SELECT 1'), /database is closed/);
  assert.throws(() => db.tx(() => 1), /database is closed/);
  for (const f of [file, copy]) {
    const again = openDb(f);
    assert.equal(again.get('SELECT a FROM x')?.a, 'kept');
    again.close();
  }
});

test('a file that is not a database is reported with its path', (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const file = path.join(dir, 'site.db');
  fs.writeFileSync(file, 'this is certainly not an SQLite database file, just some text'.repeat(20));
  assert.throws(() => openDb(file), /Cannot open the database .*site\.db: file is not a database/);
  assert.equal(fs.readFileSync(file, 'utf8').slice(0, 7), 'this is', 'the file is left alone');
});

test('only the SQLite notice is hidden, other warnings still appear', () => {
  const script = `
    const { openDb } = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'src', 'db.js')).href)});
    openDb(':memory:').close();
    process.emitWarning('visible one');
    process.emitWarning('visible two', 'ExperimentalWarning');`;
  const { status, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', NODE_NO_WARNINGS: '' },
  });
  assert.equal(status, 0, stderr);
  assert.match(stderr, /visible one/);
  assert.match(stderr, /visible two/);
  assert.doesNotMatch(stderr, /sqlite/i);
});

test('migrations create every table of SPEC §3 and run once', (t) => {
  const db = memoryDb(t);
  assert.deepEqual(migrate(db), MIGRATIONS.map((m) => m.version));
  assert.deepEqual(migrate(db), []);
  assert.equal(schemaVersion(db), MIGRATIONS.at(-1)?.version);
  const tables = db.all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'kb_fts%' ORDER BY name").map((r) => r.name);
  assert.deepEqual(tables, [
    'admin_devices', 'admin_links', 'admin_sessions', 'admin_users', 'audit_log', 'conversations', 'customer_claims', 'customer_identities',
    'customer_links', 'customers',
    'event_log', 'interests', 'kb_articles',
    'messages', 'order_events', 'orders', 'page_views', 'settings', 'visitors', 'wa_messages',
  ]);
});

test('a failing migration leaves the last complete version; a newer database is refused', (t) => {
  const db = memoryDb(t);
  const steps = [
    { version: 1, name: 'one', sql: 'CREATE TABLE a (x)' },
    { version: 2, name: 'two', sql: 'CREATE TABLE b (x); CREATE TABLE a (x);' },
  ];
  assert.throws(() => migrate(db, steps), /migration 2 \(two\) failed: .*already exists/);
  assert.equal(schemaVersion(db), 1);
  assert.equal(db.get("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'b'")?.n, 0);
  assert.deepEqual(migrate(db, [steps[0], { ...steps[1], sql: 'CREATE TABLE b (x)' }]), [2]);
  assert.throws(() => migrate(db, [steps[0]]), /newer version/);
});

const NOW = 1_700_000_000_000;

/** @param {import('../src/db.js').Db} db one row in every table that others refer to */
function seed(db) {
  db.run("INSERT INTO customers (id, name, phone, email, created_at, updated_at) VALUES (1, 'Ann', '15550100', 'a@b.test', ?, ?)", NOW, NOW);
  db.run("INSERT INTO visitors (id, first_seen, last_seen, customer_id) VALUES ('v1', ?, ?, 1)", NOW, NOW);
  db.run("INSERT INTO page_views (visitor_id, path, ts) VALUES ('v1', '/', ?)", NOW);
  db.run("INSERT INTO conversations (id, channel, visitor_id, customer_id, created_at, updated_at) VALUES (1, 'web', 'v1', 1, ?, ?)", NOW, NOW);
  db.run("INSERT INTO messages (conversation_id, direction, sender, body, client_id, created_at) VALUES (1, 'in', 'visitor', 'hi', 'c1', ?)", NOW);
  db.run("INSERT INTO interests (id, customer_id, visitor_id, conversation_id, kind, source_channel, created_at, updated_at) "
    + "VALUES (1, 1, 'v1', 1, 'order', 'web_form', ?, ?)", NOW, NOW);
  db.run("INSERT INTO orders (id, code, customer_id, interest_id, title, currency, status, created_at, updated_at) "
    + "VALUES (1, 'ABCD2345', 1, 1, 'Table', 'USD', 'received', ?, ?)", NOW, NOW);
  db.run('UPDATE interests SET order_id = 1');
  db.run("INSERT INTO order_events (order_id, status, created_by, created_at) VALUES (1, 'received', 'system', ?)", NOW);
}

test('constraints reject invalid rows', (t) => {
  const db = migratedDb(t);
  seed(db);
  /** @type {[string, RegExp][]} */
  const bad = [
    ["INSERT INTO customers (phone, created_at, updated_at) VALUES ('15550100', 1, 1)", /UNIQUE/],
    ["INSERT INTO customers (phone, created_at, updated_at) VALUES ('+1555', 1, 1)", /CHECK/],
    ["INSERT INTO customers (phone, created_at, updated_at) VALUES ('', 1, 1)", /CHECK/],
    ["INSERT INTO customers (email, created_at, updated_at) VALUES ('A@b.test', 1, 1)", /CHECK/],
    ["INSERT INTO customers (wa_opt_in, created_at, updated_at) VALUES (2, 1, 1)", /CHECK/],
    ["INSERT INTO customers (created_at, updated_at) VALUES ('yesterday', 1)", /cannot store TEXT/],
    ["UPDATE conversations SET channel = 'sms'", /CHECK/], ["UPDATE conversations SET mode = 'robot'", /CHECK/],
    ["UPDATE conversations SET status = 'done'", /CHECK/], ["UPDATE conversations SET state = '{'", /CHECK/],
    ["UPDATE messages SET sender = 'nobody'", /CHECK/], ["UPDATE messages SET direction = 'up'", /CHECK/],
    ["INSERT INTO messages (conversation_id, direction, sender, body, client_id, created_at) VALUES (1, 'in', 'visitor', 'again', 'c1', 1)", /UNIQUE/],
    ["INSERT INTO messages (conversation_id, direction, sender, body, created_at) VALUES (99, 'in', 'visitor', 'x', 1)", /FOREIGN KEY/],
    ["UPDATE interests SET kind = 'gift'", /CHECK/], ["UPDATE interests SET status = 'maybe'", /CHECK/],
    ["UPDATE interests SET source_channel = 'fax'", /CHECK/], ['UPDATE interests SET quantity = 0', /CHECK/],
    ['UPDATE orders SET amount = -1', /CHECK/], ["UPDATE order_events SET created_by = 'guest'", /CHECK/],
    ["INSERT INTO orders (code, customer_id, title, currency, status, created_at, updated_at) VALUES ('ABCD2345', 1, 't', 'USD', 'x', 1, 1)", /UNIQUE/],
    ["INSERT INTO wa_messages (direction, body, purpose, created_at, updated_at) VALUES ('out', 'x', 'test', 1, 1)", /CHECK/],
    ["INSERT INTO wa_messages (direction, phone, body, purpose, created_at, updated_at) VALUES ('out', '1', 'x', 'spam', 1, 1)", /CHECK/],
    ["INSERT INTO wa_messages (direction, phone, body, purpose, status, created_at, updated_at) VALUES ('out', '1', 'x', 'test', 'lost', 1, 1)", /CHECK/],
    ["INSERT INTO settings VALUES ('a', 'not json', 1)", /CHECK/],
  ];
  for (const [sql, message] of bad) assert.throws(() => db.run(sql), message, sql);

  // Several customers without phone or e-mail, and several messages without a client id, are fine.
  db.run('INSERT INTO customers (created_at, updated_at) VALUES (1, 1), (1, 1)');
  db.run("INSERT INTO messages (conversation_id, direction, sender, body, created_at) VALUES (1, 'out', 'bot', 'a', 1), (1, 'out', 'bot', 'b', 1)");
  db.run("INSERT INTO wa_messages (direction, wa_user_id, body, purpose, created_at, updated_at) VALUES ('in', 'u1', 'x', 'inbound', 1, 1)");
});

test('isUniqueViolation recognises duplicates only', (t) => {
  const db = migratedDb(t);
  seed(db);
  /** @param {string} sql */
  const errorOf = (sql) => { try { db.run(sql); } catch (err) { return err; } };
  assert.equal(isUniqueViolation(errorOf("INSERT INTO customers (phone, created_at, updated_at) VALUES ('15550100', 1, 1)")), true);
  assert.equal(isUniqueViolation(errorOf('INSERT INTO customers (id, created_at, updated_at) VALUES (1, 1, 1)')), true);
  assert.equal(isUniqueViolation(errorOf("UPDATE conversations SET mode = 'x'")), false);
  assert.equal(isUniqueViolation(undefined), false);
});

test('deleting keeps business history', (t) => {
  const db = migratedDb(t);
  seed(db);
  assert.throws(() => db.run('DELETE FROM customers WHERE id = 1'), /FOREIGN KEY/);
  assert.throws(() => db.run('DELETE FROM orders WHERE id = 1'), /FOREIGN KEY/);
  assert.throws(() => db.run('DELETE FROM conversations WHERE id = 1'), /FOREIGN KEY/);
  db.run("DELETE FROM visitors WHERE id = 'v1'");
  assert.equal(db.get('SELECT COUNT(*) AS n FROM page_views')?.n, 0);
  assert.equal(db.get('SELECT visitor_id FROM conversations')?.visitor_id, null);
  assert.equal(db.get('SELECT visitor_id FROM interests')?.visitor_id, null);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM messages')?.n, 1);
});

test('the knowledge base index follows inserts, updates and deletes', (t) => {
  const db = migratedDb(t);
  /** @param {string} query */
  const search = (query) => db.all('SELECT rowid AS id FROM kb_fts WHERE kb_fts MATCH ? ORDER BY bm25(kb_fts)', query).map((r) => r.id);
  /** @param {string} q @param {string} a @param {string} tags */
  const add = (q, a, tags) => db.run(
    "INSERT INTO kb_articles (question, answer, tags, source, created_at, updated_at) VALUES (?, ?, ?, 'admin', 1, 1)", q, a, tags,
  ).lastInsertRowid;
  const tables = add('Do you make tables?', 'Yes, in oak.', 'möbel');
  const delivery = add('Delivery', 'We deliver in the city.', '');
  assert.deepEqual(search('table'), [tables], 'word forms match');
  assert.deepEqual(search('mobel'), [tables], 'accents do not matter');
  db.run("UPDATE kb_articles SET question = 'Chairs?', enabled = 0 WHERE id = ?", tables);
  assert.deepEqual(search('table'), []);
  assert.deepEqual(search('chair'), [tables]);
  db.run('DELETE FROM kb_articles WHERE id = ?', delivery);
  assert.deepEqual(search('delivery'), []);
  db.exec("INSERT INTO kb_fts (kb_fts, rank) VALUES ('integrity-check', 1)"); // throws when index and table differ
});
