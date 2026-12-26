// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  copyDir, dirSize, isProbablyBinary, isUnfinishedFile, listFiles, readTextIfExists, removeDir, removeUnfinishedFiles, renameWithRetry, resolveInside,
  toPosix,
  writeFileAtomic,
} from '../../../src/core/fsx.js';
import { which } from '../../../src/core/proc.js';

const windows = process.platform === 'win32';
const needsLinks = { skip: windows ? 'symbolic links need a privilege on Windows' : false };
const needsModes = { skip: windows ? 'no POSIX file modes' : false };
const denied = { code: 'E_POLICY' };

/** @param {import('node:test').TestContext} t */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

/** @param {string} root @param {Record<string, string>} files */
function writeTree(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

describe('resolveInside', () => {
  test('accepts paths inside, existing or not, with either separator', (t) => {
    const root = tempDir(t);
    /** @type {[string, string][]} */
    const cases = [
      ['.', ''], ['./', ''], ['a.txt', 'a.txt'], ['new/deep/er/f.js', 'new/deep/er/f.js'], ['a\\b\\c.js', 'a/b/c.js'],
      ['./a//b/', 'a/b'], ['a/../b', 'b'], ['a/./b', 'a/b'], ['..a/b..', '..a/b..'], ['.env', '.env'], ['...x', '...x'],
      ['with space/ünï.txt', 'with space/ünï.txt'], ['%2e%2e/x', '%2e%2e/x'], ['~/x', '~/x'], ['-rf', '-rf'],
    ];
    for (const [rel, expected] of cases) {
      if (windows && /\.$/.test(rel) && rel !== '.') continue;
      assert.equal(resolveInside(root, rel), path.join(root, expected), rel);
    }
  });

  test('refuses everything that is absolute or leaves the root', (t) => {
    const root = path.join(tempDir(t), 'root');
    fs.mkdirSync(root);
    const bad = [
      '', ' ', '\t\n', '..', '../', '../x', '..\\x', 'a/../..', 'a/../../x', 'a\\..\\..\\x', 'a/..\\../x', './../x',
      '../root-evil/x', '../root/../x', '/', '/etc/passwd', '//server/share', '\\\\server\\share\\x', '\\x',
      '\\\\?\\C:\\x',
      '\\\\.\\PhysicalDrive0', '//?/C:/x', 'C:\\x', 'C:/x', 'C:', 'C:foo', 'c:..\\x', ' C:\\x', 'z:x',
      'a\0b', '\0', 'x/\0/../y',
      '.. /x', '.../x', 'a/. ./b', 'a/ /b', '.. ', '..../',
    ];
    for (const rel of bad) assert.throws(() => resolveInside(root, rel), denied, JSON.stringify(rel));
    for (const rel of /** @type {any[]} */ ([undefined, null, 5, {}, ['a'], Buffer.from('a')])) {
      assert.throws(() => resolveInside(root, rel), denied);
    }
  });

  test('a sibling that shares the name prefix is outside', needsLinks, (t) => {
    const base = tempDir(t);
    fs.mkdirSync(path.join(base, 'app'));
    fs.mkdirSync(path.join(base, 'app-secret'));
    fs.symlinkSync(path.join(base, 'app-secret'), path.join(base, 'app', 'link'));
    assert.throws(() => resolveInside(path.join(base, 'app'), 'link/x'), denied);
  });

  test('symbolic links', needsLinks, (t) => {
    const base = tempDir(t);
    const root = path.join(base, 'root');
    writeTree(base, { 'root/sub/f.txt': '', 'outside/secret.txt': 's' });
    /** @param {string} target @param {string} name */
    const link = (target, name) => fs.symlinkSync(target, path.join(root, name));
    link('../outside', 'out');
    link(path.join(base, 'outside', 'secret.txt'), 'out-file');
    link('../outside/not-there-yet', 'dangling');
    link('dangling', 'chain');
    link('loop', 'loop');
    link('sub', 'in');
    link('..', 'sub/up');
    const escaping = [
      'out', 'out/secret.txt', 'out/new/x', 'out-file', 'dangling', 'dangling/x', 'chain', 'loop', 'loop/x',
    ];
    for (const rel of escaping) {
      assert.throws(() => resolveInside(root, rel), denied, rel);
    }
    for (const rel of ['in/f.txt', 'in/new/file', 'sub/up/sub/f.txt', 'sub/f.txt/below']) {
      assert.equal(resolveInside(root, rel), path.join(root, rel));
    }
    assert.throws(() => resolveInside(root, 'sub/up/out/x'), denied);
    // `..` is resolved in the text, before links, so it cannot be used to climb out of a link target.
    assert.equal(resolveInside(root, 'out/../sub'), path.join(root, 'sub'));
  });

  test('a root that is itself reached through a link, or does not exist yet, works', needsLinks, (t) => {
    const base = tempDir(t);
    fs.mkdirSync(path.join(base, 'real'));
    fs.symlinkSync('real', path.join(base, 'alias'));
    const root = path.join(base, 'alias');
    assert.equal(resolveInside(root, 'x/y'), path.join(root, 'x/y'));
    assert.equal(resolveInside(path.join(root, 'later'), 'x'), path.join(root, 'later', 'x'));
  });

  test('names with a special meaning on Windows are refused there', (t) => {
    const root = tempDir(t);
    const bad = [
      'a.txt:stream', 'a.txt::$DATA', 'NUL', 'nul.txt', 'a/CON', 'com1', 'LPT9.log', 'aux.js', 'nul .txt', 'conin$',
      'trailing.', 'trailing ', 'dir./x', 'a?b', 'a*', 'a|b', 'a"b', 'a<b', 'a\u0001b',
    ];
    for (const rel of bad) assert.throws(() => resolveInside(root, rel, { platform: 'win32' }), denied, rel);
    for (const rel of ['console.js', 'com10.txt', 'nullable.js', 'auxiliary/x', '.gitignore']) {
      assert.equal(resolveInside(root, rel, { platform: 'win32' }), path.join(root, rel));
    }
    assert.equal(resolveInside(root, 'aux.js', { platform: 'linux' }), path.join(root, 'aux.js'));
  });

  test('needs a root', () => {
    assert.throws(() => resolveInside('', 'x'), { code: 'E_CONFIG' });
  });

  test('a huge path is an error with a bounded message, not a crash', (t) => {
    const root = tempDir(t);
    assert.throws(() => resolveInside(root, 'x'.repeat(100_000)), (err) => {
      assert.equal(err.code, 'E_POLICY');
      assert.ok(err.message.length < 1_000);
      return true;
    });
  });
});

test('toPosix', () => {
  assert.equal(toPosix('a\\b\\c.js'), 'a/b/c.js');
  assert.equal(toPosix('a/b'), 'a/b');
});

describe('writeFileAtomic', () => {
  test('creates parents, replaces content and leaves no temporary files', async (t) => {
    const dir = path.join(tempDir(t), 'a', 'b');
    const file = path.join(dir, 'f.txt');
    await writeFileAtomic(file, 'öne');
    assert.equal(fs.readFileSync(file, 'utf8'), 'öne');
    await writeFileAtomic(file, Buffer.from([0, 255]));
    assert.deepEqual([...fs.readFileSync(file)], [0, 255]);
    await writeFileAtomic(file, '');
    assert.equal(fs.readFileSync(file, 'utf8'), '');
    assert.deepEqual(fs.readdirSync(dir), ['f.txt']);
  });

  test('concurrent writers never mix their content', async (t) => {
    const dir = tempDir(t);
    const file = path.join(dir, 'f');
    const contents = Array.from({ length: 20 }, (_, i) => String(i).repeat(50_000));
    await Promise.all(contents.map((c) => writeFileAtomic(file, c)));
    assert.ok(contents.includes(fs.readFileSync(file, 'utf8')));
    assert.deepEqual(fs.readdirSync(dir), ['f']);
  });

  test('a failure keeps the old content and cleans up', async (t) => {
    const dir = tempDir(t);
    fs.mkdirSync(path.join(dir, 'target', 'full'), { recursive: true });
    await assert.rejects(writeFileAtomic(path.join(dir, 'target'), 'x'));
    fs.writeFileSync(path.join(dir, 'keep'), 'old');
    await assert.rejects(writeFileAtomic(path.join(dir, 'keep'), /** @type {any} */ (12)));
    assert.equal(fs.readFileSync(path.join(dir, 'keep'), 'utf8'), 'old');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['keep', 'target']);
  });

  test('keeps the mode of an existing file', needsModes, async (t) => {
    const file = path.join(tempDir(t), 'run.sh');
    fs.writeFileSync(file, 'old');
    fs.chmodSync(file, 0o755);
    await writeFileAtomic(file, 'new');
    assert.equal(fs.statSync(file).mode & 0o777, 0o755);
  });

  test('replaces a link instead of writing through it', needsLinks, async (t) => {
    const dir = tempDir(t);
    fs.writeFileSync(path.join(dir, 'other'), 'untouched');
    fs.symlinkSync('other', path.join(dir, 'link'));
    await writeFileAtomic(path.join(dir, 'link'), 'new');
    assert.equal(fs.readFileSync(path.join(dir, 'other'), 'utf8'), 'untouched');
    assert.equal(fs.readFileSync(path.join(dir, 'link'), 'utf8'), 'new');
  });

  test('rename is retried on Windows only, for lock errors only, and not for ever', async () => {
    /** @param {string} code @param {number} failures @param {NodeJS.Platform} platform */
    const attempt = async (code, failures, platform) => {
      let calls = 0;
      const rename = async () => {
        if (++calls <= failures) throw Object.assign(new Error(code), { code });
      };
      const outcome = await renameWithRetry('a', 'b', { platform, rename, delayMs: 0 }).then(() => 'ok', (e) => e.code);
      return [outcome, calls];
    };
    assert.deepEqual(await attempt('EPERM', 3, 'win32'), ['ok', 4]);
    assert.deepEqual(await attempt('EBUSY', 1, 'win32'), ['ok', 2]);
    assert.deepEqual(await attempt('EPERM', 99, 'win32'), ['EPERM', 7]);
    assert.deepEqual(await attempt('ENOENT', 1, 'win32'), ['ENOENT', 1]);
    assert.deepEqual(await attempt('EPERM', 1, 'linux'), ['EPERM', 1]);
  });
});

