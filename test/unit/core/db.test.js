import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { migrate, openDatabase, openDb } from '../../../src/core/db.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { MIGRATIONS } from '../../../src/core/schema.js';
import { createTestDb, createTestDbFile } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

const DB_MODULE = new URL('../../../src/core/db.js', import.meta.url).href;
const run = promisify(execFile);

/** Run an ES module snippet in a fresh Node process. */
function runScript(source, args = []) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS; // e.g. --no-warnings would make the warning test meaningless
  delete env.NODE_NO_WARNINGS;
  return run(process.execPath, ['--input-type=module', '-e', source, ...args], { env, timeout: 30_000 });
}

/** In-memory database with one small table, closed when the test ends. */
function memoryDb(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE item (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, n INTEGER)');
  return db;
}

const names = (db) => db.all('SELECT name FROM item ORDER BY id').map((row) => row.name);
const insert = (db, name) => db.run('INSERT INTO item (name) VALUES (?)', [name]);

test('only the SQLite experimental warning is suppressed', async () => {
  const { stderr, stdout } = await runScript(`
    const listeners = process.listenerCount('warning');
    const original = process.emitWarning;
    const { openDb } = await import(${JSON.stringify(DB_MODULE)});
    process.emitWarning('before opening', 'ExperimentalWarning');
    openDb(':memory:').close();
    openDb(':memory:').close();
    process.emitWarning('SQLite is an experimental feature, said someone else', 'ExperimentalWarning');
    process.emitWarning('custom warning', { type: 'CustomType', code: 'X1' });
    process.emitWarning(new Error('error object warning'));
    console.log(process.emitWarning === original, process.listenerCount('warning') === listeners);
  `);
  assert.equal(stdout.trim(), 'true true');
  assert.doesNotMatch(stderr, /might change at any time/);
  assert.match(stderr, /ExperimentalWarning: before opening/);
  assert.match(stderr, /said someone else/, 'the filter is gone once the module is loaded');
  assert.match(stderr, /\[X1\] CustomType: custom warning/);
  assert.match(stderr, /error object warning/);
});

test('opening a database prints nothing to stderr', async () => {
  const { stderr } = await runScript(`
    const { openDatabase } = await import(${JSON.stringify(DB_MODULE)});
    openDatabase(':memory:').close();
  `);
  assert.equal(stderr, '');
});

test('a Node without SQLite gets an actionable error', async () => {
  const source = `
    const { openDb } = await import(${JSON.stringify(DB_MODULE)});
    try { openDb(':memory:'); } catch (err) { console.log(err.code, err.message); }
  `;
  const { stdout } = await run(process.execPath, [
    '--no-experimental-sqlite',
    '--input-type=module',
    '-e',
    source,
  ]);
  assert.match(stdout, /^E_CONFIG .*22\.16/);
});

test('file databases: parent directory is created and pragmas are applied', (t) => {
  const file = path.join(useTempDir(t), 'a b', 'ünï', 'x.db');
  const db = openDb(file);
  try {
    assert.equal(db.file, file);
    assert.equal(db.get('PRAGMA journal_mode').journal_mode, 'wal');
    assert.equal(db.get('PRAGMA foreign_keys').foreign_keys, 1);
    assert.equal(db.get('PRAGMA busy_timeout').timeout, 5000);
    assert.equal(db.get('PRAGMA synchronous').synchronous, 1);
    assert.ok(fs.existsSync(file));
  } finally {
    db.close();
  }
});

test('in-memory databases are private and get the same pragmas', (t) => {
  const a = memoryDb(t);
  const b = openDb(':memory:');
  t.after(() => b.close());
  assert.equal(a.file, ':memory:');
  assert.equal(a.get('PRAGMA foreign_keys').foreign_keys, 1);
  assert.throws(() => b.all('SELECT * FROM item'), /no such table: item/);
  assert.ok(!fs.existsSync(path.resolve(':memory:')));
});

test('a relative file is resolved, so a later chdir cannot change what db.file means', (t) => {
  const file = path.join(useTempDir(t), 'rel.db');
  const db = openDb(path.relative(process.cwd(), file));
  db.close();
  assert.equal(db.file, file);
});

