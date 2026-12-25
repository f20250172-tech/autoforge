// @ts-check
/**
 * Test toolkit. Every test of this project builds on this file.
 *
 *   import { startTestApp, loginAsAdmin } from './helpers.js';
 *
 *   test('…', async (t) => {
 *     const site = await startTestApp({ clock: 1_700_000_000_000 });   // fake clock; leave out for the real one
 *     t.after(site.close);                                             // stops the app, deletes the data folder
 *
 *     const res = await site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar: site.jar });
 *     assert.equal(res.status, 200);
 *     assert.equal(res.json.isNew, true);
 *
 *     site.clock.advance(60_000);                                      // rate limits, expiry …
 *     await site.app.jobs.runNow('some.job');                          // jobs never need waiting
 *
 *     const admin = await loginAsAdmin(site);                          // { cookieJar, csrf, headers }
 *     await site.request('PATCH', '/admin/api/orders/1', { ...admin, body: { title: 'x' } });
 *
 *     const events = await site.sse('/api/chat/stream', { cookieJar: site.jar });
 *     const { data } = await events.waitFor('message');
 *   });
 *
 * Every app has its own temporary data folder and a free port. The network is closed: `app.fetch` rejects unless the
 * test passes `fetch: async (url, init) => new Response(…)`. Log lines are collected in `site.logs`, not printed;
 * assert on them when a test expects an error, and use `site.errors()` to assert that nothing failed unnoticed.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/log.js';

/** Admin account of every test app. */
export const ADMIN = Object.freeze({ username: 'admin', password: 'test-password-123' });

/** Far below any real strength: hashing must not dominate the run time of the tests. */
export const FAST_COST = Object.freeze({ N: 1024, r: 8, p: 1 });

/** Smallest valid site configuration. @param {Record<string, any>} [overrides] top-level sections to replace */
export function minimalConfig(overrides = {}) {
  return {
    business: { name: 'Test Shop' },
    offerings: [{ key: 'table', name: 'Tables', priceFrom: 100 }],
    ...overrides,
  };
}

/** @typedef {{ now(): number, advance(ms: number): number, set(ms: number): void }} FakeClock */

/** @param {number} [start] epoch milliseconds @returns {FakeClock} */
export function createFakeClock(start = 1_700_000_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms) => (now += ms),
    set: (ms) => {
      now = ms;
    },
  };
}

/** Real time. Moving it is a mistake in the test, so it fails loudly instead of doing nothing. @returns {FakeClock} */
function realClock() {
  const refuse = () => {
    throw new Error('This test uses the real clock; pass { clock: true } to startTestApp to control the time');
  };
  return { now: () => Date.now(), advance: refuse, set: refuse };
}

/** @param {string} [prefix] @returns {string} a new empty folder; delete it with `removeDir` */
export function tempDir(prefix = 'site-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** @param {string} dir */
export function removeDir(dir) {
  // Windows keeps files locked for a moment after they are closed.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

/**
 * Poll until `check` returns something truthy. For real I/O only; time-dependent logic belongs on the fake clock.
 * @template T
 * @param {() => T | Promise<T>} check
 * @param {{ timeoutMs?: number, what?: string }} [options]
 * @returns {Promise<NonNullable<T>>}
 */
export async function waitUntil(check, { timeoutMs = 3000, what = 'the expected state' } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return /** @type {NonNullable<T>} */ (value);
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Remembers cookies like a browser (name, value, deletion and path; one host only). */
export class CookieJar {
  /** @type {Map<string, { value: string, path: string }>} */
  #cookies = new Map();

  /** @param {string | string[] | undefined} setCookie `Set-Cookie` header(s) of a response */
  store(setCookie) {
    for (const line of [setCookie ?? []].flat()) {
      const [pair, ...attributes] = line.split(';').map((part) => part.trim());
      const eq = pair.indexOf('=');
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      /** @param {string} key */
      const attribute = (key) => attributes.find((a) => a.toLowerCase().startsWith(`${key}=`))?.slice(key.length + 1);
      if (attribute('max-age') === '0') this.#cookies.delete(name);
      else this.#cookies.set(name, { value, path: attribute('path') ?? '/' });
    }
  }

  /** @param {string} requestPath @returns {string} value of the `Cookie` header, '' when there is none */
  header(requestPath = '/') {
    const pathname = requestPath.split('?')[0];
    return [...this.#cookies]
      .filter(([, c]) => c.path === '/' || pathname === c.path || pathname.startsWith(`${c.path}/`))
      .map(([name, c]) => `${name}=${c.value}`)
      .join('; ');
  }

  /** @param {string} name @returns {string | undefined} */
  get(name) {
    const cookie = this.#cookies.get(name);
    return cookie && decodeURIComponent(cookie.value);
  }

  /** @param {string} name @param {string} value */
  set(name, value) {
    this.#cookies.set(name, { value: encodeURIComponent(value), path: '/' });
  }

  clear() {
    this.#cookies.clear();
  }
}

/**
 * @typedef {object} RequestOptions
 * @property {unknown} [body]                    objects are sent as JSON; strings and buffers as they are
 * @property {Record<string, string>} [headers]
 * @property {CookieJar} [cookieJar]             cookies are sent and new ones are remembered
 *
 * @typedef {object} TestResponse
 * @property {number} status
 * @property {http.IncomingHttpHeaders} headers
 * @property {Buffer} bytes
 * @property {string} text
 * @property {any} json                          parsed body; undefined when it is not JSON
 */

/**
 * One HTTP request on its own connection. The path is sent exactly as given (fetch would normalise `..` away) and
 * redirects are not followed.
 * @param {string} baseUrl
 * @param {string} method
 * @param {string} requestPath
 * @param {RequestOptions} [options]
 * @returns {Promise<TestResponse>}
 */
export function httpRequest(baseUrl, method, requestPath, { body, headers = {}, cookieJar } = {}) {
  const { hostname, port } = new URL(baseUrl);
  /** @type {Record<string, string | number>} */
  const allHeaders = {};
  /** @type {string | Uint8Array | undefined} */
  let payload;
  if (typeof body === 'string' || body instanceof Uint8Array) payload = body;
  else if (body !== undefined) {
    payload = JSON.stringify(body);
    allHeaders['content-type'] = 'application/json';
  }
  if (payload !== undefined) allHeaders['content-length'] = Buffer.byteLength(payload);
  const cookies = cookieJar?.header(requestPath);
  if (cookies) allHeaders.cookie = cookies;
  for (const [name, value] of Object.entries(headers)) allHeaders[name.toLowerCase()] = value;

  return new Promise((resolve, reject) => {
    const target = { hostname, port, method, path: requestPath, headers: allHeaders, agent: false };
    const req = http.request(target, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        cookieJar?.store(res.headers['set-cookie']);
        const bytes = Buffer.concat(chunks);
        const text = bytes.toString('utf8');
        let json;
        if (String(res.headers['content-type']).includes('json') && text !== '') json = JSON.parse(text);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, bytes, text, json });
      });
    });
    req.setTimeout(10_000, () => req.destroy(new Error(`${method} ${requestPath}: no answer within 10 s`)));
    req.on('error', reject);
    req.end(payload);
  });
}

