// @ts-check
/**
 * Finds the handler for a request, after the checks that no handler may forget: origin, session, CSRF token, size and
 * form of the body. Handlers return data or throw an `HttpError`.
 */
import { STATUS_CODES } from 'node:http';
import path from 'node:path';
import { ABORTED, firstValues, readBody } from './body.js';
import { errorMessage, HttpError } from './errors.js';
import { findPublicFile, sendFile } from './files.js';
import { Reply, reply } from './reply.js';
import { clientIp, isHttps, isInternalIp, parseCookies, requireOwnSite, setSecurityHeaders } from './security.js';
import { escapeHtml } from './text.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {import('./auth.js').Session} Session */

/**
 * What a handler gets.
 * @typedef {object} Context
 * @property {string} method
 * @property {string} path                       without the query, as it was sent
 * @property {Record<string, string>} params     `:name` parts of the path, decoded
 * @property {Record<string, string>} query      the first value of each name
 * @property {Record<string, any>} body          JSON or form fields; `{}` when nothing was sent
 * @property {Buffer} rawBody                    the exact bytes, to check the signature of a webhook
 * @property {Record<string, string>} cookies
 * @property {import('node:http').IncomingHttpHeaders} headers
 * @property {string} ip                         address of the visitor, for limits; do not store it
 * @property {boolean} secure                    whether the visitor uses https
 * @property {{ expiresAt: number } | null} admin  the signed-in owner
 */
/** @typedef {(context: Context) => any} Handler */
/** @typedef {(context: Context & { session: Session }) => any} SessionHandler */
/** @typedef {{ handler: SessionHandler, admin: boolean }} Entry */
/** @typedef {{ pattern: string, regex: RegExp, names: string[], methods: Map<string, Entry> }} Route */
/** @typedef {(path: string, handler: Handler) => void} Register */