describe('readTextIfExists', () => {
  test('missing files are null, others are read as UTF-8', async (t) => {
    const dir = tempDir(t);
    writeTree(dir, { 'f.txt': 'a€b', empty: '' });
    assert.equal(await readTextIfExists(path.join(dir, 'nope')), null);
    assert.equal(await readTextIfExists(path.join(dir, 'f.txt', 'below')), null);
    assert.equal(await readTextIfExists(path.join(dir, 'empty')), '');
    assert.equal(await readTextIfExists(path.join(dir, 'empty'), 10), '');
    assert.equal(await readTextIfExists(path.join(dir, 'f.txt')), 'a€b');
  });

  test('maxBytes cuts without splitting a character', async (t) => {
    const file = path.join(tempDir(t), 'f.txt');
    fs.writeFileSync(file, 'a€b');
    const results = [];
    for (let max = 0; max <= 6; max++) results.push(await readTextIfExists(file, max));
    assert.deepEqual(results, ['', 'a', 'a', 'a', 'a€', 'a€b', 'a€b']);
  });

  test('something that is no file is an error', async (t) => {
    await assert.rejects(readTextIfExists(tempDir(t)), { code: 'E_VALIDATION' });
  });

  const noFifo = windows || !which('mkfifo');
  test('a FIFO does not block', { skip: noFifo ? 'no mkfifo' : false }, async (t) => {
    const fifo = path.join(tempDir(t), 'pipe');
    assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
    await assert.rejects(readTextIfExists(fifo), { code: 'E_VALIDATION' });
    assert.deepEqual(await listFiles(path.dirname(fifo)), []);
  });
});

