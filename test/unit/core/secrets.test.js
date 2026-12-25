import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { inspect, promisify } from 'node:util';
import { createFakeClock } from '../../../src/core/clock.js';
import { openDatabase } from '../../../src/core/db.js';
import { createSecretStore } from '../../../src/core/secrets.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

const VALUE = 'sk-live-abcdefghijklmnop-a1b2';

function setup(t) {
  const dir = useTempDir(t);
  const keyFile = path.join(dir, 'home', 'secret.key');
  const clock = createFakeClock(1000);
  const db = createTestDb(clock);
  t.after(() => db.close());
  return { dir, keyFile, clock, db, secrets: createSecretStore(db, keyFile, clock) };
}

/** Assert that `fn` throws an actionable ConfigError that reveals nothing about the value. */
function assertConfigError(fn, pattern) {
  assert.throws(fn, (err) => {
    assert.equal(err.code, 'E_CONFIG');
    assert.match(err.message, pattern);
    const everything = `${inspect(err, { depth: 10 })}${JSON.stringify(err)}`;
    assert.ok(!everything.includes(VALUE) && !everything.includes('a1b2'), 'the error leaks the secret');
    return true;
  });
}

test('set, get, overwrite and delete', (t) => {
  const { clock, secrets } = setup(t);
  assert.equal(secrets.get('a'), undefined);
  assert.equal(secrets.has('a'), false);
  assert.equal(secrets.hint('a'), undefined);
  assert.deepStrictEqual(secrets.list(), []);

  secrets.set('b', 'ünïcode 🚀 value\n');
  clock.advance(1);
  secrets.set('a', VALUE);
  assert.equal(secrets.get('a'), VALUE);
  assert.equal(secrets.get('b'), 'ünïcode 🚀 value\n');
  assert.equal(secrets.has('a'), true);
  assert.equal(secrets.hint('a'), '••••a1b2');
  assert.deepStrictEqual(secrets.list(), [
    { name: 'a', hint: '••••a1b2', updatedAt: 1001 },
    { name: 'b', hint: '••••lue\n', updatedAt: 1000 },
  ]);

  clock.advance(1);
  secrets.set('a', 'short');
  assert.equal(secrets.get('a'), 'short');
  assert.equal(secrets.hint('a'), '••••', 'short secrets show nothing');
  assert.equal(secrets.list()[0].updatedAt, 1002);
  secrets.delete('a');
  secrets.delete('a');
  assert.equal(secrets.has('a'), false);
  assert.equal(secrets.get('a'), undefined);
});

test('the database never contains the value, and equal values look different', (t) => {
  const { db, secrets } = setup(t);
  secrets.set('a', VALUE);
  secrets.set('b', VALUE);
  const [a, b] = db.all('SELECT * FROM secrets ORDER BY name');
  assert.equal(a.iv.length, 12);
  assert.equal(a.tag.length, 16);
  assert.ok(!Buffer.from(a.ciphertext).includes(VALUE.slice(0, 8)));
  assert.notDeepStrictEqual(a.iv, b.iv);
  assert.notDeepStrictEqual(a.ciphertext, b.ciphertext);
  secrets.set('a', VALUE);
  assert.notDeepStrictEqual(db.get("SELECT iv FROM secrets WHERE name = 'a'").iv, a.iv, 'fresh IV per write');
});

test('the key file: 32 random bytes, private, created on first write only, then kept', (t) => {
  const { db, keyFile, secrets } = setup(t);
  secrets.get('missing');
  secrets.list();
  assert.ok(!fs.existsSync(keyFile), 'reading must not create a key');
  secrets.set('a', VALUE);
  const key = fs.readFileSync(keyFile);
  assert.equal(key.length, 32);
  if (process.platform !== 'win32') assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
  secrets.set('b', VALUE);
  assert.deepStrictEqual(fs.readFileSync(keyFile), key);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(keyFile)), ['secret.key'], 'no temporary files remain');
  assert.equal(createSecretStore(db, keyFile).get('a'), VALUE, 'a new process can read it');
});

test('without the key file, get explains; has/hint/list work; restoring the file helps at once', (t) => {
  const { keyFile, secrets } = setup(t);
  secrets.set('a', VALUE);
  const key = fs.readFileSync(keyFile);
  fs.rmSync(keyFile);
  assertConfigError(() => secrets.get('a'), /"a".*secret\.key is missing.*(Restore|enter the secret again)/);
  assert.ok(!fs.existsSync(keyFile), 'get must not create a new key');
  assert.equal(secrets.has('a'), true);
  assert.equal(secrets.hint('a'), '••••a1b2');
  assert.equal(secrets.list().length, 1);
  fs.writeFileSync(keyFile, key);
  assert.equal(secrets.get('a'), VALUE);
});

