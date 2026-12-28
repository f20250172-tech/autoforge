// @ts-check
/**
 * The dashboard server: HTTP API, event stream, webhooks and the dashboard's files (docs/API.md).
 *
 * Every request passes the same gates in the same order: Host, Origin, session. Only then is it routed.
 */
import http from 'node:http';
import { AuthError, ConfigError, ConflictError, NotFoundError, errorMessage } from '../core/errors.js';
import { getSetting } from '../core/settings.js';
import { createAuth, loadToken } from './auth.js';
import {
  HANDLED, createRouter, errorBody, parseTarget, readBody, readJson, sendJson, setSecurityHeaders, statusOf,
} from './http.js';
import { registerCapabilityRoutes, registerResearchRoutes } from './routes-library.js';
import { registerLessonRoutes } from './routes-lessons.js';
import { registerProjectRoutes } from './routes-projects.js';
import { registerProviderRoutes } from './routes-providers.js';
import { registerRoadmapRoutes } from './routes-roadmap.js';
import { registerBacklogRoutes, registerHumanTaskRoutes, registerRunRoutes } from './routes-runs.js';
import { registerSettingsRoutes } from './routes-settings.js';
import { sendSignInPage, serveDashboard } from './routes-static.js';
import { registerStatusRoutes } from './routes-status.js';
import { registerWorkflowRoutes } from './routes-workflows.js';
import { createSessions } from './sessions.js';
import { createEventStream } from './sse.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {import('../app.js').App} App */
/** @typedef {import('./auth.js').Auth} Auth */
/** @typedef {import('./http.js').RequestContext} RequestContext */
/** @typedef {{ app: Pick<App, 'services' | 'providers'>, stream: import('./sse.js').EventStream }} RouteDeps */

/**
 * `link` signs a browser in, again and again; it contains the token and must only be shown to the person who started
 * AutoForge.
 * @typedef {{ url: string, port: number, token: string, link: string }} ServerInfo */

/** @typedef {{ start(): Promise<ServerInfo>, stop(): Promise<void> }} DashboardServer */

/** How long `stop` waits for answers that are being written. */
const STOP_GRACE_MS = 3_000;

/**
 * @param {Pick<App, 'services' | 'providers'>} app the result of createApp()
 * @param {{ host?: string, port?: number, heartbeatMs?: number, stopGraceMs?: number }} [options] `host` and `port`
 *   override the setting `server`; port 0 picks a free one
 * @returns {DashboardServer}
 */
export function createServer(app, options = {}) {
  /** @type {Promise<{ info: ServerInfo, close: () => Promise<void> }> | null} */
  let started = null;

  return {
    async start() {
      if (!started) {
        const attempt = open(app, options);
        started = attempt;
        attempt.catch(() => {
          if (started === attempt) started = null; // so that it can be tried again
        });
      }
      return (await started).info;
    },
    async stop() {
      const current = started;
      if (!current) return;
      const running = await current.catch(() => null);
      await running?.close();
      if (started === current) started = null;
    },
  };
}

/**
 * @param {Pick<App, 'services' | 'providers'>} app
 * @param {{ host?: string, port?: number, heartbeatMs?: number, stopGraceMs?: number }} options
 * @returns {Promise<{ info: ServerInfo, close: () => Promise<void> }>}
 */
