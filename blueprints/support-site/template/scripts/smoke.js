// @ts-check
/**
 * Smoke test: `npm run smoke`. Starts the real app with its real site.config.json on a free port with a temporary
 * data folder, uses it over HTTP and exits with 0 when everything works, else with 1.
 *
 * To cover a new feature add a `step('…', async () => { … })` to `run()`; a step fails by throwing.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/log.js';

const ADMIN = { username: 'smoke-admin', password: randomBytes(12).toString('hex') };

let failed = 0;

/** @param {string} name @param {() => Promise<void>} fn */
async function step(name, fn) {
  const started = Date.now();
  try {
    await fn();
    console.log(`  ok    ${name} (${Date.now() - started} ms)`);
  } catch (err) {
    failed++;
    const message = String(err instanceof Error ? err.message : err).replaceAll('\n', '\n        ');
    console.log(`  FAIL  ${name}\n        ${message}`);
  }
}

/** @param {string} base */
async function run(base) {
  let cookie = '';
  let csrf = '';

  /**
   * @param {string} method
   * @param {string} url
   * @param {{ body?: unknown, headers?: Record<string, string> }} [options]
   */
  const call = async (method, url, { body, headers = {} } = {}) => {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { status: res.status, headers: res.headers, text, json: isJson ? JSON.parse(text) : undefined };
  };

  await step('health check answers', async () => {
    const res = await call('GET', '/healthz');
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.db, 'ok');
  });
  await step('security headers are present', async () => {
    const res = await call('GET', '/healthz');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  });
  await step('unknown addresses answer 404', async () => {
    assert.equal((await call('GET', '/no-such-page')).status, 404);
    assert.equal((await call('GET', '/api/no-such-thing')).json?.error?.code, 'not_found');
  });
  await step('the admin area is closed without a login', async () => {
    assert.equal((await call('GET', '/admin/api/me')).status, 401);
  });
  await step('a wrong password is refused', async () => {
    const res = await call('POST', '/admin/api/login', { body: { ...ADMIN, password: 'wrong-password' } });
    assert.equal(res.status, 401);
  });
  await step('the admin can sign in', async () => {
    const res = await call('POST', '/admin/api/login', { body: ADMIN });
    assert.equal(res.status, 200, res.text);
    cookie = (res.headers.getSetCookie()[0] ?? '').split(';')[0];
    csrf = res.json.csrf;
    assert.equal((await call('GET', '/admin/api/me')).json?.admin?.username, ADMIN.username);
  });
  await step('changes need the CSRF token', async () => {
    assert.equal((await call('POST', '/admin/api/logout')).status, 403);
  });
  await step('the admin can sign out', async () => {
    assert.equal((await call('POST', '/admin/api/logout', { headers: { 'x-csrf-token': csrf } })).status, 200);
    assert.equal((await call('GET', '/admin/api/me')).status, 401);
  });
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-smoke-'));
  /** @type {import('../src/app.js').App | undefined} */
  let app;
  try {
    app = await createApp({
      dataDir,
      env: { ADMIN_USERNAME: ADMIN.username, ADMIN_PASSWORD: ADMIN.password },
      port: 0,
      host: '127.0.0.1',
      logger: createLogger({ level: 'warn' }),
    });
    const { url } = await app.start();
    console.log(`Smoke test against ${url}`);
    await run(url);
  } finally {
    await app?.stop();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
  console.log(failed === 0 ? 'Smoke test passed.' : `Smoke test FAILED: ${failed} step(s).`);
}

main().then(
  () => {
    process.exitCode = failed === 0 ? 0 : 1;
  },
  (err) => {
    console.error('Smoke test FAILED: the app could not be started or stopped.');
    console.error(err);
    process.exitCode = 1;
  },
);
