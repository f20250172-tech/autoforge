// @ts-check
/** scripts/tunnel.js: reading the address, running and ending cloudflared (a stand-in; no network). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { conflictingConfig, findTunnelUrl, installHelp, runTunnel, tunnelHelp } from '../scripts/tunnel.js';
import { removeDir, tempDir } from './helpers.js';

/** Real wording of cloudflared (cmd/cloudflared/tunnel/quick_tunnel.go). */
const BOX = [
  '2026-12-25T10:00:00Z INF Thank you for trying Cloudflare Tunnel. Doing so, without a Cloudflare account, is a quick '
    + 'way to experiment and try it out. (https://developers.cloudflare.com/cloudflare-one/connections/connect-apps)',
  '2026-12-25T10:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...',
  '2026-12-25T10:00:03Z INF +--------------------------------------------------------------------------------------------+',
  '2026-12-25T10:00:03Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |',
  '2026-12-25T10:00:03Z INF |  https://bright-example-words-here.trycloudflare.com                                       |',
  '2026-12-25T10:00:03Z INF +--------------------------------------------------------------------------------------------+',
  '',
].join('\n');
const URL_IN_BOX = 'https://bright-example-words-here.trycloudflare.com';

test('the address is found in the output of cloudflared and nowhere else', () => {
  assert.equal(findTunnelUrl(BOX), URL_IN_BOX);
  assert.equal(findTunnelUrl(BOX.replaceAll('\n', '\r\n')), URL_IN_BOX);
  assert.equal(findTunnelUrl(`\u001b[32mINF\u001b[0m |  \u001b[1m${URL_IN_BOX}\u001b[0m  |`), URL_IN_BOX);
  for (const other of [
    '',
    'INF Requesting new quick Tunnel on trycloudflare.com...',
    'failed to request quick Tunnel: Post "https://api.trycloudflare.com/tunnel": dial tcp: lookup failed',
    'https://trycloudflare.com',
    'https://evil.example/?https://-.trycloudflare.com',
    'https://a-b.trycloudflare.com.evil.example/',
    'http://a-b.trycloudflare.com',
  ]) assert.equal(findTunnelUrl(other), null, other);
});

/** A program that behaves like cloudflared. @param {import('node:test').TestContext} t @param {string} code */
function standIn(t, code) {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const file = path.join(dir, 'cloudflared.mjs');
  fs.writeFileSync(file, code);
  return { command: process.execPath, commandArgs: [file] };
}

test('the address is reported once, even when it arrives in pieces, and the tunnel can be closed', async (t) => {
  const program = standIn(t, `
    const text = ${JSON.stringify(BOX)};
    process.stderr.write(process.argv.slice(2).join(' ') + '\\n');
    const cut = text.indexOf('words-here');
    process.stderr.write(text.slice(0, cut));
    setTimeout(() => process.stderr.write(text.slice(cut) + text), 50);
    setInterval(() => {}, 1000);
  `);
  /** @type {string[]} */
  const urls = [];
  /** @type {() => void} */
  let found = () => {};
  const seen = new Promise((resolve) => {
    found = () => resolve(undefined);
  });
  const tunnel = runTunnel({
    port: 8123,
    onUrl: (url) => {
      urls.push(url);
      found();
    },
    ...program,
  });
  await seen;
  tunnel.stop();
  tunnel.stop();
  const { missing, output } = await tunnel.done;
  assert.equal(missing, false);
  assert.deepEqual(urls, [URL_IN_BOX]);
  assert.match(output, /^tunnel --url http:\/\/localhost:8123\n/);
});

test('a tunnel that ends by itself and a missing program are told apart', async (t) => {
  const onUrl = () => assert.fail('there is no address');
  const failing = runTunnel({ port: 1, onUrl, ...standIn(t, "console.error('no network'); process.exit(3);") });
  assert.deepEqual(await failing.done, { code: 3, missing: false, output: 'no network\n' });
  const absent = runTunnel({ port: 1, onUrl, command: path.join(tempDirOf(t), 'no-such-program') });
  assert.equal((await absent.done).missing, true);
});

/** @param {import('node:test').TestContext} t */
function tempDirOf(t) {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  return dir;
}

test('the texts tell people what to do', () => {
  assert.match(installHelp('win32'), /winget install --id Cloudflare\.cloudflared/);
  assert.match(installHelp('darwin'), /brew install cloudflared/);
  assert.match(installHelp('linux'), /apt-get install cloudflared/);
  const help = tunnelHelp(URL_IN_BOX);
  assert.ok(help.includes(`PUBLIC_URL=${URL_IN_BOX}`));
  assert.match(help, /TRUST_PROXY=1/);
  assert.match(help, /new every time/);
  assert.match(help, /named Cloudflare Tunnel/);
});

test('a configuration of cloudflared that prevents quick tunnels is noticed', (t) => {
  const home = tempDirOf(t);
  assert.equal(conflictingConfig(home), null);
  fs.mkdirSync(path.join(home, '.cloudflared'));
  fs.writeFileSync(path.join(home, '.cloudflared', 'config.yml'), '');
  assert.equal(conflictingConfig(home), path.join(home, '.cloudflared', 'config.yml'));
});
