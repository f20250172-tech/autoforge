// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import zlib from 'node:zlib';
import { crc32Fallback, createZip, listFiles } from '../../../src/core/fsx.js';
import { which } from '../../../src/core/proc.js';

const windows = process.platform === 'win32';
const python = which('python3');

/** @param {import('node:test').TestContext} t */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** @param {string} root @param {Record<string, string | Buffer>} files */
function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

/**
 * Strict reader: checks every structure and that the parts fill the file without gaps.
 * @param {string} file
 */
function readZip(file) {
  const zip = fs.readFileSync(file);
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50, 'end record without comment');
  assert.equal(zip.readUInt32LE(end + 4), 0, 'single disk');
  const count = zip.readUInt16LE(end + 10);
  assert.equal(zip.readUInt16LE(end + 8), count);
  const directory = zip.readUInt32LE(end + 16);
  assert.equal(directory + zip.readUInt32LE(end + 12), end, 'the directory ends at the end record');
  assert.equal(zip.readUInt16LE(end + 20), 0);

  /** @type {Map<string, { data: Buffer, method: number, mode: number, time: number, date: number }>} */
  const entries = new Map();
  let at = directory;
  let next = 0;
  for (let i = 0; i < count; i++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    assert.equal(zip.readUInt8(at + 5), 3, 'made on Unix');
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    assert.equal(local, next, 'entries are contiguous');
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const shared = zip.subarray(at + 6, at + 32);
    assert.deepEqual(zip.subarray(local + 4, local + 30), shared, 'local and central header agree');
    assert.equal(shared.readUInt16LE(2), 0x0800, 'UTF-8 flag only');
    const nameBytes = zip.subarray(at + 46, at + 46 + nameLength);
    assert.deepEqual(zip.subarray(local + 30, local + 30 + nameLength), nameBytes);
    const [compressed, size] = [shared.readUInt32LE(14), shared.readUInt32LE(18)];
    const start = local + 30 + nameLength + shared.readUInt16LE(24);
    const body = zip.subarray(start, start + compressed);
    const method = shared.readUInt16LE(4);
    assert.ok(method === 0 || method === 8);
    const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
    assert.equal(data.length, size);
    assert.equal(crc32Fallback(data), shared.readUInt32LE(10), 'CRC');
    const name = nameBytes.toString('utf8');
    assert.ok(!entries.has(name) && !name.includes('\\') && !name.startsWith('/') && !name.split('/').includes('..'));
    entries.set(name, {
      data, method, mode: zip.readUInt32LE(at + 38) >>> 16, time: shared.readUInt16LE(6), date: shared.readUInt16LE(8),
    });
    next = start + compressed;
    at += 46 + nameLength;
  }
  assert.equal(at, end);
  assert.equal(next, directory);
  return entries;
}

/**
 * Second opinion from an independent implementation.
 * @param {import('node:test').TestContext} t
 * @param {string} file
 */
