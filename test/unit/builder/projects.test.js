// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createProjectStore, isProjectFile, listProjectFiles } from '../../../src/builder/projects.js';
import { validatePlan } from '../../../src/builder/scratch.js';
import { STACKS, getStack } from '../../../src/builder/stacks.js';
import { systemClock } from '../../../src/core/clock.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';
import { useCli, writeFile } from '../cli/helpers.js';

test('what belongs to a project: source and examples, not data, databases, packages, history or real settings', () => {
  const yes = ['src/data', 'src/data/prices.js', 'public/data/a.json', '.env.example', 'conf/.env.example', '.env.sample', '.env.template', '.env.local.example', 'src/sqlite.js', 'dist/index.html', 'database.js', '.gitignore', 'src/env.js'];
  const no = [
    'data', 'data/shop.db', 'node_modules', 'src/node_modules/x.js', '.git', '.git/config', '.env', 'conf/.env', '.ENV',
    '.env.local', 'conf/.env.production', 'shop.db', 'src/cache.db', 'shop.db-wal', 'shop.db-shm', 'shop.db-journal', 'shop.sqlite', 'x/app.SQLITE3', 'shop.sqlite-wal', 'shop.sqlite3-shm', 'old.db3', 'old.db3-journal',
    '.env-local', '.env~', '.env.bak', '.envrc', '.npmrc', 'conf/.npmrc', '.env.example.local',
  ];
  assert.deepEqual(yes.filter((rel) => !isProjectFile(rel)), []);
  assert.deepEqual(no.filter(isProjectFile), []);
});

test('a link does not bring in a file that is left out under its own name', { skip: process.platform === 'win32' && 'links need special rights' }, async (t) => {
  const dir = useTempDir(t);
  fs.writeFileSync(path.join(dir, '.env'), 'KEY=1');
  fs.writeFileSync(path.join(dir, 'a.js'), '1');
  fs.symlinkSync('.env', path.join(dir, 'settings.txt'));
  fs.symlinkSync('a.js', path.join(dir, 'b.js'));
  assert.deepEqual(await listProjectFiles(dir), ['a.js', 'b.js']);
});

test('generated projects ignore only the data folder at the top, and a plan cannot put source files there', () => {
  for (const stack of STACKS) {
    const files = stack.scaffold({ name: 'X', slug: 'x', spec: /** @type {any} */ ({ summary: 'x' }) });
    const lines = files['.gitignore'].split('\n');
    assert.ok(lines.includes('/data/') && !lines.includes('data/'), stack.id);
    for (const rule of ['.env*', '!.env.example', '.npmrc', '*.db', '*.sqlite', '*.sqlite3-wal', '*.db3-journal']) assert.ok(lines.includes(rule), rule);
  }
  const stack = /** @type {import('../../../src/builder/stacks.js').Stack} */ (getStack('node-cli'));
  const file = (/** @type {string} */ p) => ({ path: p, purpose: 'some module', kind: 'source', exports: ['a()'], dependsOn: [], approxLines: 10, covers: [] });
  const spec = /** @type {any} */ ({ features: [] });
  const plan = /** @type {any} */ ({ files: [file('data/prices.js'), file('src/data/prices.js')] });
  const errors = validatePlan(plan, spec, stack, { maxFiles: 9 }).filter((e) => e.includes('would not be delivered'));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^"data\/prices\.js"/);
});

test('"forge export" packs the same files as the dashboard download', async (t) => {
  const cli = useCli(t);
  await cli.withApp(({ services: { projects } }) => {
    const { dir } = projects.create({ name: 'Shop', kind: 'app', request: 'x' });
    const files = ['src/app.js', 'src/data/products.js', 'dist/index.html', 'data/shop.db', 'orders.db', '.env', 'conf/.env.local', '.env.example'];
    for (const file of files) writeFile(path.join(dir, file), 'x');
    writeFile(path.join(dir, 'customers.bin'), 'SQLite format 3\0rest of a database under another name');
  });
  const exported = await cli.forge(['export', 'shop']);
  assert.equal(exported.code, 0, exported.err);
  assert.match(exported.err, /\.env is not in the ZIP/);
  assert.match(exported.err, /Also not in the ZIP.*conf\/\.env\.local, customers\.bin, data, orders\.db/, 'nothing disappears in silence');
  const zip = fs.readFileSync(path.join(cli.cwd, 'shop.zip'));
  assert.deepEqual(zipEntries(zip), ['.env.example', 'dist/index.html', 'src/app.js', 'src/data/products.js']);
});

test('a database is recognised by its content, whatever it is called; text about databases is not', async (t) => {
  const dir = useTempDir(t);
  fs.writeFileSync(path.join(dir, 'store'), Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(100)]));
  fs.writeFileSync(path.join(dir, 'notes.md'), 'SQLite format 3 is the header of a database.');
  fs.writeFileSync(path.join(dir, 'empty.txt'), '');
  assert.deepEqual(await listProjectFiles(dir), ['empty.txt', 'notes.md']);
});

test('deleting a project says what happened to its files', (t) => {
  const root = useTempDir(t);
  const db = createTestDb();
  t.after(() => db.close());
  const paths = /** @type {any} */ ({ root, projectsDir: path.join(root, 'home', 'projects') });
  const store = createProjectStore({ db, clock: systemClock, paths });
  /** @param {string} name @param {string} [dir] where an earlier version would have put it */
  const project = (name, dir) => {
    const made = store.create({ name, kind: 'app', request: 'x' });
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      fs.rmSync(made.dir, { recursive: true });
      db.run('UPDATE projects SET dir = ? WHERE id = ?', [dir, made.id]);
    }
    fs.writeFileSync(path.join(dir ?? made.dir, '.env'), 'PASSWORD=x');
    return { id: made.id, dir: dir ?? made.dir };
  };
  const plain = project('One');
  assert.deepEqual([store.archive(plain.id, { deleteFiles: true }).filesDeleted, fs.existsSync(plain.dir)], [true, false]);

  const former = project('Two', path.join(root, 'projects', 'two'));
  assert.equal(store.archive(former.id, { deleteFiles: true }).filesDeleted, true, 'built next to the code before the update');
  assert.equal(fs.existsSync(former.dir), false);

  for (const dir of [path.join(root, 'elsewhere', 'three'), path.join(root, 'projects', 'not-its-name'), path.join(root, 'projects'), root]) {
    const outside = project('Three', dir);
    const result = store.archive(outside.id, { deleteFiles: true });
    assert.equal(result.filesDeleted, false, dir);
    assert.equal(fs.existsSync(path.join(dir, '.env')), true);
    assert.ok(result.message.includes('NOT deleted') && result.message.includes(dir), result.message);
  }
  const kept = project('Four');
  const result = store.archive(kept.id);
  assert.deepEqual([result.filesDeleted, result.dir], [false, kept.dir]);
  assert.match(result.message, /still in/);
  fs.rmSync(kept.dir, { recursive: true });
  assert.match(store.archive(kept.id, { deleteFiles: true }).message, /already gone/);
});

/** Names in the central directory of an archive. @param {Buffer} zip */
function zipEntries(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  const names = [];
  for (let at = zip.readUInt32LE(end + 16); at < end;) {
    const length = zip.readUInt16LE(at + 28);
    names.push(zip.toString('utf8', at + 46, at + 46 + length));
    at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return names.sort();
}