test('open failures say which file and why', (t) => {
  const dir = useTempDir(t);
  const garbage = path.join(dir, 'garbage.db');
  fs.writeFileSync(garbage, 'this is not a database file at all\n'.repeat(100));
  assert.throws(
    () => openDb(garbage),
    (err) => err.code === 'E_DB_OPEN' && err.message.includes(garbage) && /not a database/.test(err.message),
  );
  assert.throws(() => openDb(dir), { code: 'E_DB_OPEN' }); // a directory
  assert.throws(() => openDb(path.join(garbage, 'below-a-file.db')), { code: 'E_DB_OPEN' });
  assert.throws(() => openDb(''), { code: 'E_VALIDATION' });
  assert.throws(() => openDb(/** @type {any} */ (undefined)), { code: 'E_VALIDATION' });
});

test('run() reports plain numbers', (t) => {
  const db = memoryDb(t);
  assert.deepStrictEqual(insert(db, 'a'), { changes: 1, lastInsertRowid: 1 });
  insert(db, 'b');
  assert.equal(db.run('UPDATE item SET n = 1').changes, 2);
  assert.equal(db.run('DELETE FROM item WHERE id = 99').changes, 0);
});

test('rows are ordinary objects; a missing row is undefined', (t) => {
  const db = memoryDb(t);
  db.run('INSERT INTO item (name, n) VALUES (?, ?)', ['a', 7]);
  assert.deepStrictEqual(db.get('SELECT * FROM item'), { id: 1, name: 'a', n: 7 });
  assert.deepStrictEqual(db.all('SELECT * FROM item'), [{ id: 1, name: 'a', n: 7 }]);
  assert.equal(Object.getPrototypeOf(db.all('SELECT * FROM item')[0]), Object.prototype);
  assert.equal(db.get('SELECT * FROM item WHERE id = 2'), undefined);
  assert.deepStrictEqual(db.all('SELECT * FROM item WHERE id = 2'), []);
});

test('value types round-trip', (t) => {
  const db = memoryDb(t);
  const blob = new Uint8Array([0, 1, 255]);
  const text = 'ünï 🚀 \'"; DROP TABLE item;--\r\n';
  const row = db.get('SELECT ? AS b, ? AS t, ? AS r, ? AS nul, ? AS big, ? AS buf', [
    blob,
    text,
    1.5,
    null,
    9007199254740991n,
    Buffer.from('hi'),
  ]);
  assert.deepStrictEqual(row, {
    b: blob,
    t: text,
    r: 1.5,
    nul: null,
    big: 9007199254740991,
    buf: new Uint8Array([104, 105]),
  });
});

test('named parameters use bare names with every placeholder prefix', (t) => {
  const db = memoryDb(t);
  assert.deepStrictEqual(db.get('SELECT :a AS a, $b AS b, @c AS c, :a AS again', { a: 1, b: 2, c: 3 }), {
    a: 1,
    b: 2,
    c: 3,
    again: 1,
  });
  assert.deepStrictEqual(db.get('SELECT :a AS a', { ':a': 1 }), { a: 1 });
  assert.throws(() => db.get('SELECT :a AS a', { a: 1, typo: 2 }), /typo/);
  assert.throws(() => db.get('SELECT :a AS x, $a AS y', { a: 1 }), /conflicting names/);
});

test('bindings do not leak from one use of a cached statement to the next', (t) => {
  const db = memoryDb(t);
  const sql = 'SELECT :a AS a, :b AS b';
  assert.deepStrictEqual(db.get(sql, { a: 1, b: 2 }), { a: 1, b: 2 });
  assert.deepStrictEqual(db.get(sql, { a: 3 }), { a: 3, b: null }, 'documented: missing values are NULL');
});