test('a different key: get explains, and entering the secret again repairs it', (t) => {
  const { keyFile, secrets } = setup(t);
  secrets.set('a', VALUE);
  secrets.set('other', VALUE);
  fs.writeFileSync(keyFile, Buffer.alloc(32, 7));
  assertConfigError(() => secrets.get('a'), /does not belong to this database/);
  assert.equal(secrets.hint('a'), '••••a1b2');
  secrets.set('a', 'replacement-value');
  assert.equal(secrets.get('a'), 'replacement-value');
  assertConfigError(() => secrets.get('other'), /"other"/);
});

test('a damaged or unreadable key file is reported and never overwritten', (t) => {
  const { dir, db, keyFile, secrets } = setup(t);
  secrets.set('a', VALUE);
  for (const content of ['', 'too short', 'x'.repeat(33)]) {
    fs.writeFileSync(keyFile, content);
    assertConfigError(() => secrets.get('a'), /damaged/);
    assertConfigError(() => secrets.set('a', VALUE), /damaged/);
    assert.equal(fs.readFileSync(keyFile, 'utf8'), content);
  }
  assertConfigError(() => createSecretStore(db, dir).get('a'), /Cannot read the key file/);
});

test('an uncreatable key file is reported and nothing is stored', (t) => {
  const { dir, db } = setup(t);
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, '');
  const secrets = createSecretStore(db, path.join(blocker, 'secret.key'));
  assertConfigError(() => secrets.set('a', VALUE), /key file/);
  assert.equal(secrets.has('a'), false);
});

test('tampered rows are rejected, including a value moved to another name', (t) => {
  const { db, secrets } = setup(t);
  secrets.set('a', VALUE);
  secrets.set('b', 'another-secret-value');
  const row = db.get("SELECT * FROM secrets WHERE name = 'a'");
  const flip = (bytes) => Uint8Array.from(bytes, (byte, i) => (i === 0 ? byte ^ 1 : byte));
  const update = (column, value) => db.run(`UPDATE secrets SET ${column} = ? WHERE name = 'a'`, [value]);
  for (const column of ['ciphertext', 'iv', 'tag']) {
    for (const damaged of [flip(row[column]), row[column].slice(0, 4), new Uint8Array()]) {
      update(column, damaged);
      assertConfigError(() => secrets.get('a'), /cannot be decrypted/);
    }
    update(column, row[column]);
    assert.equal(secrets.get('a'), VALUE);
  }
  db.run(`UPDATE secrets SET (ciphertext, iv, tag) = (SELECT ciphertext, iv, tag FROM secrets WHERE name = 'a')
          WHERE name = 'b'`);
  assertConfigError(() => secrets.get('b'), /cannot be decrypted/);
});

test('invalid names and values are refused without echoing the value', (t) => {
  const { secrets } = setup(t);
  assert.throws(() => secrets.set('', VALUE), { code: 'E_VALIDATION' });
  for (const bad of ['', undefined, null, 5, { v: VALUE }]) {
    assert.throws(
      () => secrets.set('a', /** @type {any} */ (bad)),
      (err) => err.code === 'E_VALIDATION' && !err.message.includes(VALUE),
    );
  }
  assert.equal(secrets.has('a'), false);
});

test('processes that create the key at the same moment agree on one key', async (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'x.db');
  const keyFile = path.join(dir, 'secret.key');
  openDatabase(file).close();
  const url = (name) => JSON.stringify(new URL(`../../../src/core/${name}`, import.meta.url).href);
  const source = `
    const { openDatabase } = await import(${url('db.js')});
    const { createSecretStore } = await import(${url('secrets.js')});
    const [file, keyFile, name] = process.argv.slice(1);
    const db = openDatabase(file);
    createSecretStore(db, keyFile).set(name, 'value of ' + name);
    db.close();
  `;
  const names = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'];
  await Promise.all(
    names.map((name) =>
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', source, file, keyFile, name]),
    ),
  );
  const db = openDatabase(file);
  try {
    const secrets = createSecretStore(db, keyFile);
    for (const name of names) assert.equal(secrets.get(name), `value of ${name}`);
  } finally {
    db.close();
  }
  assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['secret.key', 'x.db']);
});

test('the key can be created on file systems without hard links', (t) => {
  const { keyFile, secrets } = setup(t);
  const link = t.mock.method(fs, 'linkSync', () => {
    throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
  });
  secrets.set('a', VALUE);
  assert.equal(link.mock.callCount(), 1);
  assert.equal(secrets.get('a'), VALUE);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(keyFile)), ['secret.key']);
});