describe('listFiles', () => {
  test('sorted POSIX paths without the default ignores', async (t) => {
    const root = tempDir(t);
    writeTree(root, {
      'b.js': '', 'a/x.js': '', 'a-b.js': '', 'a.js': '', 'a/z/y.js': '', 'node_modules/m/i.js': '',
      'a/node_modules/n.js': '',
      '.git/HEAD': '', 'data/x': '', 'coverage/x': '', 'dist/x': '', 'app.db': '', 'app.db-wal': '', 'app.db-shm': '',
      'app.dbx': '', '.gitignore': '', 'mydist/x': '',
    });
    fs.mkdirSync(path.join(root, 'empty'));
    const files = await listFiles(root);
    assert.deepEqual(files, [
      '.gitignore', 'a-b.js', 'a.js', 'a/x.js', 'a/z/y.js', 'app.dbx', 'b.js', 'mydist/x',
    ]);
    assert.deepEqual(files, [...files].sort());
    for (let max = 0; max <= files.length + 1; max++) {
      assert.deepEqual(await listFiles(root, { maxFiles: max }), files.slice(0, max));
    }
  });

  test('a custom ignore list replaces the default one', async (t) => {
    const root = tempDir(t);
    writeTree(root, { 'dist/a.js': '', 'dist/a.min.js': '', 'tmp/x': '', 'keep.txt': '' });
    assert.deepEqual(await listFiles(root, { ignore: ['tmp/', '*.min.js'] }), ['dist/a.js', 'keep.txt']);
    assert.equal((await listFiles(root, { ignore: [] })).length, 4);
  });

  test('links: directories are not entered, files only when inside the root', needsLinks, async (t) => {
    const base = tempDir(t);
    const root = path.join(base, 'root');
    writeTree(base, { 'root/real/f.txt': '', 'secret/s.txt': '' });
    fs.symlinkSync('real', path.join(root, 'dirlink'));
    fs.symlinkSync('.', path.join(root, 'cycle'));
    fs.symlinkSync('real/f.txt', path.join(root, 'filelink'));
    fs.symlinkSync('../secret/s.txt', path.join(root, 'escape'));
    fs.symlinkSync('nowhere', path.join(root, 'dangling'));
    assert.deepEqual(await listFiles(root), ['filelink', 'real/f.txt']);
  });

  test('a missing root is reported', async (t) => {
    const dir = tempDir(t);
    fs.writeFileSync(path.join(dir, 'f'), '');
    await assert.rejects(listFiles(path.join(dir, 'nope')), { code: 'E_NOT_FOUND' });
    await assert.rejects(listFiles(path.join(dir, 'f')), { code: 'E_NOT_FOUND' });
  });
});