test('values SQLite cannot store are rejected instead of stored as something else', (t) => {
  const db = memoryDb(t);
  const sql = 'INSERT INTO item (n, name) VALUES (?, ?)';
  for (const bad of [{}, { n: 1 }, new Date(0), undefined, true, () => 1]) {
    assert.throws(() => db.run(sql, /** @type {any} */ ([bad, 'x'])), `accepted ${String(bad)} first`);
    assert.throws(() => db.run(sql, /** @type {any} */ ([1, bad])), `accepted ${String(bad)} second`);
  }
  assert.throws(() => db.run(sql, [1, 'x', 'extra']));
  assert.deepStrictEqual(names(db), []);
});

test('SQLite errors keep their message and code', (t) => {
  const db = memoryDb(t);
  insert(db, 'a');
  assert.throws(() => insert(db, 'a'), { code: 'ERR_SQLITE_ERROR', message: 'UNIQUE constraint failed: item.name' });
  assert.throws(() => insert(db, null), /NOT NULL constraint failed: item\.name/);
  assert.throws(() => db.exec('SELEC 1'), /syntax error/);
  insert(db, 'b'); // the cached statement still works after failing
  assert.deepStrictEqual(names(db), ['a', 'b']);
});

test('the statement cache survives many distinct statements and schema changes', (t) => {
  const db = memoryDb(t);
  insert(db, 'a');
  const star = 'SELECT * FROM item';
  assert.deepStrictEqual(db.get(star), { id: 1, name: 'a', n: null });
  db.exec("ALTER TABLE item ADD COLUMN extra TEXT DEFAULT 'e'");
  assert.deepStrictEqual(db.get(star), { id: 1, name: 'a', n: null, extra: 'e' });
  for (let i = 0; i < 1000; i++) assert.equal(db.get(`SELECT ${i} AS v`).v, i);
  assert.equal(db.get(star).name, 'a');
});

test('tx commits and returns the callback value; a throw rolls back and propagates untouched', (t) => {
  const db = memoryDb(t);
  assert.equal(
    db.tx(() => {
      insert(db, 'a');
      return 'value';
    }),
    'value',
  );
  const boom = new Error('boom');
  assert.throws(
    () =>
      db.tx(() => {
        insert(db, 'b');
        throw boom;
      }),
    (err) => err === boom,
  );
  assert.deepStrictEqual(names(db), ['a']);
  db.tx(() => insert(db, 'c'));
  assert.deepStrictEqual(names(db), ['a', 'c']);
});

test('nested tx: an inner failure undoes only the inner work, an outer failure undoes everything', (t) => {
  const db = memoryDb(t);
  db.tx(() => {
    insert(db, 'outer');
    assert.throws(() =>
      db.tx(() => {
        insert(db, 'inner-bad');
        db.tx(() => insert(db, 'innermost'));
        throw new Error('inner');
      }),
    );
    db.tx(() => insert(db, 'inner-good'));
  });
  assert.deepStrictEqual(names(db), ['outer', 'inner-good']);
  assert.throws(() =>
    db.tx(() => {
      db.tx(() => insert(db, 'released'));
      throw new Error('outer');
    }),
  );
  assert.deepStrictEqual(names(db), ['outer', 'inner-good']);
});

