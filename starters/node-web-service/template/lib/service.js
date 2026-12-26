// @ts-check
/**
 * The foundation in one import. A feature of the project, src/features/01-notes.js, takes `field`, `readFields` and the
 * like from here and gets the service from src/app.js:
 *
 *   export const feature = {
 *     migrations: [NOTES_SQL],
 *     routes({ router, db }) { router.get('/api/notes', () => db.all('SELECT id, text FROM notes')); },
 *   };
 */
import http from 'node:http';
import path from 'node:path';
import { createAuth } from './auth.js';
import { openDatabase, started, starts } from './database.js';
import { namesWhatExists } from './errors.js';
import { createLog } from './log.js';
import { createOutside } from './outside.js';
import { createRouter, LOGIN, LOGIN_LINK } from './router.js';
import { createLimit, sha256 } from './security.js';
import { readSettings } from './settings.js';
import { TEST_HOOKS } from './test-hooks.js';

export { isUniqueViolation } from './database.js';
export { HttpError, validationError } from './errors.js';
export { csvFile, reply } from './reply.js';
export { cookie } from './security.js';
export { csv, escapeHtml, safeFileName } from './text.js';
export { field, readFields } from './validate.js';

/** @typedef {ReturnType<typeof createService>} Service */

const PUBLIC_DIR = path.join(import.meta.dirname, '..', 'public');
/** A visitor has this long to send a whole request; slower ones only hold a connection. */
const REQUEST_MS = 30_000;
/** A connection on which nothing moves is cut. */
const SILENCE_MS = 120_000;
/** Service managers and containers kill a program about 10 seconds after asking it to stop. */
const STOP_MS = 8000;

/** @type {WeakMap<http.Server, { close(): Promise<void> }>} */
const services = new WeakMap();

/**
 * @param {object} options
 * @param {string} options.dataDir                       folder of the database
 * @param {readonly string[]} [options.migrations]       SQL texts, only ever extended at the end
 * @param {readonly import('./database.js').FeatureMigrations[]} [options.modules] those of the feature modules
 * @param {boolean} [options.admin]                      sign-in for the owner and `router.admin`
 * @param {string} [options.publicDir]                   default: public/ of the project
 * @param {import('./settings.js').Env} [options.env]    default: the environment
 */
