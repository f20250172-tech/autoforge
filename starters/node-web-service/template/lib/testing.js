// @ts-check
/**
 * Tests of a project start the real service with an empty database of its own:
 *
 *   const site = await startTestService(createApp);
 *   t.after(site.close);
 *   assert.equal((await site.request('GET', '/healthz')).status, 200);
 *
 * `site.request` behaves like the browser of one visitor on a page of the site. Cookies are kept only in a `CookieJar`.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { closeServer } from './service.js';
import { TEST_HOOKS } from './test-hooks.js';

/**
 * The visitor of a request without `ip`. Limiters of the project count it like every other address. Only the general
 * limit of the foundation (100 changes in 10 minutes) does not: a test may fill a list from one address.
 */
const DEFAULT_IP = '127.0.0.1';

/** Remembers cookies like a browser. */
export class CookieJar {
  /** @type {Map<string, string>} */
  #cookies = new Map();

  /** @param {string[] | undefined} setCookie headers of an answer */
  store(setCookie = []) {
    for (const line of setCookie) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (/;\s*max-age=0\b/i.test(line)) this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
  }

  header() {
    return [...this.#cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

/**
 * @typedef {object} RequestOptions
 * @property {unknown} [body]                       an object is sent as JSON; a text or bytes as they are
 * @property {CookieJar} [cookieJar]
 * @property {Record<string, string | undefined>} [headers]  `undefined` leaves out a header that is sent otherwise
 * @property {string} [ip]                          address of the visitor, for example `203.0.113.7`
 *
 * @typedef {object} TestResponse
 * @property {number} status
 * @property {http.IncomingHttpHeaders} headers
 * @property {string} text
 * @property {any} json                             undefined when the answer is not JSON
 */

/** @type {(url: string, method: string, target: string, options: RequestOptions) => Promise<TestResponse>} */
const send = (url, method, target, { body, cookieJar, headers = {}, ip }) => {
  const { hostname, port, origin } = new URL(url);
  const raw = typeof body === 'string' || body instanceof Uint8Array;
  const payload = body === undefined || raw ? body : JSON.stringify(body);
  /** @type {Record<string, any>} */
  const all = { origin, cookie: cookieJar?.header() || undefined, 'x-forwarded-for': ip };
  if (payload !== undefined) {
    all['content-length'] = Buffer.byteLength(payload);
    if (!raw) all['content-type'] = 'application/json';
  }
  for (const [name, value] of Object.entries(headers)) all[name.toLowerCase()] = value;
  for (const name of Object.keys(all)) if (all[name] === undefined) delete all[name];
  return new Promise((resolve, reject) => {
    // The path is sent exactly as given; fetch would tidy up "..".
    const req = http.request({ hostname, port, method, path: target, headers: all, agent: false }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk)).on('error', reject).on('end', () => {
        cookieJar?.store(res.headers['set-cookie']);
        const text = Buffer.concat(chunks).toString('utf8');
        const isJson = String(res.headers['content-type']).includes('json') && text !== '';
        const json = isJson ? JSON.parse(text) : undefined;
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.setTimeout(10_000, () => req.destroy(new Error(`${method} ${target}: no answer within 10 seconds`)));
    req.on('error', reject).end(payload);
  });
};

/**
 * @param {(options: { dataDir: string, env: any }) => http.Server | Promise<http.Server>} createApp of src/app.js
 * @param {{ env?: Record<string, string>, quiet?: boolean, dataDir?: string, requestMs?: number }} [options]
 *   `quiet`: do not print the errors of the service, for tests that cause them; `dataDir`: a folder that is kept
 */
export async function startTestService(createApp, { env = {}, quiet = false, dataDir, requestMs } = {}) {
  const dir = dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'service-test-'));
  const adminPassword = env.ADMIN_PASSWORD ?? randomBytes(9).toString('hex');
  /** @type {string[]} */
  const logs = [];
  let ahead = 0;
  const hooks = {
    now: () => Date.now() + ahead,
    requestMs,
    uncountedIp: DEFAULT_IP,
    passwordCost: { N: 1024, r: 8, p: 1 }, // weak and fast: hashing must not take most of the time of the tests
    write(/** @type {string} */ line) {
      logs.push(line);
      if (!quiet && / ERROR /.test(line)) process.stderr.write(line);
    },
  };
  /** @type {http.Server | undefined} */
  let server;
  const close = async () => {
    if (server) await closeServer(server);
    // Windows keeps files locked for a moment after they are closed.
    if (dataDir === undefined) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  };
  try {
    server = await createApp({
      dataDir: dir,
      env: { TRUST_PROXY: '1', ADMIN_PASSWORD: adminPassword, ...env, [TEST_HOOKS]: hooks },
    });
    if (!(server instanceof http.Server)) {
      const wrong = server;
      server = undefined;
      await /** @type {any} */ (wrong)?.close?.();
      throw new TypeError('createApp must return the server: return service.server');
    }
    const listening = server;
    await new Promise((resolve, reject) => {
      listening.once('error', reject).listen(0, '127.0.0.1', () => resolve(undefined));
    });
  } catch (err) {
    await close().catch(() => {}); // the first error is the one that explains the problem
    throw err;
  }
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const url = `http://127.0.0.1:${port}`;
  /** @param {string} method @param {string} target path with query @param {RequestOptions} [options] */
  const request = (method, target, options = {}) => send(url, method, target, options);
  return {
    url,
    request,
    close,
    logs,
    adminPassword,
    /** Move the time of limits, sessions and `service.now()`. */
    clock: { now: hooks.now, advance: (/** @type {number} */ ms) => { ahead += ms; } },

    /** Spread the result into the options of `request`. */
    async signInAsAdmin() {
      const cookieJar = new CookieJar();
      const res = await request('POST', '/api/admin/login', { body: { password: adminPassword }, cookieJar });
      if (res.status !== 200) {
        throw new Error(`Signing in was answered with ${res.status} ${res.text}. createApp({ dataDir, env }) must call `
          + 'createService({ dataDir, env, admin: true, … }), with the env it was given.');
      }
      return { cookieJar, headers: { 'x-csrf-token': res.json.csrf } };
    },
  };
}