test('tx refuses async callbacks, rolls back, and does not leave an unhandled rejection', async (t) => {
  const db = memoryDb(t);
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  assert.throws(
    () =>
      db.tx(async () => {
        insert(db, 'a');
        await null;
        throw new Error('late');
      }),
    { name: 'ForgeError', code: 'E_DB_ASYNC_TX' },
  );
  db.tx(() => {
    insert(db, 'kept');
    assert.throws(
      () =>
        db.tx(() => {
          insert(db, 'nested');
          return { then() {} };
        }),
      { code: 'E_DB_ASYNC_TX' },
    );
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(names(db), ['kept']);
  assert.deepStrictEqual(unhandled, []);
});

test('a COMMIT that fails (deferred constraint) rolls back and leaves the connection usable', (t) => {
  const db = memoryDb(t);
  db.exec('CREATE TABLE child (id INTEGER REFERENCES item (id) DEFERRABLE INITIALLY DEFERRED)');
  assert.throws(() => db.tx(() => db.run('INSERT INTO child VALUES (42)')), /FOREIGN KEY constraint failed/);
  assert.equal(db.get('SELECT count(*) AS n FROM child').n, 0);
  db.tx(() => insert(db, 'fine'));
  assert.deepStrictEqual(names(db), ['fine']);
});

test('when SQLite aborts the whole transaction, swallowing the error cannot cause stray writes', (t) => {
  const db = memoryDb(t);
  insert(db, 'taken');
  const abort = () => db.run("INSERT OR ROLLBACK INTO item (name) VALUES ('taken')");
  assert.throws(
    () =>
      db.tx(() => {
        insert(db, 'before');
        assert.throws(abort, /UNIQUE/);
        insert(db, 'after');
      }),
    { code: 'E_DB_TX_ABORTED' },
  );
  assert.throws(
    () =>
      db.tx(() => {
        assert.throws(() => db.tx(abort), /UNIQUE/);
        // Swallowed inside, nothing else attempted: committing must still fail.
      }),
    { code: 'E_DB_TX_ABORTED' },
  );
  assert.deepStrictEqual(names(db), ['taken']);
  db.tx(() => insert(db, 'recovered'));
  assert.deepStrictEqual(names(db), ['taken', 'recovered']);
});

test('close is idempotent and later use fails clearly', () => {
  const db = openDb(':memory:');
  db.get('SELECT 1 AS x');
  db.close();
  db.close();
  for (const use of [() => db.get('SELECT 1 AS x'), () => db.exec('SELECT 1'), () => db.tx(() => 1)]) {
    assert.throws(use, { code: 'E_DB_CLOSED' });
  }
});

test('committed data is visible to a second connection and survives reopening', (t) => {
  const dir = useTempDir(t);
  const a = createTestDbFile(dir);
  const b = createTestDbFile(dir);
  const put = "INSERT INTO settings VALUES ('k', '1', 0)";
  a.tx(() => {
    a.run(put);
    assert.equal(b.get('SELECT count(*) AS n FROM settings').n, 0, 'uncommitted work is invisible');
  });
  assert.equal(b.get('SELECT count(*) AS n FROM settings').n, 1);
  a.close();
  b.close();
  const c = createTestDbFile(dir);
  assert.equal(c.get('SELECT value FROM settings').value, '1');
  c.close();
});

/* ───────────── migrations ───────────── */

const M1 = { version: 1, name: 'one', sql: 'CREATE TABLE one (a); INSERT INTO one VALUES (1);' };
const M2 = { version: 2, name: 'two', sql: 'CREATE TABLE two (a);' };
const M3 = { version: 3, name: 'three', sql: 'ALTER TABLE two ADD COLUMN b;' };

const history = (db) => db.all('SELECT * FROM schema_migrations ORDER BY version');

function emptyDb(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  return db;
}

test('migrate applies pending versions in ascending order and records them', (t) => {
  const db = emptyDb(t);
  const clock = createFakeClock(111);
  assert.deepStrictEqual(migrate(db, [M2, M1], clock), [1, 2]);
  clock.set(222);
  assert.deepStrictEqual(migrate(db, [M3, M1, M2], clock), [3]);
  assert.deepStrictEqual(migrate(db, [M1, M2, M3], clock), []);
  assert.deepStrictEqual(history(db), [
    { version: 1, name: 'one', applied_at: 111 },
    { version: 2, name: 'two', applied_at: 111 },
    { version: 3, name: 'three', applied_at: 222 },
  ]);
  assert.equal(db.get('SELECT count(*) AS n FROM one').n, 1);
});

test('a failing migration is rolled back as a whole, earlier ones stay, and a fixed one can be applied', (t) => {
  const db = emptyDb(t);
  const broken = { version: 2, name: 'broken', sql: 'CREATE TABLE half (a); INSERT INTO nowhere VALUES (1);' };
  assert.throws(
    () => migrate(db, [M1, broken]),
    (err) => err.code === 'E_DB_MIGRATION' && /2 \("broken"\).*no such table: nowhere/.test(err.message),
  );
  assert.deepStrictEqual(history(db).map((row) => row.version), [1]);
  assert.throws(() => db.all('SELECT * FROM half'), /no such table: half/);
  assert.deepStrictEqual(migrate(db, [M1, M2]), [2]);
});

test('migrate refuses a database from a newer version and leaves it alone', (t) => {
  const db = emptyDb(t);
  migrate(db, [M1, M2]);
  assert.throws(() => migrate(db, [M1]), { code: 'E_CONFIG', message: /newer AutoForge/ });
  assert.equal(history(db).length, 2);
});

test('migrate refuses gaps and duplicates, in the code and in the database', (t) => {
  const db = emptyDb(t);
  assert.throws(() => migrate(db, [M1, M3]), { code: 'E_CONFIG' });
  assert.throws(() => migrate(db, [M2]), { code: 'E_CONFIG' });
  assert.throws(() => migrate(db, [M1, { ...M2, version: 1 }]), { code: 'E_CONFIG' });
  migrate(db, [M1, M2, M3]);
  db.run('DELETE FROM schema_migrations WHERE version = 2');
  assert.throws(() => migrate(db, [M1, M2, M3]), { code: 'E_CONFIG', message: /inconsistent.*1, 3/ });
});

test('the real schema applies cleanly and re-running it is a no-op', (t) => {
  const db = createTestDb(createFakeClock(5));
  t.after(() => db.close());
  assert.deepStrictEqual(history(db).map((row) => row.version), MIGRATIONS.map((m) => m.version));
  assert.equal(history(db)[0].applied_at, 5);
  assert.deepStrictEqual(migrate(db, MIGRATIONS), []);
  const tables = db.all("SELECT name FROM sqlite_schema WHERE type = 'table'").map((row) => row.name);
  for (const table of ['settings', 'secrets', 'llm_calls', 'runs', 'run_steps', 'human_tasks', 'projects', 'backlog',
    'workflows', 'trigger_state', 'capabilities', 'kb_sources', 'kb_chunks', 'kb_fts', 'kb_notes']) {
    assert.ok(tables.includes(table), table);
  }
});

test('foreign keys cascade in the real schema', (t) => {
  const db = createTestDb();
  t.after(() => db.close());
  db.run("INSERT INTO runs (id, kind, title, status, created_at, updated_at) VALUES ('r', 'k', 't', 'queued', 0, 0)");
  db.run("INSERT INTO run_steps (run_id, key, status, started_at) VALUES ('r', 's', 'done', 0)");
  assert.throws(
    () => db.run("INSERT INTO run_steps (run_id, key, status, started_at) VALUES ('nope', 's', 'done', 0)"),
    /FOREIGN KEY constraint failed/,
  );
  db.run("DELETE FROM runs WHERE id = 'r'");
  assert.equal(db.get('SELECT count(*) AS n FROM run_steps').n, 0);
});

test('full-text search works: stemming, ranking, unindexed columns', (t) => {
  const db = createTestDb();
  t.after(() => db.close());
  const add = 'INSERT INTO kb_fts (rowid, title, text, source_id, collection) VALUES (?, ?, ?, ?, ?)';
  db.run(add, [1, 'Cooking', 'Slowly braising vegetables', 'src_a', 'general']);
  db.run(add, [2, 'Testing servers', 'How to run tests against an HTTP server', 'src_b', 'general']);
  const hits = db.all(
    'SELECT rowid, source_id, bm25(kb_fts, 5.0, 1.0) AS score FROM kb_fts WHERE kb_fts MATCH ? ORDER BY score',
    ['"test"'],
  );
  assert.deepStrictEqual(hits.map((hit) => [hit.rowid, hit.source_id]), [[2, 'src_b']]);
  assert.equal(db.all('SELECT rowid FROM kb_fts WHERE kb_fts MATCH ?', ['src_b']).length, 0);
  db.run('DELETE FROM kb_fts WHERE rowid = 2');
  assert.equal(db.all('SELECT rowid FROM kb_fts WHERE kb_fts MATCH ?', ['test']).length, 0);
});

test('openDatabase closes the file when migration fails', (t) => {
  const file = path.join(useTempDir(t), 'newer.db');
  const db = openDatabase(file);
  db.run("INSERT INTO schema_migrations VALUES (?, 'future', 0)", [MIGRATIONS.length + 1]);
  db.close();
  assert.throws(() => openDatabase(file), { code: 'E_CONFIG' });
  // SQLite removes the WAL files when the last connection closes, so leftovers would mean a leaked handle.
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ['newer.db']);
});

test('several processes can create and write the same new database at once', async (t) => {
  const file = path.join(useTempDir(t), 'shared', 'race.db');
  const source = `
    const { openDatabase } = await import(${JSON.stringify(DB_MODULE)});
    const db = openDatabase(process.argv[1]);
    for (let i = 0; i < 50; i++) {
      db.tx(() => {
        const n = db.get("SELECT value FROM settings WHERE key = 'n'")?.value ?? '0';
        db.run("INSERT INTO settings VALUES ('n', ?, 0) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
          [String(Number(n) + 1)]);
      });
    }
    db.close();
  `;
  await Promise.all(Array.from({ length: 6 }, () => runScript(source, [file])));
  const db = openDatabase(file);
  try {
    assert.equal(db.get("SELECT value FROM settings WHERE key = 'n'").value, '300');
    assert.equal(history(db).length, MIGRATIONS.length);
  } finally {
    db.close();
  }
});

test('the database files are private, new ones and existing ones', { skip: process.platform === 'win32' }, (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'x.db');
  const modes = () => fs.readdirSync(dir).map((name) => [name, (fs.statSync(path.join(dir, name)).mode & 0o777).toString(8)]);
  const db = openDb(file);
  db.exec('CREATE TABLE t (a); INSERT INTO t VALUES (1);');
  assert.deepEqual(modes(), [['x.db', '600'], ['x.db-shm', '600'], ['x.db-wal', '600']]);
  for (const [name] of modes()) fs.chmodSync(path.join(dir, name), 0o644);
  const second = openDb(file);
  assert.deepEqual(modes().map(([, mode]) => mode), ['600', '600', '600']);
  assert.equal(second.get('SELECT a FROM t')?.a, 1);
  second.close();
  db.close();
});

