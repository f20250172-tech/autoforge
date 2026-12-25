// @ts-check
/**
 * Smoke test: `npm run smoke`. Starts the real app with its real site.config.json on a free port, with a temporary data
 * folder and the demo WhatsApp connection, plays a visitor and the owner over HTTP, and exits with 0 only when every
 * check passes. Nothing leaves this computer and the real data is not touched.
 *
 * `node scripts/smoke.js --url http://localhost:8080` checks a copy that is already running, e.g. a fresh container.
 * It reads ADMIN_USERNAME and ADMIN_PASSWORD of that copy from the environment. It creates a test customer and an order
 * there, so it refuses to run unless WhatsApp is in demo mode. The copy needs an owner number (OWNER_WHATSAPP).
 *
 * To cover a new feature add an entry to `CHECKS`; a check fails by throwing. Later checks use what earlier ones
 * stored in `state`.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/log.js';
import { errorMessage, escapeHtml, isPlainObject } from '../src/util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Programs do not count as visitors, so the checks introduce themselves as a normal browser. */
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
  + 'Chrome/143.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 10_000;
const DELIVERY_TIMEOUT_MS = 8_000;
/** Leaves the app the 8 seconds it may take to stop within a minute. */
const TOTAL_TIMEOUT_MS = 48_000;

/** Numbers and names reserved for examples; they belong to nobody. */
const CUSTOMER = Object.freeze({ name: 'Smoke Test', phone: '+1 202 555 0143' });
const OWNER = '+12025550100';

/**
 * @typedef {{ status: number, headers: Headers, text: string, json: any }} Answer
 * @typedef {(method: string, url: string, options?: { body?: unknown }) => Promise<Answer>} Call
 *
 * @typedef {object} SmokeContext
 * @property {string} base
 * @property {{ username: string, password: string }} admin
 * @property {import('../src/config.js').SiteConfig} config
 * @property {readonly string[]} secrets   values that no answer may contain
 * @property {Call} visitor                requests of a visitor's browser
 * @property {Call} staff                  requests of the owner's browser, with CSRF token after the sign-in
 * @property {Record<string, any>} state   what earlier checks found out
 *
 * @typedef {{ name: string, run: (ctx: SmokeContext) => Promise<void> }} Check
 * @typedef {{ name: string, ok: boolean, ms: number, error: string }} CheckResult
 */

/**
 * A browser with its own cookies.
 * @param {string} base @param {AbortSignal} deadline @param {() => string} [csrf] @returns {Call}
 */