describe('copyDir', () => {
  test('copies, merges and filters by POSIX path', async (t) => {
    const base = tempDir(t);
    const [src, dst] = [path.join(base, 'src'), path.join(base, 'x', 'dst')];
    writeTree(src, { 'a/b/c.txt': 'new', 'a/skip/d.txt': '', 'e.log': '', '.hidden': 'h' });
    fs.mkdirSync(path.join(src, 'empty'));
    writeTree(dst, { 'a/b/c.txt': 'old', 'own.txt': 'mine' });
    /** @type {string[]} */
    const seen = [];
    const result = await copyDir(src, dst, {
      filter: (rel) => { seen.push(rel); return rel !== 'a/skip' && !rel.endsWith('.log'); },
    });
    assert.deepEqual(result, { files: 2, skipped: [] });
    assert.deepEqual(await listFiles(dst), ['.hidden', 'a/b/c.txt', 'own.txt']);
    assert.equal(fs.readFileSync(path.join(dst, 'a/b/c.txt'), 'utf8'), 'new');
    assert.ok(fs.existsSync(path.join(dst, 'empty')));
    assert.deepEqual(seen.sort(), ['.hidden', 'a', 'a/b', 'a/b/c.txt', 'a/skip', 'e.log', 'empty']);
  });

  test('preserves file modes', needsModes, async (t) => {
    const base = tempDir(t);
    writeTree(base, { 'src/run.sh': '', 'src/plain': '' });
    fs.chmodSync(path.join(base, 'src/run.sh'), 0o755);
    fs.chmodSync(path.join(base, 'src/plain'), 0o640);
    await copyDir(path.join(base, 'src'), path.join(base, 'dst'));
    assert.equal(fs.statSync(path.join(base, 'dst/run.sh')).mode & 0o777, 0o755);
    assert.equal(fs.statSync(path.join(base, 'dst/plain')).mode & 0o777, 0o640);
  });

  test('links inside are recreated within the copy, others are skipped and reported', needsLinks, async (t) => {
    const base = tempDir(t);
    const [src, dst] = [path.join(base, 'src'), path.join(base, 'dst')];
    writeTree(base, { 'src/real/f.txt': 'copy me', 'secret/s.txt': 'secret' });
    fs.symlinkSync('../real/f.txt', path.join(src, 'real', 'rel'));
    fs.symlinkSync(path.join(src, 'real'), path.join(src, 'abs'));
    fs.symlinkSync('../secret', path.join(src, 'out'));
    fs.symlinkSync('../secret/s.txt', path.join(src, 'out-file'));
    fs.symlinkSync('nowhere', path.join(src, 'dangling'));
    const result = await copyDir(src, dst);
    assert.deepEqual(result, { files: 3, skipped: ['dangling', 'out', 'out-file'] });
    fs.rmSync(src, { recursive: true });
    assert.equal(fs.readFileSync(path.join(dst, 'real', 'rel'), 'utf8'), 'copy me');
    assert.equal(fs.readFileSync(path.join(dst, 'abs', 'f.txt'), 'utf8'), 'copy me');
  });

  test('does not write through links that already exist in the destination', needsLinks, async (t) => {
    const base = tempDir(t);
    writeTree(base, { 'src/d/f.txt': 'new', 'src/g.txt': 'new', 'victim/f.txt': 'untouched' });
    fs.mkdirSync(path.join(base, 'dst'));
    fs.symlinkSync('../victim', path.join(base, 'dst', 'd'));
    fs.symlinkSync('../victim/f.txt', path.join(base, 'dst', 'g.txt'));
    await copyDir(path.join(base, 'src'), path.join(base, 'dst'));
    assert.equal(fs.readFileSync(path.join(base, 'victim/f.txt'), 'utf8'), 'untouched');
    assert.equal(fs.readFileSync(path.join(base, 'dst/d/f.txt'), 'utf8'), 'new');
    assert.equal(fs.readFileSync(path.join(base, 'dst/g.txt'), 'utf8'), 'new');
  });

  test('a destination inside the source does not recurse for ever; the source itself is refused', async (t) => {
    const src = tempDir(t);
    writeTree(src, { 'f.txt': 'x', 'snap/old.txt': '' });
    await copyDir(src, path.join(src, 'snap', 'one'));
    assert.deepEqual(await listFiles(path.join(src, 'snap', 'one')), ['f.txt', 'snap/old.txt']);
    await assert.rejects(copyDir(src, src), { code: 'E_CONFIG' });
    await assert.rejects(copyDir(path.join(src, 'nope'), path.join(src, 'x')), { code: 'E_NOT_FOUND' });
  });
});