test('switching to WAL is tried again while another process is doing the same', (t) => {
  // SQLite only answers like this in a race of several processes, so the answer is played back here.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const { exec } = DatabaseSync.prototype;
  let failures = 2;
  let errcode = 5;
  t.mock.method(DatabaseSync.prototype, 'exec', /** @this {any} */ function busy(sql) {
    if (sql.includes('journal_mode') && failures-- > 0) {
      throw Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode });
    }
    return exec.call(this, sql);
  });
  const dir = useTempDir(t);
  const db = openDb(path.join(dir, 'busy.db'));
  assert.equal(db.get('PRAGMA journal_mode')?.journal_mode, 'wal');
  db.close();
  failures = 1;
  errcode = 10; // an I/O error does not go away by waiting
  assert.throws(() => openDb(path.join(dir, 'broken.db')), { code: 'E_DB_OPEN' });
});

test('version 3 keeps the backlog that is there, and a roadmap holds an item only once', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  migrate(db, MIGRATIONS.filter((m) => m.version < 3));
  const add = (id, more = '') => db.run(
    `INSERT INTO backlog (id, title, kind, input, status, priority, created_at, updated_at${more ? ', roadmap, item_key' : ''})
     VALUES (?, 'An old wish', 'build', '{}', 'pending', 0, 1, 1${more})`, [id]);
  add('old');
  migrate(db, MIGRATIONS);
  const old = db.get('SELECT * FROM backlog WHERE id = ?', ['old']);
  assert.deepEqual(
    [old.title, old.roadmap, old.item_key, old.attempts, old.max_attempts, old.not_before],
    ['An old wish', null, null, 0, 1, null],
  );
  add('old2'); // items of no roadmap never collide
  add('one', ", 'deep-research', 'wikipedia-search'");
  assert.throws(() => add('two', ", 'deep-research', 'wikipedia-search'"), /UNIQUE/);
  assert.equal(db.get('SELECT count(*) AS n FROM research_sources').n, 0);
});