async function open(app, options) {
  const { services } = app;
  const configured = getSetting(services.settings, 'server');
  const host = options.host ?? configured.host;
  const port = options.port ?? configured.port;
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new ConfigError(`${port} is not a valid port. Choose a number from 1 to 65535.`, { port });
  }
  const token = loadToken(services.paths.home);
  const logger = services.logger.child('server');
  const auth = createAuth({
    token,
    sessions: createSessions({ db: services.db, clock: services.clock, token }),
    getAllowedHosts() {
      /** @type {{ host: string, allowedHosts?: unknown }} */
      const setting = getSetting(services.settings, 'server');
      return setting.allowedHosts;
    },
  });
  const stopping = new AbortController();
  /** Requests being handled, including the writing of the answer. @type {Set<Promise<void>>} */
  const pending = new Set();

  const server = http.createServer();
  await listen(server, host, port);

  const stream = createEventStream({ bus: services.bus, heartbeatMs: options.heartbeatMs });
  const handle = createHandler({ app, auth, stream, logger, stopSignal: stopping.signal });
  server.on('request', (req, res) => {
    const closed = new Promise((resolve) => res.once('close', resolve));
    const work = handle(req, res).then(() => closed).then(() => void pending.delete(work));
    pending.add(work);
  });
  // An error of the listening socket must not end the whole process.
  server.on('error', (err) => logger.error('dashboard server error', { error: errorMessage(err) }));

  /** @type {Promise<void> | null} */
  let closing = null;
  const actualPort = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const url = `http://${displayHost(host)}:${actualPort}`;
  logger.info('dashboard server started', { url });

  return {
    info: { url, port: actualPort, token, link: `${url}/?token=${token}` },
    close() {
      closing ??= (async () => {
        const closed = new Promise((resolve) => server.close(resolve));
        stopping.abort();
        stream.close();
        const grace = options.stopGraceMs ?? STOP_GRACE_MS;
        await settled(pending, grace);
        server.closeAllConnections();
        await closed;
        await settled(pending, grace); // handlers whose client was cut off still clean up
        logger.info('dashboard server stopped');
      })();
      return closing;
    },
  };
}

