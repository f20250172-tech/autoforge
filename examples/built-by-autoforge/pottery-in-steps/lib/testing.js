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
import { pathToFileURL } from 'node:url';
import { notReached, parseJson } from './outside.js';
import { appendRecord, fieldsOf, takenBy } from './record.js';
import { closeServer } from './service.js';
import { TEST_HOOKS } from './test-hooks.js';

/**
 * The visitor of a request without `ip`. Limiters of the project count it like every other address. Only the general
 * limit of the foundation (100 changes in 10 minutes) does not: a test may fill a list from one address.
 */
const DEFAULT_IP = '127.0.0.1';

/**
 * AutoForge names a folder here to learn which routes the tests of a project reached and which fields they took and answered.
 * The variable is taken away at once: code of the project must not find the folder and write its own results there.
 */
const RECORD_FOLDER = process.env.TEST_RECORD ?? '';
delete process.env.TEST_RECORD;
/** The tests of the foundation ask every route with nothing. That says nothing about what the project's tests reach. */
const OF_FOUNDATION = path.resolve(process.argv[1] ?? '')
  .startsWith(path.join(import.meta.dirname, '..', 'test', 'foundation') + path.sep);
const RECORD_FILE = RECORD_FOLDER === '' || OF_FOUNDATION ? ''
  : path.resolve(RECORD_FOLDER, `${process.pid}-${randomBytes(6).toString('hex')}.jsonl`);

/** Remembers cookies like a browser: give the same one to all requests of one visitor. */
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

/**
 * `port`: the sender's end of the connection, by which the service knows the same request
 * @type {(url: string, method: string, target: string, options: RequestOptions) =>
 *   Promise<{ answer: TestResponse, port: number | undefined }>}
 */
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
      const port = res.socket.localPort;
      res.on('data', (chunk) => chunks.push(chunk)).on('error', reject).on('end', () => {
        cookieJar?.store(res.headers['set-cookie']);
        const text = Buffer.concat(chunks).toString('utf8');
        const isJson = String(res.headers['content-type']).includes('json') && text !== '';
        const json = isJson ? JSON.parse(text) : undefined;
        resolve({ answer: { status: res.statusCode ?? 0, headers: res.headers, text, json }, port });
      });
    });
    req.setTimeout(10_000, () => req.destroy(new Error(`${method} ${target}: no answer within 10 seconds`)));
    req.on('error', reject).end(payload);
  });
};

/** The folders of the foundation and of the project, as they stand in the lines of a stack. */
const LIB_URL = `${pathToFileURL(import.meta.dirname).href}/`;
const PROJECT_URL = `${pathToFileURL(path.dirname(import.meta.dirname)).href}/`;

/**
 * The message of a logged error and the places in the project's own files that it passed through; the frames inside
 * the foundation and Node.js say nothing a repair could use.
 * @param {string} logged
 */
