// @ts-check
/**
 * Composition root: builds the `App`, runs migrations and installs the modules (SPEC §1 "Module system").
 *
 * `createApp()` opens the database and registers everything but starts nothing. `start()` listens and starts the
 * background jobs; `stop()` undoes both and closes the database.
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as adminApi from './api/admin.js';
import * as publicApi from './api/public.js';
import * as auth from './auth.js';
import * as backup from './backup.js';
import * as chatEngine from './chat/engine.js';
import * as chatRoutes from './chat/routes.js';
import { loadConfig, normalizeConfig } from './config.js';
import * as customers from './customers.js';
import { openDb } from './db.js';
import * as smtp from './email/smtp.js';
import { loadEnv } from './env.js';
import { createEventBus, pruneEventLog } from './events.js';
import { createRouter } from './http/router.js';
import { clientIp, createRateLimiter, hashIp, ipRateKey, ipWideKey, isHttps } from './http/security.js';
import { createSseHub } from './http/sse.js';
import { createJobs } from './jobs.js';
import * as kb from './kb.js';
import { createLogger } from './log.js';
import * as notify from './notify/index.js';
import * as orders from './orders.js';
import * as pages from './pages/index.js';
import { migrate } from './schema.js';
import { createSettings } from './settings.js';
import { ConfigError, errorMessage, randomToken, readTextFile } from './util.js';
import * as visitors from './visitors.js';
import * as whatsapp from './whatsapp/index.js';
import * as whatsappWebhook from './whatsapp/webhook.js';

/**
 * @typedef {object} App
 * @property {Readonly<import('./config.js').SiteConfig>} config  normalised site.config.json (frozen)
 * @property {Readonly<import('./env.js').Env>} env               settings from the environment (frozen); the ones that
 *   admins can change must be read through `settings.effective(section)`
 * @property {import('./db.js').Db} db
 * @property {{ now(): number }} clock
 * @property {import('./log.js').Logger} log
 * @property {import('./events.js').EventBus} bus                 emit(type, payload) / on(type, fn)
 * @property {import('./http/router.js').Router} router           get/post/patch/put/delete(path, ...handlers)
 * @property {import('./http/sse.js').SseHub} sse                 channel(name).send(event, data) ;
 *   subscribe(req, res, channelNames)
 * @property {import('./jobs.js').Jobs} jobs                      every(name, ms, fn) ; runNow(name)
 * @property {import('./settings.js').Settings} settings          get / set / effective(section) / publicView()
 * @property {import('./http/security.js').RateLimiter} limiter   shared; use with `rateLimit(app.limiter, name, rule)`
 * @property {Record<string, any>} services
 * @property {typeof fetch} fetch                                 always use this one, never the global
 * @property {string | null} dataDir                              absolute path; null with an in-memory database
 * @property {string} rootDir                                     folder that holds public/, admin/ and server.js
 * @property {string} version                                     from package.json
 * @property {string} publicUrl                                   base of absolute links, no trailing slash
 * @property {import('./auth.js').ScryptCost | undefined} passwordCost
 * @property {(req: http.IncomingMessage) => import('./http/router.js').RequestInfo} requestInfo
 *   address, https flag and salted address hash of a request (also available as `ctx.ip`, `ctx.secure`, `ctx.ipHash`)
 * @property {(fn: () => void | Promise<void>) => void} onStart   run after the server listens; errors are only logged
 * @property {(fn: () => void | Promise<void>) => void} onStop    run during stop(), last registered first
 * @property {() => { username: string, password: string } | null} takeGeneratedAdmin
 *   the admin account generated at first start; returned once, then forgotten
 * @property {() => Promise<{ port: number, url: string }>} start
 * @property {() => Promise<void>} stop
 */

/**
 * @typedef {object} AppOptions
 * @property {string} [dataDir]      folder of the database, or `:memory:`; default `env.DATA_DIR`
 * @property {unknown} [config]      configuration object; default: read `configFile`
 * @property {string} [configFile]   default: site.config.json next to server.js
 * @property {Record<string, string | undefined> | Readonly<import('./env.js').Env>} [env]
 *   result of `loadEnv()`, or raw variables such as `{ TRUST_PROXY: '1' }`. When left out all defaults apply;
 *   `process.env` and `.env` are never read implicitly, so tests stay independent of the machine
 * @property {{ now(): number }} [clock]
 * @property {typeof fetch} [fetch]
 * @property {import('./log.js').Logger} [logger]
 * @property {number} [port]         overrides env.PORT; 0 picks a free port
 * @property {string} [host]         overrides env.HOST
 * @property {number} [heartbeatMs]  pause between SSE heartbeats
 * @property {import('./auth.js').ScryptCost} [passwordCost] cheaper password hashing for tests
 * @property {number} [stopGraceMs]  how long stop() waits in total for running work before it cuts it off
 */

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Fixed order; modules may rely on earlier ones only for core things (SPEC §1). */
const MODULES = [
  visitors, customers, kb, orders, chatEngine, whatsapp, notify, smtp, publicApi, chatRoutes, whatsappWebhook, adminApi,
  pages,
];