/** @param {Set<Promise<void>>} pending @param {number} timeoutMs */
async function settled(pending, timeoutMs) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  await Promise.race([
    Promise.all(pending),
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * @param {RouteDeps & { auth: Auth, logger: import('../types.js').Logger, stopSignal: AbortSignal }} deps
 * @returns {(req: IncomingMessage, res: ServerResponse) => Promise<void>} never rejects
 */
function createHandler({ app, auth, stream, logger, stopSignal }) {
  const { paths } = app.services;
  const router = createRouter();
  for (const register of [
    registerStatusRoutes, registerProviderRoutes, registerSettingsRoutes, registerRunRoutes, registerHumanTaskRoutes,
    registerProjectRoutes, registerWorkflowRoutes, registerCapabilityRoutes, registerResearchRoutes,
    registerLessonRoutes, registerBacklogRoutes, registerRoadmapRoutes,
  ]) register(router, { app, stream });
  /** Answers being written to each session, among them the event stream, which never ends by itself.
   * @type {Map<string, Set<ServerResponse>>} */
  const answersOf = new Map();

  /**
   * End one session, and what its browser is still receiving in other tabs.
   * @param {string} id @param {ServerResponse} res
   */
  function signOut(id, res) {
    res.setHeader('Set-Cookie', auth.signOut(id));
    for (const other of answersOf.get(id) ?? []) if (other !== res) other.destroy();
  }

  /** @param {string} id @param {ServerResponse} res */
  function remember(id, res) {
    const answers = answersOf.get(id) ?? new Set();
    answersOf.set(id, answers.add(res));
    res.once('close', () => {
      answers.delete(res);
      if (answers.size === 0 && answersOf.get(id) === answers) answersOf.delete(id);
    });
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res */
  async function answer(req, res) {
    setSecurityHeaders(res);
    auth.checkHost(req);
    auth.checkOrigin(req);
    const method = req.method ?? 'GET';
    const isRead = method === 'GET' || method === 'HEAD';
    const { segments, query } = parseTarget(req.url);
    const [area] = segments;
    const isPage = isRead && area !== 'api' && area !== 'hooks';

    // Browsers share cookies between all ports of one host name. Built projects are opened as http://localhost:<port>,
    // so the dashboard itself lives only at 127.0.0.1, and a project does not receive the session cookie by the way.
    // One that sends the browser to 127.0.0.1 on purpose still does; sessions.js limits what that is worth.
    const hostHeader = String(req.headers.host ?? '').toLowerCase();
    if (isPage && /^localhost(:\d+)?$/.test(hostHeader)) {
      const port = hostHeader.includes(':') ? hostHeader.slice(hostHeader.indexOf(':')) : '';
      res.writeHead(307, { Location: `http://127.0.0.1${port}${req.url ?? '/'}`, 'Content-Length': 0 });
      res.end();
      return;
    }

    const given = query.get('token');
    if (isPage && segments.length === 1 && area === '' && given !== null) {
      if (!auth.isToken(given)) {
        sendSignInPage(res);
        return;
      }
      // The token must not stay in the address bar, the history or a screenshot.
      res.writeHead(302, { 'Set-Cookie': auth.signIn(), Location: '/', 'Content-Length': 0 });
      res.end();
      return;
    }
    const identity = area === 'hooks' ? {} : auth.identify(req);
    if (!identity) {
      if (!isPage) throw new AuthError('Not signed in. Open the link that AutoForge printed when it started.');
      sendSignInPage(res);
      return;
    }
    const { session, cookie } = identity;
    if (cookie) res.setHeader('Set-Cookie', cookie);
    if (session) remember(session, res);
    if (isPage) {
      await serveDashboard(res, paths.uiDir, segments);
      return;
    }

    if (method === 'POST' && segments.join('/') === 'api/session/logout') {
      if (session) signOut(session, res); // a program with the token has no session to end
      sendJson(res, 200, { ok: true });
      return;
    }
    const route = router.match(method, segments);
    if (!route) throw new NotFoundError(`${method} /${segments.join('/').slice(0, 200)}`);
    const gone = new AbortController();
    res.once('close', () => gone.abort());
    /** @type {RequestContext} */
    const ctx = {
      req, res, query, params: route.params, rest: route.rest,
      status: 200,
      signal: AbortSignal.any([gone.signal, stopSignal]),
      stopSignal,
      raw: () => readBody(req),
      json: (schema, what) => readJson(req, schema, what),
    };
    const result = await route.handler(ctx);
    if (result !== HANDLED) sendJson(res, ctx.status, result);
  }

  return async (req, res) => {
    res.on('error', () => {}); // the client went away; `close` follows
    try {
      await answer(req, res);
    } catch (err) {
      if (statusOf(err) === 500 && !res.destroyed) {
        logger.error('request failed', {
          method: req.method,
          path: req.url?.split('?', 1)[0], // the query may contain the token
          error: err instanceof Error ? (err.stack ?? err.message) : String(err),
        });
      }
      fail(res, err);
    }
  };

  /** @param {ServerResponse} res @param {unknown} err */
  function fail(res, err) {
    if (res.headersSent || res.destroyed) {
      res.destroy(); // a cut-off answer is recognisable, one with an error text appended is not
      return;
    }
    const status = statusOf(err);
    if (status === 413) res.setHeader('Connection', 'close');
    try {
      sendJson(res, status, errorBody(err, paths.logsDir));
    } catch (sendErr) {
      logger.error('could not send an error', { error: errorMessage(sendErr) });
      res.destroy();
    }
  }
}

/** @param {http.Server} server @param {string} host @param {number} port @returns {Promise<void>} */
function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    /** @param {NodeJS.ErrnoException} err */
    const onError = (err) => reject(listenError(err, host, port));
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve();
    });
  });
}

/** @param {NodeJS.ErrnoException} err @param {string} host @param {number} port */
function listenError(err, host, port) {
  const change = 'Choose another port with "forge start --port 4318" or in the setting "server" (port).';
  if (err.code === 'EADDRINUSE') {
    return new ConflictError(
      `Port ${port} is already in use, perhaps by another AutoForge that is still running. ${change}`, { host, port },
    );
  }
  if (err.code === 'EACCES') {
    return new ConfigError(`Port ${port} may not be used on this computer. ${change}`, { host, port });
  }
  return new ConfigError(
    `The dashboard cannot listen on ${host}, port ${port}: ${err.message}. `
      + 'Check the setting "server"; the usual host is 127.0.0.1.',
    { host, port },
  );
}

/** Name to put into a link. "All interfaces" is not an address a browser can open. @param {string} host */
function displayHost(host) {
  if (host === '0.0.0.0' || host === '::' || host === '') return '127.0.0.1';
  return host.includes(':') ? `[${host}]` : host;
}
