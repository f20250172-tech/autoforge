// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isProjectFile, listProjectFiles } from '../../../src/builder/projects.js';
import { validatePlan } from '../../../src/builder/scratch.js';
import { STACKS, getStack } from '../../../src/builder/stacks.js';
import { useTempDir } from '../../helpers/tmp.js';
import { useCli, writeFile } from '../cli/helpers.js';

test('what belongs to a project: source and examples, not data, databases, packages, history or real settings', () => {
  const yes = ['src/data', 'src/data/prices.js', 'public/data/a.json', '.env.example', 'conf/.env.example', 'dist/index.html', 'database.js', '.gitignore', 'src/env.js'];
  const no = [
    'data', 'data/shop.db', 'node_modules', 'src/node_modules/x.js', '.git', '.git/config', '.env', 'conf/.env', '.ENV',
    '.env.local', 'conf/.env.production', 'shop.db', 'src/cache.db', 'shop.db-wal', 'shop.db-shm', 'shop.db-journal',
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
    assert.ok(lines.includes('.env'));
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
  });
  const exported = await cli.forge(['export', 'shop']);
  assert.equal(exported.code, 0, exported.err);
  assert.match(exported.err, /\.env is not in the ZIP/);
  const zip = fs.readFileSync(path.join(cli.cwd, 'shop.zip'));
  assert.deepEqual(zipEntries(zip), ['.env.example', 'dist/index.html', 'src/app.js', 'src/data/products.js']);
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
