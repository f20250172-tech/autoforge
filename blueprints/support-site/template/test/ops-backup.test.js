// @ts-check
/** scripts/backup.js: online backups, their rotation, and restoring one. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { backupDatabase, backupStamp, isBackupDue, listBackups } from '../scripts/backup.js';
import { openDb } from '../src/db.js';
import { migrate } from '../src/schema.js';
import { removeDir, startTestApp, tempDir } from './helpers.js';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'backup.js');
const run = promisify(execFile);

/** A data folder with an open database, as if the site were running. @param {import('node:test').TestContext} t */
function openSite(t) {
  const dataDir = tempDir();
  const db = openDb(path.join(dataDir, 'site.db'));
  migrate(db);
  t.after(() => {
    db.close();
    removeDir(dataDir);
  });
  /** @param {string} name */
  const addCustomer = (name) => db.run(
    "INSERT INTO customers (name, source, created_at, updated_at) VALUES (?, 'admin', 1, 1)", name);
  return { dataDir, db, addCustomer };
}

/** Rows per table. @param {import('../src/db.js').Db} db */
function countRows(db) {
  const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
  return Object.fromEntries(tables.map(({ name }) => [name, db.get(`SELECT COUNT(*) AS n FROM "${name}"`)?.n]));
}

test('a backup of the running site has the same rows and stands on its own', async (t) => {
  const site = await startTestApp();
  t.after(site.close);
  const form = { name: 'Anna Example', phone: '+1 202 555 0143', kind: 'order', offeringKey: 'table', consent: true };
  assert.equal((await site.request('POST', '/api/interest', { body: form })).status, 200);
  await site.app.jobs.runNow('whatsapp.outbox');

  const { file, name, size, removed } = await backupDatabase({ dataDir: site.dataDir });
  assert.equal(path.dirname(file), path.join(site.dataDir, 'backups'));
  assert.match(name, /^site-\d{8}-\d{6}\.db$/);
  assert.deepEqual(removed, []);
  assert.equal(size, fs.statSync(file).size);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [name], 'nothing else is left behind');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  // Restored under the name of the database, without any of the files next to it.
  const restored = tempDir();
  t.after(() => removeDir(restored));
  fs.copyFileSync(file, path.join(restored, 'site.db'));
  const copy = openDb(path.join(restored, 'site.db'));
  try {
    assert.deepEqual(countRows(copy), countRows(site.app.db));
    assert.equal(copy.get('SELECT name FROM customers')?.name, 'Anna Example');
    assert.equal(Object.values(copy.get('PRAGMA integrity_check') ?? {})[0], 'ok');
  } finally {
    copy.close();
  }
});

test('changes that are still in the write-ahead log are part of the backup, uncommitted ones are not', async (t) => {
  const { dataDir, db, addCustomer } = openSite(t);
  addCustomer('committed');
  assert.ok(fs.statSync(path.join(dataDir, 'site.db-wal')).size > 0);
  db.exec('BEGIN');
  addCustomer('unfinished');
  const { file } = await backupDatabase({ dataDir });
  db.exec('ROLLBACK');
  const copy = openDb(file);
  try {
    assert.deepEqual(copy.all('SELECT name FROM customers').map(({ name }) => name), ['committed']);
  } finally {
    copy.close();
  }
});

test('writing goes on while a backup runs', async (t) => {
  const { dataDir, db, addCustomer } = openSite(t);
  db.tx(() => {
    for (let i = 0; i < 5000; i++) addCustomer(`customer ${i} ${'x'.repeat(200)}`);
  });
  const backup = backupDatabase({ dataDir });
  let extra = 0;
  const writer = setInterval(() => {
    addCustomer('during');
    extra++;
  }, 1);
  const { file } = await backup.finally(() => clearInterval(writer));
  const copy = openDb(file);
  try {
    const count = Number(copy.get('SELECT COUNT(*) AS n FROM customers')?.n);
    assert.ok(count >= 5000 && count <= 5000 + extra, `${count} rows`);
  } finally {
    copy.close();
  }
});

test('only the newest backups stay, and other files in the folder are left alone', async (t) => {
  const { dataDir } = openSite(t);
  const dir = path.join(dataDir, 'backups');
  const day = 24 * 60 * 60 * 1000;
  const start = new Date(2026, 0, 28, 3, 4, 5).getTime();
  /** @type {string[]} */
  const names = [];
  for (let i = 0; i < 9; i++) names.push((await backupDatabase({ dataDir, now: start + i * day })).name);
  assert.equal(names[0], 'site-20260128-030405.db');
  assert.deepEqual(listBackups(dir), names.slice(-7).reverse());

  for (const other of ['site-old.db', 'notes.txt', 'site-20200101-000000.db.zip']) fs.writeFileSync(path.join(dir, other), '');
  // Written by "Back up now" with dashes in the date: it counts, and it is the oldest one.
  fs.writeFileSync(path.join(dir, 'site-2020-01-01-000000.db'), '');
  const { name, removed } = await backupDatabase({ dataDir, keep: 2, now: () => start + 20 * day });
  assert.equal(removed.length, 7);
  assert.ok(removed.includes('site-2020-01-01-000000.db'));
  assert.deepEqual(listBackups(dir), [name, names[8]]);
  assert.ok(fs.existsSync(path.join(dir, 'site-old.db')) && fs.existsSync(path.join(dir, 'notes.txt')));
});