export function createService({
  dataDir, migrations = [], modules = [], admin = false, publicDir = PUBLIC_DIR, env = process.env,
}) {
  if (typeof dataDir !== 'string' || dataDir === '') throw new TypeError('createService needs { dataDir }');
  const settings = readSettings(env);
  const underTest = Object.hasOwn(env, TEST_HOOKS);
  const hooks = underTest ? /** @type {import('./test-hooks.js').Hooks} */ (env[TEST_HOOKS]) : {};
  const now = hooks.now ?? Date.now;
  const log = createLog({ now, write: hooks.write });
  const db = openDatabase(dataDir, migrations, now(), log.warn, modules);
  const cookieSuffix = sha256(path.resolve(dataDir)).slice(0, 8);
  const auth = admin ? createAuth({ db, now, cookieSuffix, cost: hooks.passwordCost }) : null;
  const { uncountedIp, onUnexpected, onAnswer } = hooks;
  const router = createRouter({
    log, now, settings, publicDir, auth, cookieSuffix, uncountedIp, onUnexpected, onAnswer, underTest,
  });
  if (underTest) hooks.routes = router.list;

  /** @type {Map<string, { rule: string, limit: ReturnType<typeof createLimit> }>} */
  const limits = new Map();
  let active = 0;
  const requestTimeout = hooks.requestMs ?? REQUEST_MS;
  const server = http.createServer({
    requestTimeout,
    headersTimeout: Math.min(15_000, requestTimeout),
    connectionsCheckingInterval: Math.min(5000, requestTimeout),
    keepAliveTimeout: 65_000, // longer than that of common proxies, which would use a connection we are just closing
  }, (req, res) => {
    active++;
    res.once('close', () => active--);
    void router.handle(req, res);
  });
  server.setTimeout(SILENCE_MS);
  // What the features do before the first request can come happens at every start, on the site in use as well.
  starts(db);
  server.once('listening', () => started(db));

  /** @type {Promise<void> | undefined} */
  let closing;
  const shutDown = async () => {
    if (server.listening) {
      const deadline = Date.now() + STOP_MS;
      const closed = new Promise((resolve) => server.close(resolve));
      // Connections without a request (kept open, or opened by a browser in advance) would hold the server for minutes.
      const cut = () => {
        if (active === 0 || Date.now() > deadline) server.closeAllConnections();
      };
      cut();
      const timer = setInterval(cut, 25);
      await closed;
      clearInterval(timer);
    }
    db.close();
  };

  const service = {
    server,
    router,
    db,
    auth,
    log,
    /** The time in milliseconds. Use it for `created_at`: tests can move it. */
    now,
    /** Asks another service on the internet: see lib/outside.js. */
    outside: createOutside({ standIn: hooks.outside }),

    /**
     * A limit with a name. Call the result with the address (or another key) before doing the work: it throws 429 when
     * there were too many. The same name always means the same counter, so two routes can share one.
     * @param {string} name @param {import('./security.js').Rule} rule at most `max` within `windowMs`
     */
    limiter(name, rule) {
      const text = JSON.stringify([rule?.max, rule?.windowMs]);
      const known = limits.get(name);
      if (known && known.rule !== text) throw new Error(`There is already a limiter "${name}" with other numbers`);
      const limit = known?.limit ?? createLimit(name, rule, now);
      limits.set(name, { rule: text, limit });
      return limit;
    },

    /** Answer what is running, end all connections and close the database. */
    close() {
      closing ??= shutDown();
      return closing;
    },
  };
  Object.setPrototypeOf(service, namesWhatExists('service', ['router', 'db', 'limiter', 'now', 'log', 'outside', 'server'],
    " Everything else is imported from '../../lib/service.js'."));
  // A service must stay small when it is printed. A failed comparison prints both sides in full, and the server
  // leads through its timers to everything else that is running: on Node 24 one such comparison in a test used
  // gigabytes of memory. `service.server` works as before; it is only left out of what is listed and printed.
  Object.defineProperty(service, 'server', { enumerable: false });
  services.set(server, service);
  // Somebody who only has the server closes it alone; the database must not stay open then.
  server.on('close', () => db.close());

  try {
    router.health(() => ({ ok: db.get('SELECT 1 AS yes')?.yes === 1 }));
    if (auth) {
      // Not before the service listens: a start that fails, because another copy is running, must not print a password.
      server.once('listening', () => {
        const print = hooks.write ?? console.log;
        const { created, generated } = auth.prepareAccount(settings.adminPassword);
        if (!created && settings.adminPassword) {
          print("ADMIN_PASSWORD is not used, because a password exists already. Change it on the owner's page, or run: "
            + 'npm run reset-password');
        }
        if (!generated) return;
        print(`\n  Password for the owner's sign-in: ${generated}\n`
          + '  It is shown only this once. Choose your own after signing in; this one stays in the log.\n'
          + '  Lost it? Run: npm run reset-password\n');
      });
      router.signIn(LOGIN, auth.login);
      router.signIn(LOGIN_LINK, auth.loginWithLink);
      router.admin('POST', '/api/admin/logout', auth.logout);
      router.admin('POST', '/api/admin/password', auth.changePassword);
      router.admin('GET', '/api/admin/me', auth.me);
    }
  } catch (err) {
    db.close();
    throw err;
  }
  return service;
}

/** Close the service that a server belongs to. @param {http.Server} server @returns {Promise<void>} */
export async function closeServer(server) {
  const service = services.get(server);
  if (service) return service.close();
  server.closeAllConnections();
  return new Promise((resolve) => void server.close(() => resolve(undefined)));
}