async function checkWithPython(t, file) {
  await t.test('python zipfile accepts it', { skip: python ? false : 'python3 not found' }, () => {
    const r = spawnSync(/** @type {string} */ (python), ['-I', '-m', 'zipfile', '-t', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Done testing/);
    assert.doesNotMatch(r.stdout, /corrupted/);
  });
}

test('the CRC fallback matches the known value and the native function', () => {
  assert.equal(crc32Fallback(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32Fallback(Buffer.alloc(0)), 0);
  const data = Buffer.from(Array.from({ length: 10_000 }, (_, i) => (i * 31) % 256));
  if (zlib.crc32) assert.equal(crc32Fallback(data), zlib.crc32(data));
});

describe('createZip', () => {
  test('packs text, binary, empty and incompressible files under UTF-8 names', async (t) => {
    const root = path.join(tempDir(t), 'my app');
    let x = 1;
    const noise = Buffer.from(Array.from({ length: 5000 }, () => (x = (x * 48_271) % 2_147_483_647) & 0xff));
    /** @type {Record<string, string | Buffer>} */
    const files = {
      'README.md': '# hello\n'.repeat(500), 'empty.txt': '', 'noise.bin': noise, 'src/deep/er/x.js': 'let a;\n',
      'ünï/日本 😀.txt': 'ü', 'zeros.bin': Buffer.alloc(300_000), 'a.txt': 'a',
    };
    writeTree(root, { ...files, 'node_modules/m.js': 'no', 'x.db': 'no' });
    const out = path.join(path.dirname(root), 'out', 'app.zip');
    const result = await createZip(root, out);
    const entries = readZip(out);
    assert.deepEqual([...entries.keys()], await listFiles(root));
    assert.deepEqual([...entries.keys()].sort(), Object.keys(files).sort());
    for (const [name, content] of Object.entries(files)) {
      assert.deepEqual(entries.get(name)?.data, Buffer.from(/** @type {any} */ (content)), name);
    }
    assert.equal(entries.get('README.md')?.method, 8);
    assert.equal(entries.get('noise.bin')?.method, 0, 'stored when deflate does not help');
    assert.deepEqual(result, { files: 7, bytes: fs.statSync(out).size });
    assert.ok(result.bytes < 20_000);
    assert.deepEqual(fs.readdirSync(path.dirname(out)), ['app.zip'], 'no temporary file left');
    await checkWithPython(t, out);
  });

  test('an empty folder gives a valid empty archive', async (t) => {
    const base = tempDir(t);
    fs.mkdirSync(path.join(base, 'root'));
    const out = path.join(base, 'e.zip');
    assert.deepEqual(await createZip(path.join(base, 'root'), out), { files: 0, bytes: 22 });
    assert.equal(readZip(out).size, 0);
    await checkWithPython(t, out);
  });

  test('custom ignore; an archive inside the folder does not contain itself, also when replaced', async (t) => {
    const root = tempDir(t);
    writeTree(root, { 'a.txt': 'a', 'dist/b.js': 'b', 'c.log': '' });
    const out = path.join(root, 'app.zip');
    for (let i = 0; i < 2; i++) {
      await createZip(root, out, { ignore: ['*.log'] });
      assert.deepEqual([...readZip(out).keys()], ['a.txt', 'dist/b.js']);
    }
    assert.deepEqual(fs.readdirSync(root).sort(), ['a.txt', 'app.zip', 'c.log', 'dist']);
  });

  test('timestamps are local DOS times, clamped to the supported range', async (t) => {
    const base = tempDir(t);
    const root = path.join(base, 'root');
    writeTree(root, { now: '1', old: '1', late: '1' });
    fs.utimesSync(path.join(root, 'now'), new Date(2024, 1, 29, 13, 45, 58), new Date(2024, 1, 29, 13, 45, 58));
    fs.utimesSync(path.join(root, 'old'), new Date(1975, 5, 1), new Date(1975, 5, 1));
    const late = new Date(2150, 0, 1);
    fs.utimesSync(path.join(root, 'late'), late, late);
    const lateIsStored = fs.statSync(path.join(root, 'late')).mtime.getFullYear() === 2150;
    await createZip(root, path.join(base, 'o.zip'));
    const entries = readZip(path.join(base, 'o.zip'));
    const stamp = (/** @type {string} */ name) => {
      const { time, date } = /** @type {{ time: number, date: number }} */ (entries.get(name));
      return [(date >> 9) + 1980, (date >> 5) & 15, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2];
    };
    assert.deepEqual(stamp('now'), [2024, 2, 29, 13, 45, 58]);
    assert.deepEqual(stamp('old'), [1980, 1, 1, 0, 0, 0]);
    if (lateIsStored) assert.deepEqual(stamp('late'), [2107, 12, 31, 23, 59, 58]);
  });

  test('POSIX: modes, backslashes and links', { skip: windows ? 'POSIX file system' : false }, async (t) => {
    const base = tempDir(t);
    const root = path.join(base, 'root');
    writeTree(base, { 'root/run.sh': 'x', 'root/..\\..\\evil.txt': 'e', 'secret.txt': 'TOP SECRET' });
    fs.chmodSync(path.join(root, 'run.sh'), 0o755);
    fs.symlinkSync('../secret.txt', path.join(root, 'leak'));
    fs.symlinkSync('run.sh', path.join(root, 'alias'));
    await createZip(root, path.join(base, 'o.zip'));
    const entries = readZip(path.join(base, 'o.zip'));
    assert.deepEqual([...entries.keys()].sort(), ['.._.._evil.txt', 'alias', 'run.sh']);
    assert.equal(entries.get('run.sh')?.mode, 0o100755);
    assert.equal(entries.get('alias')?.data.toString(), 'x');
  });

  test('failures leave an existing archive alone', async (t) => {
    const base = tempDir(t);
    const out = path.join(base, 'o.zip');
    fs.writeFileSync(out, 'previous');
    await assert.rejects(createZip(path.join(base, 'nope'), out), { code: 'E_NOT_FOUND' });
    writeTree(base, { 'root/f': 'x' });
    t.mock.method(fs.promises, 'readFile', async () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); });
    await assert.rejects(createZip(path.join(base, 'root'), out), { code: 'EIO' });
    assert.equal(fs.readFileSync(out, 'utf8'), 'previous');
    assert.deepEqual(fs.readdirSync(base).sort(), ['o.zip', 'root']);
  });

  test('refuses more files than the format can count', async (t) => {
    const base = tempDir(t);
    const root = path.join(base, 'root');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(root, 'f'), '');
    const entry = /** @type {fs.Dirent[]} */ (fs.readdirSync(root, { withFileTypes: true }))[0];
    // 65535 directory entries that are all the same file: the limit without creating 65535 files.
    t.mock.method(fs.promises, 'readdir', async () => Array.from({ length: 65_535 }, () => entry));
    await assert.rejects(createZip(root, path.join(base, 'o.zip')), { code: 'E_VALIDATION' });
    assert.deepEqual(fs.readdirSync(base), ['root']);
  });
});