function createBrowser(base, deadline, csrf = () => '') {
  /** @type {Map<string, string>} */
  const cookies = new Map();
  return async (method, url, { body } = {}) => {
    const token = csrf();
    const res = await fetch(base + url, {
      method,
      headers: {
        'user-agent': BROWSER,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookies.size > 0 ? { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
        ...(token && method !== 'GET' ? { 'x-csrf-token': token } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.any([deadline, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';');
      const eq = pair.indexOf('=');
      if (attributes.some((a) => /^\s*max-age=0\s*$/i.test(a))) cookies.delete(pair.slice(0, eq));
      else cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    const text = await res.text();
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { status: res.status, headers: res.headers, text, json: isJson && text ? JSON.parse(text) : undefined };
  };
}

/** @param {Answer} answer @param {number} [status] @returns {Answer} */
function expectStatus(answer, status = 200) {
  if (answer.status !== status) {
    const detail = String(answer.json?.error?.message ?? '');
    throw new Error(`expected HTTP ${status}, got ${answer.status}${detail ? `: ${detail}` : ''}`);
  }
  return answer;
}

/**
 * Items of an admin list.
 * @param {SmokeContext} ctx @param {string} url @returns {Promise<any[]>}
 */
async function listItems(ctx, url) {
  const { json } = expectStatus(await ctx.staff('GET', url));
  assert.ok(Array.isArray(json?.items), `${url} must answer { items, total }`);
  return json.items;
}

/** Order codes are shown with a dash and stored without. @param {unknown} code */
const bareCode = (code) => String(code ?? '').replace('-', '').toUpperCase();

/**
 * Wait for a WhatsApp message in the outbox.
 * @param {SmokeContext} ctx @param {string} what @param {(message: any) => boolean} matches
 */
async function waitForMessage(ctx, what, matches) {
  const deadline = Date.now() + DELIVERY_TIMEOUT_MS;
  for (;;) {
    const items = await listItems(ctx, '/admin/api/whatsapp/messages?limit=100');
    const found = items.filter((item) => item.direction === 'out' && matches(item));
    if (found.some((item) => item.status === 'simulated')) return;
    if (Date.now() > deadline) {
      assert.fail(found.length > 0 ? `${what} is "${found[0].status}" instead of "simulated": ${found[0].error ?? ''}`
        : `${what} is not in the WhatsApp outbox`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** @param {unknown} value @param {(setting: Record<string, any>) => void} visit  called for every secret setting */
function eachSecret(value, visit) {
  if (Array.isArray(value)) value.forEach((item) => eachSecret(item, visit));
  if (!isPlainObject(value)) return;
  if (value.secret === true && 'value' in value) visit(value);
  Object.values(value).forEach((item) => eachSecret(item, visit));
}

/** In the order in which they build on each other. @type {readonly Check[]} */
export const CHECKS = Object.freeze([
  {
    name: 'health check answers',
    async run({ visitor }) {
      const { json } = expectStatus(await visitor('GET', '/healthz'));
      assert.equal(json.ok, true);
      assert.equal(json.db, 'ok');
    },
  },
  {
    name: 'home page shows the business and carries the security headers',
    async run({ visitor, config, state }) {
      const { headers, text } = expectStatus(await visitor('GET', '/'));
      assert.match(headers.get('content-type') ?? '', /^text\/html/);
      assert.ok(text.includes(escapeHtml(config.business.name)), 'the business name is missing');
      assert.match(headers.get('content-security-policy') ?? '', /default-src 'self'/);
      assert.equal(headers.get('x-content-type-options'), 'nosniff');
      state.home = text;
    },
  },
  {
    name: 'theme, styles and scripts of the home page load',
    async run({ visitor, config, state }) {
      const theme = expectStatus(await visitor('GET', '/theme.css'));
      assert.match(theme.headers.get('content-type') ?? '', /^text\/css/);
      assert.ok(theme.text.toLowerCase().includes(config.brand.primaryColor.toLowerCase()), 'the brand colour is missing');
      const files = [...String(state.home ?? '').matchAll(/(?:href|src)="(\/assets\/[^"#]+)"/g)].map(([, url]) => url);
      assert.ok(files.length > 0, 'the home page uses no file from /assets/');
      for (const file of new Set(files)) expectStatus(await visitor('GET', file.replaceAll('&amp;', '&')));
    },
  },
  {
    name: 'tracking page, privacy page and admin page open; unknown addresses answer 404',
    async run({ visitor }) {
      for (const page of ['/track', '/privacy', '/admin/']) {
        const { headers } = expectStatus(await visitor('GET', page));
        assert.match(headers.get('content-type') ?? '', /^text\/html/, page);
      }
      expectStatus(await visitor('GET', '/no-such-page'), 404);
      assert.equal(expectStatus(await visitor('GET', '/api/no-such-thing'), 404).json?.error?.code, 'not_found');
    },
  },
  {
    name: 'a visit is recorded',
    async run({ visitor }) {
      const first = expectStatus(await visitor('POST', '/api/visit', { body: { path: '/' } }));
      assert.equal(first.json.isNew, true, 'the first visit must count as new');
      const second = expectStatus(await visitor('POST', '/api/visit', { body: { path: '/track' } }));
      assert.equal(second.json.isNew, false, 'the visitor was not recognised again');
    },
  },
  {
    name: 'the chat greets and answers',
    async run({ visitor, config, state }) {
      if (!config.chat.enabled) {
        // Switched off in site.config.json: then it must really be off.
        expectStatus(await visitor('GET', '/api/chat'), 404);
        state.conversationId = null;
        return;
      }
      const opened = expectStatus(await visitor('GET', '/api/chat'));
      assert.ok(opened.json.messages.length > 0, 'the greeting is missing');
      state.conversationId = opened.json.conversation.id;
      const body = { text: 'What do you offer?', clientId: `smoke-${randomBytes(6).toString('hex')}` };
      const sent = expectStatus(await visitor('POST', '/api/chat/messages', { body }));
      assert.ok(sent.json.replies.some((/** @type {any} */ reply) => reply.body?.trim() || reply.text?.trim()),
        'there is no reply');
    },
  },
  {
    name: 'the order form creates an order that can be tracked',
    async run({ visitor, config, state }) {
      const body = {
        ...CUSTOMER, kind: 'order', offeringKey: config.offerings[0].key, message: 'Smoke test order', consent: true,
      };
      const { json } = expectStatus(await visitor('POST', '/api/interest', { body }));
      assert.match(json.orderCode ?? '', /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      state.code = json.orderCode;
      const tracking = expectStatus(await visitor('GET', `/api/orders/track?code=${state.code}`)).json;
      assert.equal(tracking.status, config.orderStages[0].key);
      assert.ok(!JSON.stringify(tracking).includes(CUSTOMER.name), 'the tracking shows personal data');
    },
  },
  {
    name: 'a form without consent is refused',
    async run({ visitor }) {
      const answer = await visitor('POST', '/api/interest', { body: { ...CUSTOMER, kind: 'inquiry', consent: false } });
      assert.ok(expectStatus(answer, 400).json?.error?.fields?.consent);
    },
  },
  {
    name: 'the admin area is closed without a login',
    async run({ visitor }) {
      for (const page of ['me', 'overview', 'customers', 'settings', 'export/customers.csv']) {
        expectStatus(await visitor('GET', `/admin/api/${page}`), 401);
      }
    },
  },
  {
    name: 'a wrong password is refused, the right one signs in',
    async run({ staff, admin, state }) {
      expectStatus(await staff('POST', '/admin/api/login', { body: { ...admin, password: 'wrong-password' } }), 401);
      state.csrf = expectStatus(await staff('POST', '/admin/api/login', { body: admin })).json.csrf;
      assert.equal(expectStatus(await staff('GET', '/admin/api/me')).json?.admin?.username, admin.username);
    },
  },
  {
    name: 'changes need the CSRF token',
    async run({ staff, state }) {
      const { csrf } = state;
      state.csrf = '';
      try {
        expectStatus(await staff('POST', '/admin/api/logout'), 403);
        expectStatus(await staff('PUT', '/admin/api/settings', { body: {} }), 403);
      } finally {
        state.csrf = csrf;
      }
    },
  },
  {
    name: 'the overview opens',
    async run({ staff }) {
      const { json } = expectStatus(await staff('GET', '/admin/api/overview'));
      assert.ok(isPlainObject(json));
    },
  },
  {
    name: 'the inbox contains the chat',
    async run(ctx) {
      const items = await listItems(ctx, '/admin/api/conversations?limit=100');
      if (ctx.state.conversationId === null) return; // the chat is switched off; the inbox itself opened
      assert.ok(items.some(({ id }) => id === ctx.state.conversationId), 'the conversation is missing');
    },
  },
  {
    name: 'an order moves to the next stage and the customer sees it',
    async run(ctx) {
      const { staff, visitor, config, state } = ctx;
      const orders = await listItems(ctx, '/admin/api/orders?limit=100');
      const order = orders.find(({ code }) => bareCode(code) === bareCode(state.code));
      assert.ok(order, `the order ${state.code} is not in the list`);
      const next = config.orderStages[1];
      const body = { status: next.key, note: 'Smoke test note', notifyCustomer: true };
      expectStatus(await staff('POST', `/admin/api/orders/${order.id}/status`, { body }));
      const tracking = expectStatus(await visitor('GET', `/api/orders/track?code=${state.code}`)).json;
      assert.equal(tracking.status, next.key);
      assert.equal(tracking.events[0]?.note, 'Smoke test note');
    },
  },
  {
    name: 'the owner alert and the customer update are in the WhatsApp outbox (simulated)',
    async run(ctx) {
      const { staff, state } = ctx;
      // What is sent depends on the notification settings of this site; both directions are checked.
      const { notifications } = expectStatus(await staff('GET', '/admin/api/settings')).json;
      /** @param {any} message */
      const isAlert = (message) => message.purpose === 'owner_alert' && message.body.includes(state.code);
      /** @param {any} message */
      const isUpdate = (message) => message.purpose === 'customer_update' && message.body.includes('Smoke test note');
      if (notifications['owner.order'].value) await waitForMessage(ctx, 'the alert to the owner about the order', isAlert);
      if (notifications['customer.orderUpdates'].value) await waitForMessage(ctx, 'the update for the customer', isUpdate);
      const sent = await listItems(ctx, '/admin/api/whatsapp/messages?limit=100');
      if (!notifications['owner.order'].value) assert.ok(!sent.some(isAlert), 'an alert was sent although alerts about orders are off');
      if (!notifications['customer.orderUpdates'].value) {
        assert.ok(!sent.some(isUpdate), 'the customer got an update although updates are switched off');
      }
    },
  },
  {
    name: 'the settings hide secrets',
    async run({ staff, secrets }) {
      const { json, text } = expectStatus(await staff('GET', '/admin/api/settings'));
      let count = 0;
      eachSecret(json, ({ value }) => {
        count++;
        assert.match(String(value), /^(?:••••.{0,4})?$/su, 'a secret is not masked');
      });
      assert.ok(count > 0, 'the answer names no secret setting');
      for (const secret of secrets) assert.ok(!text.includes(secret), 'the answer contains a secret');
    },
  },
  {
    name: 'signing out ends the session',
    async run({ staff }) {
      expectStatus(await staff('POST', '/admin/api/logout'));
      expectStatus(await staff('GET', '/admin/api/me'), 401);
    },
  },
]);

/**
 * @param {Pick<SmokeContext, 'base' | 'admin' | 'config'> & Partial<Pick<SmokeContext, 'secrets'>>} target
 * @returns {SmokeContext} requests fail once the total time is used up, so a run always ends
 */
export function createSmokeContext({ base, admin, config, secrets = [] }) {
  /** @type {Record<string, any>} */
  const state = {};
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
  return {
    base, admin, config, secrets, state,
    visitor: createBrowser(base, deadline),
    staff: createBrowser(base, deadline, () => state.csrf ?? ''),
  };
}

/**
 * Run all checks, also after a failure, and print one line per check.
 * @param {SmokeContext} ctx
 * @param {(line: string) => void} [print]
 * @returns {Promise<CheckResult[]>}
 */
export async function runChecks(ctx, print = () => {}) {
  /** @type {CheckResult[]} */
  const results = [];
  for (const { name, run } of CHECKS) {
    const started = Date.now();
    let error = '';
    try {
      await run(ctx);
    } catch (err) {
      error = errorMessage(err) || 'failed';
    }
    const ms = Date.now() - started;
    results.push({ name, ok: error === '', ms, error });
    print(error === '' ? `  ok    ${name} (${ms} ms)` : `  FAIL  ${name}\n        ${error.replaceAll('\n', '\n        ')}`);
  }
  return results;
}

/** @param {CheckResult[]} results @returns {boolean} */
function report(results) {
  const failed = results.filter(({ ok }) => !ok).length;
  console.log(failed === 0 ? `Smoke test passed: ${results.length} checks.`
    : `Smoke test FAILED: ${failed} of ${results.length} checks.`);
  return failed === 0;
}

/** @returns {Promise<boolean>} */
async function checkOwnCopy() {
  const admin = { username: 'smoke-admin', password: randomBytes(12).toString('hex') };
  const secret = `smoke-secret-${randomBytes(12).toString('hex')}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-smoke-'));
  /** @type {import('../src/app.js').App | undefined} */
  let app;
  try {
    app = await createApp({
      dataDir,
      env: {
        ADMIN_USERNAME: admin.username,
        ADMIN_PASSWORD: admin.password,
        WHATSAPP_DRIVER: 'mock',
        OWNER_WHATSAPP: OWNER,
        CALLMEBOT_API_KEY: secret,
      },
      port: 0,
      host: '127.0.0.1',
      logger: createLogger({ level: 'warn' }),
      fetch: async () => {
        throw new Error('The smoke test must not use the network');
      },
    });
    const { url } = await app.start();
    console.log(`Smoke test against ${url}`);
    return report(await runChecks(createSmokeContext({
      base: url, admin, config: app.config, secrets: [secret, admin.password],
    }), console.log));
  } finally {
    await app?.stop();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

/** @param {string} url @returns {Promise<boolean>} */
async function checkRunningCopy(url) {
  const { ADMIN_USERNAME = 'admin', ADMIN_PASSWORD = '' } = process.env;
  if (!ADMIN_PASSWORD) throw new Error('Set ADMIN_PASSWORD to the password of the running copy.');
  const target = {
    base: new URL(url).origin,
    admin: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
    config: loadConfig(path.join(ROOT, 'site.config.json')),
    secrets: [ADMIN_PASSWORD],
  };
  const probe = createSmokeContext(target);
  const login = expectStatus(await probe.staff('POST', '/admin/api/login', { body: target.admin }));
  probe.state.csrf = login.json.csrf;
  const { json } = expectStatus(await probe.staff('GET', '/admin/api/whatsapp/status'));
  await probe.staff('POST', '/admin/api/logout');
  if (json?.driver !== 'mock') throw new Error('This copy is connected to WhatsApp; people could get messages. Stopped.');
  if (!json.ownerConfigured) throw new Error('This copy has no owner number. Start it with OWNER_WHATSAPP set.');
  console.log(`Smoke test against ${target.base}`);
  return report(await runChecks(createSmokeContext(target), console.log));
}

async function main() {
  const { values } = parseArgs({ options: { url: { type: 'string' } } });
  const passed = values.url === undefined ? await checkOwnCopy() : await checkRunningCopy(values.url);
  process.exitCode = passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`Smoke test FAILED: ${errorMessage(err)}`);
    process.exitCode = 1;
  });
}