/** @typedef {{ event: string, data: any }} SseEvent */

/** Collects the events of one server-sent event stream. Create it with `site.sse()` or `openSse()`. */
export class SseClient {
  /** @param {http.ClientRequest} req @param {http.IncomingMessage} res */
  constructor(req, res) {
    this.status = res.statusCode ?? 0;
    this.headers = res.headers;
    /** @type {SseEvent[]} all events so far */
    this.events = [];
    /** @type {string[]} heartbeats and other comments */
    this.comments = [];
    /** Whether the server's first event has arrived: it shows a browser that the stream gets through. */
    this.greeted = false;
    /** Whether the server or the client ended the stream. */
    this.closed = false;
    /** Number of events already handed out by `waitFor`. */
    this.taken = 0;
    let buffer = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
        this.#block(buffer.slice(0, end));
        buffer = buffer.slice(end + 2);
      }
    });
    const ended = () => {
      this.closed = true;
    };
    res.on('close', ended);
    res.on('error', ended);
    req.on('error', ended);
    this.close = () => {
      req.destroy();
    };
  }

  /** @param {string} block */
  #block(block) {
    let event = 'message';
    /** @type {string[]} */
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) this.comments.push(line.slice(1).trim());
      else if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (data.length === 0) return;
    // The greeting of the server belongs to the connection, like its comments, not to what a test waits for.
    if (event === 'ready') this.greeted = true;
    else this.events.push({ event, data: JSON.parse(data.join('\n')) });
  }

  /**
   * Next event that was not returned by an earlier `waitFor` and matches; skipped events count as handed out.
   * @param {string | ((event: SseEvent) => boolean)} match event name or condition
   * @param {{ timeoutMs?: number }} [options]
   * @returns {Promise<SseEvent>}
   */
  async waitFor(match, options = {}) {
    const fits = typeof match === 'string' ? (/** @type {SseEvent} */ e) => e.event === match : match;
    return waitUntil(() => {
      const index = this.events.findIndex((e, i) => i >= this.taken && fits(e));
      if (index < 0) return null;
      this.taken = index + 1;
      return this.events[index];
    }, { ...options, what: `the event ${typeof match === 'string' ? `"${match}"` : ''}` });
  }

  /** Resolves when the stream has ended. */
  async waitForClose() {
    await waitUntil(() => this.closed, { what: 'the end of the event stream' });
  }
}

/**
 * Open an event stream. Also resolves for error answers: check `status`.
 * @param {string} baseUrl @param {string} requestPath @param {Pick<RequestOptions, 'headers' | 'cookieJar'>} [options]
 * @returns {Promise<SseClient>}
 */
export function openSse(baseUrl, requestPath, { headers = {}, cookieJar } = {}) {
  const { hostname, port } = new URL(baseUrl);
  const cookie = cookieJar?.header(requestPath);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname, port, path: requestPath, agent: false,
      headers: { accept: 'text/event-stream', ...(cookie ? { cookie } : {}), ...headers },
    }, (res) => {
      cookieJar?.store(res.headers['set-cookie']);
      resolve(new SseClient(req, res));
    });
    req.on('error', reject);
    req.end();
  });
}