describe('removeDir and dirSize', () => {
  test('removeDir removes trees and accepts a missing one', async (t) => {
    const dir = path.join(tempDir(t), 'd');
    writeTree(dir, { 'a/b/c': 'x' });
    await removeDir(dir);
    assert.equal(fs.existsSync(dir), false);
    await removeDir(dir);
  });

  test('removeDir removes a link, not what it points to', needsLinks, async (t) => {
    const base = tempDir(t);
    writeTree(base, { 'keep/f': 'x', 'd/g': '' });
    fs.symlinkSync('../keep', path.join(base, 'd', 'link'));
    fs.symlinkSync('keep', path.join(base, 'top'));
    await removeDir(path.join(base, 'd'));
    await removeDir(path.join(base, 'top'));
    assert.deepEqual(await listFiles(base), ['keep/f']);
  });

  test('removeDir refuses catastrophic targets', async (t) => {
    const rm = t.mock.method(fs.promises, 'rm', async () => {}); // safety net should the guard ever break
    await assert.rejects(removeDir(path.parse(process.cwd()).root), denied);
    await assert.rejects(removeDir(os.homedir()), denied);
    await assert.rejects(removeDir(''), { code: 'E_CONFIG' });
    assert.equal(rm.mock.callCount(), 0);
  });

  test('dirSize adds up files, ignores links and missing directories', async (t) => {
    const base = tempDir(t);
    writeTree(base, { 'd/a': '12345', 'd/node_modules/b': '€', 'big': 'x'.repeat(1000) });
    if (!windows) fs.symlinkSync('../big', path.join(base, 'd', 'link'));
    assert.equal(await dirSize(path.join(base, 'd')), 8);
    assert.equal(await dirSize(path.join(base, 'nope')), 0);
  });
});

