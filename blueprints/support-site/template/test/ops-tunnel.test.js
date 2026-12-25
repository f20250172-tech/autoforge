// @ts-check
/** scripts/tunnel.js: reading the address, running and ending cloudflared (a stand-in; no network). */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import {
  conflictingConfig, findTunnelUrl, installHelp, runTunnel, startSite, tunnelHelp,
} from '../scripts/tunnel.js';
import { removeDir, tempDir, waitUntil } from './helpers.js';

const TEMPLATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSER = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0', 'content-type': 'application/json' };

/** @returns {Promise<number>} a port that is free right now */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (probe.address());
      probe.close(() => resolve(port));
    });
  });
}

/** Places an order through the form API and returns the answer. @param {number} port */
async function placeOrder(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/interest`, {
    method: 'POST',
    headers: BROWSER,
    body: JSON.stringify({ name: 'Ann Lee', email: 'ann@x.example', kind: 'order', consent: true }),
  });
  return /** @type {any} */ (await res.json());
}

/** @param {number} port */
const answers = async (port) => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/healthz`)).ok;
  } catch {
    return false;
  }
};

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
  assert.match(help, /run only "npm run tunnel"/, 'the easy way is named first');
  const managed = tunnelHelp(URL_IN_BOX, { managed: true });
  assert.doesNotMatch(managed, /PUBLIC_URL=|TRUST_PROXY/, 'nothing to edit when the command started the site');
  assert.match(managed, /already set up for this address/);
  assert.match(managed, /close the tunnel and stop the site/);
});

test('a site started for the tunnel uses its address in links and stops when asked', async (t) => {
  const dataDir = tempDir();
  t.after(() => removeDir(dataDir));
  const port = await freePort();
  const site = startSite(URL_IN_BOX, {
    root: TEMPLATE,
    output: 'pipe',
    // A .env of the owner may say otherwise; what the command passes wins.
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ADMIN_PASSWORD: 'correct horse 42', PUBLIC_URL: 'http://wrong.example', TRUST_PROXY: '0' },
  });
  t.after(() => site.child.kill('SIGKILL'));
  await waitUntil(() => answers(port), { timeoutMs: 15_000 });
  const order = await placeOrder(port);
  assert.ok(order.trackUrl.startsWith(`${URL_IN_BOX}/track?code=`), order.trackUrl);

  const started = Date.now();
  site.stop();
  assert.equal(await site.exited, 0, 'a clean stop, also where signals do not exist');
  assert.ok(Date.now() - started < 9000);
  assert.equal(await answers(port), false);
});

test('the command opens the tunnel, starts the site for its address and stops both', { skip: process.platform === 'win32' }, async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  // A program named cloudflared, first on the PATH, that behaves like the real one.
  const fake = path.join(dir, 'cloudflared');
  fs.writeFileSync(fake, `#!/usr/bin/env node
process.stderr.write(${JSON.stringify(BOX)});
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(TEMPLATE, 'scripts', 'tunnel.js')], {
    cwd: TEMPLATE,
    env: {
      ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, HOME: dir, USERPROFILE: dir,
      PORT: String(port), DATA_DIR: path.join(dir, 'data'), ADMIN_PASSWORD: 'correct horse 42',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
  const exited = new Promise((resolve) => { child.once('exit', (code) => resolve(code)); });

  await waitUntil(() => answers(port), { timeoutMs: 20_000 });
  assert.match(output, /Your site is on the internet:\s+https:\/\/bright-example-words-here\.trycloudflare\.com/);
  assert.match(output, /already set up for this address/);
  const order = await placeOrder(port);
  assert.ok(order.trackUrl.startsWith(`${URL_IN_BOX}/track?code=`), order.trackUrl);

  child.kill('SIGINT');
  assert.equal(await exited, 0);
  assert.match(output, /The tunnel is closed and the site is stopped\./);
  assert.equal(await answers(port), false, 'nothing is left running');
});

test('a configuration of cloudflared that prevents quick tunnels is noticed', (t) => {
  const home = tempDirOf(t);
  assert.equal(conflictingConfig(home), null);
  fs.mkdirSync(path.join(home, '.cloudflared'));
  fs.writeFileSync(path.join(home, '.cloudflared', 'config.yml'), '');
  assert.equal(conflictingConfig(home), path.join(home, '.cloudflared', 'config.yml'));
});
