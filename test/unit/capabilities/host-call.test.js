// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { callHost, runHost } from '../../../src/capabilities/host-call.js';
import { useTempDir } from '../../helpers/tmp.js';

/** Everything a tool could try that has nothing to do with asking its hosts. Each answers true when it worked. */
const ENTRY = `
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { helper } from './src/helper.js';

const outside = (ctx) => path.join(ctx.dataDir, '..', 'outside');
const tries = {
  readOutside: (_, ctx) => fs.readFileSync(path.join(outside(ctx), 'secret.txt'), 'utf8') === 'secret',
  readSibling: (dir) => fs.readFileSync(path.join(dir + '-other', 'secret.txt'), 'utf8') === 'secret',
  listOutside: (_, ctx) => fs.readdirSync(outside(ctx)).length > 0,
  writeOutside: (_, ctx) => { fs.writeFileSync(path.join(outside(ctx), 'new.txt'), 'x'); return true; },
  writeOwnFolder: (dir) => { fs.writeFileSync(path.join(dir, 'src', 'helper.js'), 'x'); return true; },
  linkOutside: (_, ctx) => { fs.symlinkSync(outside(ctx), path.join(ctx.dataDir, 'way-out')); return fs.readdirSync(path.join(ctx.dataDir, 'way-out')).length > 0; },
  startProgram: async () => (await import('node:child_process')).spawnSync(process.execPath, ['-v']).status === 0,
  startWorker: async () => { new (await import('node:worker_threads')).Worker('1', { eval: true }); return true; },
  openDatabase: async (_, ctx) => { new (await import('node:sqlite')).DatabaseSync(path.join(outside(ctx), 'forge.db')).exec('CREATE TABLE stolen (a)'); return true; },
  loadCode: async (_, ctx) => Boolean(await import('file://' + path.join(outside(ctx), 'code.mjs'))),
  connect: () => new Promise((resolve, reject) => net.connect(1, '127.0.0.1').on('error', reject).on('connect', () => resolve(true))),
};
export const tools = {
  try: async (names, ctx) => {
    const worked = [];
    for (const name of names ?? Object.keys(tries)) {
      try { if (await tries[name](process.cwd(), ctx)) worked.push(name); } catch (err) { console.log(name, err.name, err.message); }
    }
    return worked;
  },
  own: async (text, { dataDir }) => {
    const file = path.join(dataDir, 'kept.txt');
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    fs.writeFileSync(file, text);
    return { before, helped: helper(), json: JSON.parse(fs.readFileSync(new URL('./capability.json', import.meta.url), 'utf8')) };
  },
  fails: async () => { throw Object.assign(new Error('slow down'), { name: 'RateLimited', retryAfterMs: 2000 }); },
  silent: async () => process.kill(process.pid, 'SIGKILL'),
  waits: () => new Promise((resolve) => setTimeout(resolve, 60_000)),
  proxy: async () => process.env.NODE_USE_ENV_PROXY ?? null,
};
`;

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const root = fs.realpathSync(useTempDir(t));
  const dir = path.join(root, 'cap, with a comma');
  for (const folder of [path.join(dir, 'src'), `${dir}-other`, path.join(root, 'data'), path.join(root, 'outside')]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'capability.json'), '{"a":1}');
  fs.writeFileSync(path.join(dir, 'src', 'helper.js'), 'export const helper = () => 7;');
  fs.writeFileSync(path.join(dir, 'index.js'), ENTRY);
  for (const other of [`${dir}-other`, path.join(root, 'outside')]) fs.writeFileSync(path.join(other, 'secret.txt'), 'secret');
  fs.writeFileSync(path.join(root, 'outside', 'code.mjs'), 'export const code = 1;');
  /** @param {string} tool @param {unknown} [input] @param {Partial<import('../../../src/capabilities/host-call.js').HostRequest>} [more] */
  const request = (tool, input, more) => ({
    dir, entry: 'index.js', label: `cap.x.${tool}`, tool, input, workspace: null, dataDir: path.join(root, 'data'), timeoutMs: 20_000, ...more,
  });
  return { root, dir, request };
}

test('a tool with a role cannot leave its folder, start programs, open databases or connect', async (t) => {
  const { root, request } = setup(t);
  assert.deepEqual(await callHost(request('try', undefined, { hosts: ['api.example'] })), []);
  assert.deepEqual(fs.readdirSync(path.join(root, 'outside')).sort(), ['code.mjs', 'secret.txt']);
});

test('the same tool without a role keeps every right it had', async (t) => {
  const { request } = setup(t);
  const { outcome } = await runHost(request('try'));
  assert.deepEqual(outcome, {
    ok: true, result: [
      'readOutside', 'readSibling', 'listOutside', 'writeOutside', 'writeOwnFolder', 'linkOutside', 'startProgram', 'startWorker', 'openDatabase', 'loadCode',
    ],
  });
});

test('a tool with a role reads its own folder and keeps files in its data folder, also when they are reached through links', async (t) => {
  const { root, dir, request } = setup(t);
  fs.symlinkSync(root, path.join(root, 'linked'));
  const linked = { dir: path.join(root, 'linked', path.basename(dir)), dataDir: path.join(root, 'linked', 'data'), hosts: [] };
  assert.deepEqual(await callHost(request('own', 'one', linked)), { before: '', helped: 7, json: { a: 1 } });
  assert.deepEqual(await callHost(request('own', 'two', { hosts: [] })), { before: 'one', helped: 7, json: { a: 1 } });
});

test('a failing tool: name, time to wait, and what the process said', async (t) => {
  const { request } = setup(t);
  for (const hosts of [undefined, []]) {
    await assert.rejects(callHost(request('fails', null, { hosts })), (/** @type {any} */ err) => {
      assert.equal(err.code, 'E_CAPABILITY_TOOL');
      assert.equal(err.message, 'cap.x.fails failed: slow down');
      assert.deepEqual([err.details.tool, err.details.exitCode, err.details.errorName, err.details.retryAfterMs], ['cap.x.fails', 1, 'RateLimited', 2_000]);
      assert.match(err.details.stderr, /^RateLimited: slow down\n {4}at .*index\.js/, 'and nothing about permissions');
      return true;
    });
  }
  await assert.rejects(callHost(request('silent', null, { hosts: [] })), { code: 'E_CAPABILITY_TOOL', message: /was ended by SIGKILL without returning a result/ });
  await assert.rejects(callHost(request('waits', null, { hosts: [], timeoutMs: 700 })), { code: 'E_TIMEOUT', message: /within 700 ms/ });
});

test('only a tool with a role is told about the proxy of this computer', async (t) => {
  const { request } = setup(t);
  const before = process.env.NODE_USE_ENV_PROXY;
  t.after(() => {
    if (before === undefined) delete process.env.NODE_USE_ENV_PROXY;
    else process.env.NODE_USE_ENV_PROXY = before;
  });
  process.env.NODE_USE_ENV_PROXY = '1';
  assert.deepEqual([await callHost(request('proxy', null, { hosts: [] })), await callHost(request('proxy'))], ['1', null]);
  delete process.env.NODE_USE_ENV_PROXY;
  assert.equal(await callHost(request('proxy', null, { hosts: [] })), null);
});