/** @typedef {{ level: string, message: string, fields: Record<string, any> }} LogEntry */

/**
 * @typedef {object} TestSite
 * @property {import('../src/app.js').App} app
 * @property {string} url
 * @property {FakeClock} clock       can be moved only when the `clock` option was given
 * @property {string} dataDir
 * @property {CookieJar} jar         an empty jar for the common case of a single visitor
 * @property {LogEntry[]} logs
 * @property {() => LogEntry[]} errors   entries of level `error`
 * @property {(method: string, path: string, options?: RequestOptions) => Promise<TestResponse>} request
 * @property {(path: string, options?: Pick<RequestOptions, 'headers' | 'cookieJar'>) => Promise<SseClient>} sse
 * @property {() => Promise<void>} close safe to call twice; pass it to `t.after`
 */

/**
 * Start a complete app for one test.
 * @param {object} [overrides]
 * @param {unknown} [overrides.config]    default: `minimalConfig()`
 * @param {Record<string, string>} [overrides.env] raw variables, merged over the test admin account
 * @param {number | true | FakeClock} [overrides.clock] fake clock: start time, `true` for a fixed one, or your own
 * @param {typeof fetch} [overrides.fetch]
 * @param {number} [overrides.heartbeatMs]
 * @param {number} [overrides.stopGraceMs] how long `close` waits for unfinished work
 * @param {(app: import('../src/app.js').App) => void | Promise<void>} [overrides.setup]
 *   called before the server listens, e.g. to register extra routes or listeners
 * @returns {Promise<TestSite>}
 */
export async function startTestApp(overrides = {}) {
  const dataDir = tempDir();
  /** @type {LogEntry[]} */
  const logs = [];
  const { clock: wanted } = overrides;
  const clock = wanted === undefined ? realClock()
    : typeof wanted === 'object' ? wanted : createFakeClock(wanted === true ? undefined : wanted);

  /** @type {import('../src/app.js').App | undefined} */
  let app;
  /** @type {SseClient[]} */
  const streams = [];
  let closing = /** @type {Promise<void> | null} */ (null);
  const close = () => {
    closing ??= (async () => {
      for (const stream of streams) stream.close();
      await app?.stop();
      removeDir(dataDir);
    })();
    return closing;
  };

  try {
    app = await createApp({
      dataDir,
      config: overrides.config ?? minimalConfig(),
      env: { ADMIN_USERNAME: ADMIN.username, ADMIN_PASSWORD: ADMIN.password, ...overrides.env },
      clock,
      fetch: overrides.fetch ?? (async (input) => {
        throw new Error(`Tests have no network; pass a fake fetch to startTestApp (wanted: ${input})`);
      }),
      logger: createCollectingLogger(logs),
      host: '127.0.0.1',
      port: 0,
      heartbeatMs: overrides.heartbeatMs,
      stopGraceMs: overrides.stopGraceMs,
      passwordCost: FAST_COST,
    });
    await overrides.setup?.(app);
    const { url } = await app.start();
    return {
      app,
      url,
      clock,
      dataDir,
      jar: new CookieJar(),
      logs,
      errors: () => logs.filter((entry) => entry.level === 'error'),
      request: (method, requestPath, options) => httpRequest(url, method, requestPath, options),
      async sse(requestPath, options) {
        const stream = await openSse(url, requestPath, options);
        streams.push(stream);
        return stream;
      },
      close,
    };
  } catch (err) {
    await close();
    throw err;
  }
}

/** @param {LogEntry[]} logs @param {Record<string, unknown>} [bindings] @returns {import('../src/log.js').Logger} */
export function createCollectingLogger(logs, bindings = {}) {
  // The real formatter runs too, so that a value it cannot handle shows up in tests.
  const real = createLogger({ level: 'debug', stream: { write: () => true } });
  /** @param {'debug' | 'info' | 'warn' | 'error'} level @returns {import('../src/log.js').LogMethod} */
  const method = (level) => (message, fields) => {
    const all = { ...bindings, ...fields };
    logs.push({ level, message, fields: all });
    real[level](message, all);
  };
  return {
    debug: method('debug'),
    info: method('info'),
    warn: method('warn'),
    error: method('error'),
    child: (extra) => createCollectingLogger(logs, { ...bindings, ...extra }),
  };
}

/**
 * Sign in as the test admin. Spread the result into `request` options.
 * @param {Pick<TestSite, 'request'>} site
 * @param {{ username?: string, password?: string }} [credentials]
 * @returns {Promise<{ cookieJar: CookieJar, csrf: string, headers: Record<string, string> }>}
 */
export async function loginAsAdmin(site, credentials = {}) {
  const cookieJar = new CookieJar();
  const res = await site.request('POST', '/admin/api/login', { body: { ...ADMIN, ...credentials }, cookieJar });
  if (res.status !== 200) throw new Error(`Admin login failed with ${res.status}: ${res.text}`);
  return { cookieJar, csrf: res.json.csrf, headers: { 'x-csrf-token': res.json.csrf } };
}