test('isProbablyBinary', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
  const noise = Buffer.from(Array.from({ length: 2000 }, (_, i) => ((i * 7919) % 255) + 1));
  for (const buf of [png, noise, Buffer.from('text\0text'), Buffer.from([1, 2, 3, 4]), Buffer.from('hi', 'utf16le')]) {
    assert.equal(isProbablyBinary(buf), true);
  }
  const texts = [
    Buffer.alloc(0), Buffer.from('const a = 1;\r\n\tb();\n'), Buffer.from('日本語'.repeat(100)),
    Buffer.from('\x1b[31mred'),
    Buffer.from('x'.repeat(7_999) + '€'), // the sample ends inside a character
    Buffer.from('caf\u00e9 au lait, d\u00e9j\u00e0 vu', 'latin1'), new Uint8Array([104, 105]),
  ];
  for (const buf of texts) assert.equal(isProbablyBinary(buf), false, buf.toString().slice(0, 20));
});

test('unfinished files of a killed process are removed from one folder, and no other file is', async (t) => {
  const dir = tempDir(t);
  const [unfinished, own] = [['.forge-0123456789abcdef.tmp', '.forge-ffffffffffffffff.tmp'], ['.forge-0123.tmp', '.forge-0123456789abcdef.tmp.js', 'a.tmp']];
  for (const name of [...unfinished, ...own]) fs.writeFileSync(path.join(dir, name), 'x');
  fs.mkdirSync(path.join(dir, 'below'));
  fs.writeFileSync(path.join(dir, 'below', unfinished[0]), 'x');
  await removeUnfinishedFiles(dir);
  assert.deepEqual(fs.readdirSync(dir).sort(), [...own, 'below'].sort());
  assert.ok(fs.existsSync(path.join(dir, 'below', unfinished[0])));
  await removeUnfinishedFiles(path.join(dir, 'missing'));
});

test('the name of a file that is being written is one that is recognised later', async (t) => {
  const dir = tempDir(t);
  /** @type {string[]} */
  const seen = [];
  const rename = t.mock.method(fs.promises, 'rename', async (/** @type {string} */ from) => { seen.push(path.basename(from)); });
  await writeFileAtomic(path.join(dir, 'a.txt'), 'x');
  rename.mock.restore();
  assert.deepEqual(seen.map(isUnfinishedFile), [true]);
});