test('two backups in one second do not overwrite each other; a clock set back never deletes the new one', async (t) => {
  const { dataDir } = openSite(t);
  const now = new Date(2026, 5, 1, 12, 0, 0).getTime();
  const [a, b] = await Promise.all([backupDatabase({ dataDir, now }), backupDatabase({ dataDir, now })]);
  assert.notEqual(a.file, b.file);
  assert.deepEqual(listBackups(path.join(dataDir, 'backups')),
    [`site-${backupStamp(now)}-2.db`, `site-${backupStamp(now)}.db`]);
  const earlier = await backupDatabase({ dataDir, keep: 1, now: new Date(2020, 0, 1).getTime() });
  assert.deepEqual(listBackups(path.join(dataDir, 'backups')), [earlier.name]);
});

test('a backup that fails says so and deletes nothing', async (t) => {
  const { dataDir } = openSite(t);
  const good = await backupDatabase({ dataDir, now: 0 });
  await assert.rejects(backupDatabase({ dataDir, keep: 0 }), /at least 1/);

  const empty = tempDir();
  t.after(() => removeDir(empty));
  await assert.rejects(backupDatabase({ dataDir: empty }), /There is no database/);
  assert.deepEqual(fs.readdirSync(empty), [], 'no empty database is created');
  fs.writeFileSync(path.join(empty, 'site.db'), 'this is not a database, but it is long enough to look at'.repeat(50));
  await assert.rejects(backupDatabase({ dataDir: empty }), /The backup failed/);
  assert.deepEqual(fs.readdirSync(path.join(empty, 'backups')), []);

  assert.deepEqual(listBackups(path.join(dataDir, 'backups')), [good.name]);
});

test('the command prints the path of the backup, without warnings', async (t) => {
  const { dataDir } = openSite(t);
  const env = { ...process.env, DATA_DIR: dataDir };
  const { stdout, stderr } = await run(process.execPath, [SCRIPT], { env });
  const [file] = stdout.split(/\r?\n/);
  assert.ok(fs.existsSync(file), stdout);
  assert.equal(stderr, '');
  await assert.rejects(run(process.execPath, [SCRIPT, '--keep', 'x'], { env }),
    (/** @type {any} */ err) => err.code === 1 && /at least 1/.test(err.stderr) && !/\n\s+at /.test(err.stderr));
});

test('the daily job writes one backup a day, also after the computer was off, and none for a site in memory', async (t) => {
  const site = await startTestApp({ clock: Date.UTC(2027, 0, 10, 9, 0, 0) });
  t.after(site.close);
  const dir = path.join(site.dataDir, 'backups');
  assert.ok(site.app.jobs.names().includes('backup.daily'));
  assert.equal(isBackupDue(site.dataDir, site.clock.now(), 24 * 60 * 60 * 1000), true, 'no backup yet');

  const first = await site.app.jobs.runNow('backup.daily');
  assert.equal(first.ok, true);
  assert.deepEqual(listBackups(dir), [first.ok ? first.value : '']);
  assert.match(listBackups(dir)[0], /^site-\d{8}-\d{6}\.db$/);

  // Hourly checks during the same day change nothing.
  site.clock.advance(23 * 60 * 60 * 1000);
  assert.deepEqual(await site.app.jobs.runNow('backup.daily'), { ok: true, value: 'recent backup exists' });
  assert.equal(listBackups(dir).length, 1);

  // Switched off for three days: the first check afterwards makes the missing backup, and only one.
  site.clock.advance(3 * 24 * 60 * 60 * 1000);
  const later = await site.app.jobs.runNow('backup.daily');
  assert.equal(later.ok, true);
  assert.equal(listBackups(dir).length, 2);
  assert.deepEqual(await site.app.jobs.runNow('backup.daily'), { ok: true, value: 'recent backup exists' });
  assert.equal(site.errors().length, 0);

  const copy = openDb(path.join(dir, listBackups(dir)[0]));
  t.after(() => copy.close());
  assert.ok(Number(copy.get('SELECT COUNT(*) AS n FROM admin_users')?.n) >= 1, 'the backup opens and holds the data');
});