const ADMIN_PREFIX = '/api/admin/';
const LOGIN = `${ADMIN_PREFIX}login`;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
/** Methods that change nothing. Every other one, known or not, has to pass the checks against foreign sites. */
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/** @param {string} pattern @returns {{ regex: RegExp, names: string[] }} */
function compile(pattern) {
  /** @type {string[]} */
  const names = [];
  const source = pattern.split(/(:[A-Za-z_]\w*)/).map((part) => {
    if (!/^:[A-Za-z_]/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    names.push(part.slice(1));
    return '([^/]+?)';
  }).join('');
  return { regex: new RegExp(`^${source}$`), names };
}

/** @param {string} title @param {string} message */
const errorPage = (title, message) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title></head>
<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><p><a href="/">Go to the first page</a></p></body>
</html>
`;

/**
 * @param {object} deps
 * @param {import('./log.js').Log} deps.log
 * @param {import('./settings.js').Settings} deps.settings
 * @param {string} deps.publicDir
 * @param {ReturnType<typeof import('./auth.js').createAuth> | null} deps.auth
 */
export function createRouter({ log, settings, publicDir, auth }) {
  const { trustProxy, publicUrl } = settings;
  const root = path.resolve(publicDir);
  /** @type {Map<string, Route>} */
  const routes = new Map();
  let warnedAboutProxy = false;

  /** @param {string} method @param {string} pattern @param {SessionHandler} handler @param {boolean} admin */
  const add = (method, pattern, handler, admin) => {
    const what = `${method} ${pattern}`;
    if (!METHODS.includes(method)) throw new TypeError(`${what}: the method must be one of ${METHODS.join(', ')}`);
    if (!String(pattern).startsWith('/')) throw new TypeError(`${what}: a path begins with "/"`);
    if (typeof handler !== 'function') throw new TypeError(`${what}: the handler must be a function`);
    const route = routes.get(pattern) ?? { pattern, ...compile(pattern), methods: new Map() };
    if (route.methods.has(method)) throw new Error(`The route ${what} exists already`);
    route.methods.set(method, { handler, admin });
    routes.set(pattern, route);
  };

  /** @param {string} method @returns {Register} */
  const open = (method) => (pattern, handler) => {
    // A forgotten check would open the owner's area to everybody, so this mistake stops the program at its start.
    if (`${pattern}/`.startsWith(ADMIN_PREFIX)) {
      throw new Error(`${method} ${pattern}: the owner's area needs router.admin('${method}', '${pattern}', handler)`);
    }
    add(method, pattern, handler, false);
  };

  /** @param {string} pathname @returns {{ route: Route, params: Record<string, string> }[]} exact paths first */
  const match = (pathname) => [...routes.values()].flatMap((route) => {
    const parts = route.regex.exec(pathname);
    if (!parts) return [];
    try {
      const values = route.names.map((name, i) => [name, decodeURIComponent(parts[i + 1])]);
      return [{ route, params: Object.fromEntries(values) }];
    } catch {
      throw new HttpError(400, 'This address is not valid.');
    }
  }).sort((a, b) => a.route.names.length - b.route.names.length);

  /** @param {ServerResponse} res @param {any} result what a handler returned */
  const send = (res, result) => {
    const prepared = result instanceof Reply ? result : new Reply(result === undefined ? 204 : 200, result, {});
    const { status, body, headers } = prepared;
    if (!res.hasHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() === 'set-cookie') res.appendHeader(name, value);
      else res.setHeader(name, value);
    }
    if (status === 204 || status === 304) {
      res.writeHead(status).end();
      return;
    }
    const isBytes = body instanceof Uint8Array;
    const isText = typeof body === 'string';
    const bytes = isBytes ? body : Buffer.from(isText ? body : JSON.stringify(body ?? null));
    if (!res.hasHeader('Content-Type')) {
      // A text is never sent as HTML by accident: it may contain what a stranger typed.
      const type = isText ? 'text/plain' : 'application/json';
      res.setHeader('Content-Type', isBytes ? 'application/octet-stream' : `${type}; charset=utf-8`);
    }
    res.writeHead(status, { 'Content-Length': bytes.length }).end(bytes);
  };

  /** @type {(req: IncomingMessage, res: ServerResponse, pathname: string, query: URLSearchParams) => Promise<void>} */
  const servePublic = async (req, res, pathname, query) => {
    const found = await findPublicFile(root, pathname);
    if (found && 'redirect' in found) return send(res, reply(308, '', { Location: found.redirect }));
    if (found && SAFE.has(req.method ?? '')) return sendFile(req, res, found, query.has('v'));
    if (found) throw new HttpError(405, 'This address cannot do that.', { headers: { Allow: 'GET, HEAD' } });
    throw new HttpError(404, 'There is nothing at this address.');
  };

  /** @type {(req: IncomingMessage, res: ServerResponse, pathname: string, query: URLSearchParams) => Promise<void>} */
  const answer = async (req, res, pathname, query) => {
    const method = req.method ?? 'GET';
    const secure = isHttps(req, trustProxy);
    const cookies = parseCookies(req.headers.cookie);
    setSecurityHeaders(res, secure);
    if (!pathname.startsWith('/')) throw new HttpError(400, 'This address is not valid.');

    const changing = !SAFE.has(method);
    if (changing) requireOwnSite(req, publicUrl);
    const session = auth?.readSession(cookies) ?? null;
    if (session?.renew) res.appendHeader('Set-Cookie', auth?.renewedCookie(cookies, session, secure) ?? '');

    const candidates = match(pathname);
    if (candidates.length === 0) return servePublic(req, res, pathname, query);
    const wanted = method === 'HEAD' ? 'GET' : method;
    const hit = candidates.find(({ route }) => route.methods.has(wanted));
    if (!hit) {
      const allow = new Set(candidates.flatMap(({ route }) => [...route.methods.keys()]));
      if (allow.has('GET')) allow.add('HEAD');
      const Allow = [...allow].join(', ');
      if (method === 'OPTIONS') return send(res, reply(204, '', { Allow }));
      throw new HttpError(405, 'This address cannot do that.', { headers: { Allow } });
    }
    const { handler, admin } = /** @type {Entry} */ (hit.route.methods.get(wanted));
    if (admin && !session) throw new HttpError(401, 'Please sign in.');
    if (changing && session && pathname !== LOGIN) auth?.requireToken(req, session);

    const ip = clientIp(req, trustProxy);
    if (trustProxy === false && !warnedAboutProxy && req.headers['x-forwarded-for'] && isInternalIp(ip)) {
      warnedAboutProxy = true;
      log.warn('Requests come through a proxy, but TRUST_PROXY is not set: all visitors share one limit. '
        + 'If a proxy of yours is in front of this service, set TRUST_PROXY=1.');
    }
    const { body, rawBody } = changing ? await readBody(req) : { body: {}, rawBody: Buffer.alloc(0) };
    const context = {
      method, path: pathname, params: hit.params, query: firstValues(query), body, rawBody, cookies,
      headers: req.headers, ip, secure, admin: session && { expiresAt: session.expiresAt },
      session: /** @type {Session} */ (session),
    };
    send(res, await handler(context));
  };

  /** @param {IncomingMessage} req @param {ServerResponse} res @param {string} pathname @param {unknown} err */
  const fail = (req, res, pathname, err) => {
    const known = err instanceof HttpError ? err : null;
    if (known?.code === ABORTED) {
      res.destroy();
      return;
    }
    if (!known || known.status >= 500) log.error(`${req.method} ${pathname} failed: ${errorMessage(err)}`, { err });
    if (res.headersSent || res.destroyed) {
      res.destroy(); // the only way left to say that something is missing
      return;
    }
    const status = known?.status ?? 500;
    const message = known?.message ?? 'Something went wrong on our side. Please try again in a moment.';
    for (const name of ['Content-Type', 'Content-Length', 'Content-Disposition', 'ETag']) res.removeHeader(name);
    res.setHeader('Cache-Control', 'no-store');
    const wantsPage = SAFE.has(req.method ?? '') && !pathname.startsWith('/api/')
      && String(req.headers.accept ?? '').includes('text/html');
    if (wantsPage) {
      send(res, reply(status, errorPage(STATUS_CODES[status] ?? 'Error', message), {
        ...known?.headers, 'Content-Type': 'text/html; charset=utf-8',
      }));
    } else {
      send(res, reply(status, { error: { message, code: known?.code, fields: known?.fields } }, known?.headers));
    }
  };

  return {
    get: open('GET'),
    post: open('POST'),
    put: open('PUT'),
    patch: open('PATCH'),
    delete: open('DELETE'),

    /**
     * A route for the signed-in owner: 401 without a session, 403 when a change comes without the CSRF token.
     * @param {string} method @param {string} pattern begins with `/api/admin/` @param {SessionHandler} handler
     */
    admin(method, pattern, handler) {
      if (!auth) throw new Error(`${method} ${pattern}: router.admin needs createService({ admin: true, … })`);
      add(String(method).toUpperCase(), pattern, handler, true);
    },

    /** Sign-in itself. @param {Handler} handler */
    login: (handler) => add('POST', LOGIN, handler, false),

    /** Never rejects. @param {IncomingMessage} req @param {ServerResponse} res */
    async handle(req, res) {
      const target = req.url ?? '/';
      const mark = target.indexOf('?');
      const pathname = mark < 0 ? target : target.slice(0, mark);
      try {
        res.on('error', () => {}); // the visitor closed the page
        await answer(req, res, pathname, new URLSearchParams(mark < 0 ? '' : target.slice(mark)));
      } catch (err) {
        try {
          fail(req, res, pathname, err);
        } catch (fatal) {
          log.error('A request could not be answered', { err: fatal });
          res.destroy();
        }
      }
    },
  };
}