/** Docker kills a container 10 seconds after asking it to stop. */
const STOP_GRACE_MS = 8000;

/**
 * @param {AppOptions} [options]
 * @returns {Promise<App>}
 * @throws {ConfigError} for invalid settings or content; nothing is left open
 */
export async function createApp(options = {}) {
  const log = options.logger ?? createLogger();
  const clock = options.clock ?? Date;
  const env = isLoadedEnv(options.env) ? options.env : loadEnv({ env: options.env ?? {}, file: false });
  const onWarning = (/** @type {string} */ message) => log.warn(message);
  const config = options.config === undefined
    ? loadConfig(options.configFile ?? path.join(ROOT_DIR, 'site.config.json'), { onWarning })
    : normalizeConfig(options.config, { onWarning });

  const inMemory = options.dataDir === ':memory:';
  const dataDir = inMemory ? null : path.resolve(options.dataDir ?? env.DATA_DIR);
  const db = openDb(dataDir === null ? ':memory:' : path.join(dataDir, 'site.db'));
  try {
    migrate(db);
    const bus = createEventBus({ log, clock, db });
    const settings = createSettings({ db, env, config, bus, clock });
    return await assemble({ options, log, clock, env, config, dataDir, db, bus, settings });
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * @param {Pick<App, 'log' | 'clock' | 'env' | 'config' | 'dataDir' | 'db' | 'bus' | 'settings'>
 *   & { options: AppOptions }} parts
 * @returns {Promise<App>}
 */
async function assemble({ options, log, clock, env, config, dataDir, db, bus, settings }) {
  const requestInfo = createRequestInfo(settings, env.TRUST_PROXY);
  const router = createRouter({ log, requestInfo });
  const sse = createSseHub({ log, heartbeatMs: options.heartbeatMs });
  const jobs = createJobs({ log });
  const version = readVersion();
  const startedAt = clock.now();
  const host = options.host ?? env.HOST;
  let port = options.port ?? env.PORT;

  /** @type {(() => void | Promise<void>)[]} */
  const startHooks = [];
  /** @type {(() => void | Promise<void>)[]} */
  const stopHooks = [];
  /** @type {{ username: string, password: string } | null} */
  let generatedAdmin = null;
  /** @type {Promise<{ port: number, url: string }> | null} */
  let starting = null;
  /** @type {Promise<void> | null} */
  let stopping = null;
  /** @type {Promise<void> | null} */
  let startHooksDone = null;

  let activeRequests = 0;

  const server = http.createServer({
    requestTimeout: 60_000,
    // Longer than the usual 60 s of reverse proxies, which would otherwise reuse a connection we are just closing.
    keepAliveTimeout: 65_000,
  }, (req, res) => {
    activeRequests++;
    res.once('close', () => activeRequests--);
    void router.handle(req, res);
  });

  /** @param {(() => void | Promise<void>)[]} hooks @param {string} what */
  const runHooks = async (hooks, what) => {
    for (const hook of hooks) {
      try {
        await hook();
      } catch (err) {
        log.error(`A ${what} step failed: ${errorMessage(err)}`, { err });
      }
    }
  };

  const listen = async () => {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({ port, host }, () => {
        server.off('error', reject);
        resolve(undefined);
      });
    });
    server.on('error', (err) => log.error('The web server reported an error', { err }));
    port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    jobs.start();
    // Not awaited: connecting to WhatsApp may take long, and the web site must be up regardless.
    startHooksDone = runHooks(startHooks, 'start-up');
    return { port, url: `http://${displayHost(host)}:${port}` };
  };

  const shutDown = async () => {
    const deadline = Date.now() + (options.stopGraceMs ?? STOP_GRACE_MS);
    const left = () => Math.max(100, deadline - Date.now());
    await starting?.catch(() => {});
    // Listening ends first, so nothing new arrives while the rest is taken down.
    const closed = new Promise((resolve) => server.close(() => resolve(undefined)));
    sse.closeAll();
    // Kept-alive connections and those a browser opened in advance would hold the server for minutes, and
    // closeIdleConnections() overlooks the latter. So: cut everything as soon as no request is being answered.
    const closeUnused = () => {
      if (activeRequests === 0) server.closeAllConnections();
    };
    closeUnused();
    const closing = setInterval(closeUnused, 25);
    await within(left(), jobs.stopAll(), () => log.warn('A background job did not finish in time'));
    if (startHooksDone) {
      await within(left(), startHooksDone, () => log.warn('Start-up was still in progress while stopping'));
    }
    const hooks = runHooks([...stopHooks].reverse(), 'shutdown');
    await within(left(), hooks, () => log.warn('Shutdown steps took too long'));
    await within(left(), closed, () => server.closeAllConnections());
    await closed;
    clearInterval(closing);
    await within(left(), bus.idle(), () => log.warn('An event listener did not finish in time'));
    db.close();
  };

  /** @type {App} */
  const app = {
    config,
    env,
    db,
    clock,
    log,
    bus,
    router,
    sse,
    jobs,
    settings,
    limiter: createRateLimiter({ clock }),
    services: {},
    fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    dataDir,
    rootDir: ROOT_DIR,
    version,
    passwordCost: options.passwordCost,
    requestInfo,
    get publicUrl() {
      return env.explicit.includes('PUBLIC_URL') ? env.PUBLIC_URL : `http://localhost:${port}`;
    },
    onStart: (fn) => void startHooks.push(fn),
    onStop: (fn) => void stopHooks.push(fn),
    takeGeneratedAdmin() {
      const account = generatedAdmin;
      generatedAdmin = null;
      return account;
    },
    start() {
      if (stopping) return Promise.reject(new Error('This app was stopped; create a new one.'));
      starting ??= listen();
      return starting;
    },
    stop() {
      stopping ??= shutDown();
      return stopping;
    },
  };

  auth.install(app);
  jobs.every('events.prune', 60 * 60 * 1000, () => pruneEventLog(db));
  backup.install(app);
  installHealthCheck(app, startedAt);
  for (const module of MODULES) await module.install(app);

  const admin = await app.services.auth.ensureAdminUser(env);
  if (admin.generatedPassword) generatedAdmin = { username: admin.username, password: admin.generatedPassword };
  return app;
}

