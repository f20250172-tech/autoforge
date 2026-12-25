// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { isNodeSupported } from '../../../src/cli/doctor.js';
import { useCli, writeFile } from './helpers.js';

/** @param {any} json @param {string} id */
const find = (json, id) => json.checks.find((/** @type {any} */ c) => c.id === id);

test('a fresh installation passes, with hints', async (t) => {
  const cli = useCli(t, { llm: null });
  await cli.withApp(({ services }) => services.settings.set('server', { port: 0 }));
  const text = await cli.forge(['doctor']);
  assert.equal(text.code, 0, text.out + text.err);
  assert.match(text.out, /\[ ok \] Node\.js/);
  assert.match(text.out, /\[note\] Model providers: none set up\n {7}What to do: .*forge setup/);
  const { json, code } = await cli.forgeJson(['doctor']);
  assert.equal(code, 0);
  assert.equal(json.ok, true);
  for (const id of ['node', 'sqlite', 'data', 'projects', 'disk', 'git', 'daemon', 'database', 'port', 'providers']) {
    assert.ok(find(json, id), id);
  }
  assert.deepEqual(fs.readdirSync(cli.home).filter((f) => f.startsWith('.write-test')), []);
});

test('an unreachable provider and a busy port are reported, but do not fail', async (t) => {
  const cli = useCli(t, { llm: null });
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => blocker.close());
  const { port } = /** @type {net.AddressInfo} */ (blocker.address());
  await cli.withApp(({ services, providers }) => {
    services.settings.set('server', { port });
    providers.save({ preset: 'custom', baseUrl: 'http://127.0.0.1:9/v1' });
  });
  const { json, code } = await cli.forgeJson(['doctor']);
  assert.equal(code, 0);
  assert.equal(find(json, 'port').status, 'warn');
  assert.match(find(json, 'port').fix, /start --port/);
  assert.equal(find(json, 'provider:custom').status, 'warn');
  assert.equal(find(json, 'routes').status, 'warn');
});

test('what AutoForge cannot work without fails', async (t) => {
  const cli = useCli(t, { llm: null });
  writeFile(path.join(cli.home, 'forge.db'), 'this is not a database, but long enough to be looked at '.repeat(40));
  const damaged = await cli.forgeJson(['doctor']);
  assert.equal(damaged.code, 1);
  assert.equal(find(damaged.json, 'database').status, 'fail');

  writeFile(path.join(cli.dir, 'file'), 'x');
  const blocked = await cli.forge(['doctor', '--home', path.join(cli.dir, 'file', 'home')]);
  assert.equal(blocked.code, 1);
  assert.match(blocked.out, /\[FAIL\] Data folder/);
});

test('supported Node versions', () => {
  assert.deepEqual(['v22.13.0', '22.24.1', '23.0.0', '24.1.0'].map(isNodeSupported), [true, true, true, true]);
  assert.deepEqual(['22.12.9', '20.19.0', '18.0.0'].map(isNodeSupported), [false, false, false]);
});