export function serverErrorDigest(logged) {
  if (logged === '') return '(nothing was logged)';
  const lines = logged.split('\n');
  const own = (/** @type {string} */ line) => /^\s+at /.test(line)
    && !line.includes(LIB_URL) && !/\(node:|^\s+at node:/.test(line);
  const kept = lines.filter((line) => !/^\s+at /.test(line) || own(line))
    .map((line) => line.replace(PROJECT_URL, ''));
  return kept.slice(0, 12).join('\n').slice(0, 1500);
}

/** @typedef {import('./outside.js').OutsideRequest} OutsideRequest */
/** @typedef {{ status?: number, json?: unknown, text?: string }} Prepared `status`: 200 when left out */
/**
 * What answers in place of another service; null: that service cannot be reached.
 * @typedef {((request: OutsideRequest) => Prepared | Promise<Prepared>) | null} OutsideAnswerer
 */

/** Everything a test knows of other services. @param {(message: string) => void} onMissing */
function createStandIns(onMissing) {
  /** @type {Map<string, OutsideAnswerer>} */
  const answers = new Map();
  /** @type {{ method: string, url: string, body: any }[]} */
  const calls = [];
  /** @param {string} address the whole address or its beginning @param {OutsideAnswerer} answer */
  const register = (address, answer) => {
    if (typeof address !== 'string' || !address.startsWith('https://')
      || (typeof answer !== 'function' && answer !== null)) {
      throw new TypeError("site.outside(address, answer) needs an address that begins with https:// and a function: "
        + "site.outside('https://api.example.com/', (request) => ({ status: 200, json: { id: 1 } }))");
    }
    answers.set(address, answer);
  };
  /** @type {import('./outside.js').StandIn} */
  const standIn = async (request) => {
    const { method, url } = request;
    const body = request.body instanceof URLSearchParams ? String(request.body)
      : typeof request.body === 'object' && !(request.body instanceof Uint8Array)
        ? JSON.parse(JSON.stringify(request.body)) : request.body;
    calls.push({ method, url, body });
    // The longest address fits best.
    const [known] = [...answers.keys()].filter((one) => url.startsWith(one)).sort((a, b) => b.length - a.length);
    const { origin, host, pathname } = new URL(url);
    if (known === undefined) {
      const message = `outside() was called for ${method} ${origin}${pathname}, but in a test nothing leaves this `
        + 'computer. Say in the test, before the request, what that service answers: '
        + `site.outside('${origin}/', (request) => ({ status: 200, json: { … } }));`;
      onMissing(message);
      throw new Error(message);
    }
    const answer = answers.get(known);
    if (!answer) throw notReached(host, 'the test says that it cannot be reached');
    const { status = 200, json, text, ...others } = (await answer({ ...request, body })) ?? { nothing: true };
    if (!Number.isInteger(status) || Object.keys(others).length > 0) {
      throw new TypeError(`The function of site.outside('${known}', …) must return { status: 200, json: { … } } or `
        + '{ status: 200, text: \'…\' }');
    }
    const sent = text ?? (json === undefined ? '' : JSON.stringify(json));
    return { status, text: sent, json: parseJson(sent) };
  };
  return { register, calls, standIn };
}

/**
 * @param {(options: { dataDir: string, env: any }) => http.Server | Promise<http.Server>} createApp of src/app.js
 * @param {{ env?: Record<string, string>, quiet?: boolean, dataDir?: string, requestMs?: number }} [options]
 *   `quiet`: for tests that cause errors of the service on purpose: they are not printed, and the answer
 *   is returned like any other instead of failing the request; `dataDir`: a folder that is kept
 */
export async function startTestService(createApp, { env = {}, quiet = false, dataDir, requestMs } = {}) {
  const dir = dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'service-test-'));
  const adminPassword = env.ADMIN_PASSWORD ?? randomBytes(9).toString('hex');
  /** @type {string[]} */
  const logs = [];
  let ahead = 0;
  /** What the service logged about an unexpected error, by the port of the request. @type {Map<number, string>} */
  const failures = new Map();
  /** Calls of outside() that nobody answered. A handler may catch the error; the test has to fail all the same. */
  /** @type {string[]} */
  const unanswered = [];
  const standIns = createStandIns((message) => { if (!quiet) unanswered.push(message); });
  const hooks = {
    outside: standIns.standIn,
    /** @param {{ method: string, pattern: string, status: number, body: unknown, page: boolean, sent?: unknown }} answer */
    onAnswer({ method, pattern, status, body, page, sent }) {
      if (RECORD_FILE === '') return;
      appendRecord(RECORD_FILE, {
        method, pattern, status, fields: fieldsOf(body), ...takenBy(status, sent), ...(page ? { page } : {}),
      });
    },
    now: () => Date.now() + ahead,
    requestMs,
    uncountedIp: DEFAULT_IP,
    passwordCost: { N: 1024, r: 8, p: 1 }, // weak and fast: hashing must not take most of the time of the tests
    /** @type {(() => { method: string, pattern: string, admin: boolean }[]) | undefined} filled in by the service */
    routes: undefined,
    onUnexpected(/** @type {http.IncomingMessage} */ req) {
      if (!quiet) failures.set(req.socket.remotePort ?? 0, logs.at(-1) ?? '');
    },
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
  /**
   * An unexpected error of the service is a defect of the project's code, never something a test should have to guess
   * at: the request then fails with what the service logged, so that the failing test names the cause ("no such table:
   * notes") and not only "500 !== 200". A 500 that a route answers itself is an answer like any other. A test that
   * causes an unexpected error on purpose starts its service with `quiet`.
   * @param {string} method @param {string} target path with query @param {RequestOptions} [options]
   */
  const request = async (method, target, options = {}) => {
    const { answer, port = 0 } = await send(url, method, target, options);
    const logged = failures.get(port);
    failures.delete(port);
    const missing = unanswered.splice(0);
    if (missing.length > 0) throw new Error(`${method} ${target}: ${missing.join('\n')}`);
    if (answer.status !== 500 || logged === undefined) return answer;
    throw new Error(`${method} ${target}: the service failed while it answered (status 500). This is a defect in `
      + `the project's code, not in the test. What the service logged:\n${serverErrorDigest(logged.trim())}\n`
      + 'If the test causes this error on purpose, start its service with '
      + 'startTestService(createApp, { quiet: true }): then the answer is returned.');
  };
  return {
    url,
    request,
    close,
    logs,
    adminPassword,
    /** The routes of the service, as registered: `{ method, pattern, admin }`. */
    routes: () => hooks.routes?.() ?? [],
    /**
     * What another service answers when a feature asks it with `outside()`: `site.outside('https://api.example.com/',
     * (request) => ({ status: 200, json: { id: 1 } }))`. The request has `method`, `url`, `headers` and `body`. With
     * null in place of the function the service cannot be reached. Of several addresses that fit the longest counts.
     */
    outside: standIns.register,
    /** What was asked so far, answered or not: `{ method, url, body }`. */
    outsideCalls: standIns.calls,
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