/** `GET /healthz`: 200 while the database answers, 503 otherwise. @param {App} app @param {number} startedAt */
function installHealthCheck(app, startedAt) {
  app.router.get('/healthz', (ctx) => {
    let db = 'ok';
    try {
      app.db.get('SELECT 1 AS ok');
    } catch {
      db = 'error';
    }
    let whatsappState = 'unconfigured';
    try {
      whatsappState = app.services.whatsapp?.status().state ?? whatsappState;
    } catch {
      whatsappState = 'error';
    }
    const uptimeSec = Math.max(0, Math.floor((app.clock.now() - startedAt) / 1000));
    ctx.json(
      db === 'ok' ? 200 : 503,
      { ok: db === 'ok', version: app.version, uptimeSec, db, whatsapp: whatsappState },
      { 'Cache-Control': 'no-store' },
    );
  });
}

/**
 * @param {import('./settings.js').Settings} settings
 * @param {import('./http/security.js').TrustProxy} trustProxy
 * @returns {App['requestInfo']}
 */
function createRequestInfo(settings, trustProxy) {
  let salt = settings.get('internal.ipSalt', '');
  if (typeof salt !== 'string' || salt === '') {
    salt = randomToken();
    settings.set('internal.ipSalt', salt);
  }
  return (req) => {
    const ip = clientIp(req, trustProxy);
    // The fingerprint follows the rate-limit key: one IPv6 customer owns a whole /64 network and could otherwise look
    // like a new address with every request.
    return {
      ip, secure: isHttps(req, trustProxy),
      ipHash: hashIp(ipRateKey(ip), salt), ipWideHash: hashIp(ipWideKey(ip), salt),
    };
  };
}

/** @param {AppOptions['env']} env @returns {env is Readonly<import('./env.js').Env>} */
function isLoadedEnv(env) {
  return Array.isArray(env?.explicit);
}

/** Address a person can open: "any address" is not one. @param {string} host */
function displayHost(host) {
  if (host === '0.0.0.0' || host === '::') return 'localhost';
  return host.includes(':') ? `[${host}]` : host;
}

/** @returns {string} */
function readVersion() {
  return JSON.parse(readTextFile(path.join(ROOT_DIR, 'package.json'))).version;
}

/**
 * Wait for `work`, but at most `ms`; then call `onTimeout` and go on.
 * @param {number} ms @param {Promise<unknown>} work @param {() => void} onTimeout
 */
async function within(ms, work, onTimeout) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve('late'), ms);
  });
  const result = await Promise.race([work.then(() => 'done'), late]);
  clearTimeout(timer);
  if (result === 'late') onTimeout();
}
