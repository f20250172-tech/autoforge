// @ts-check
/**
 * Router and request context.
 *
 *   router.get('/api/orders/track', limit, (ctx) => ({ code: ctx.query.get('code') }));
 *   router.patch('/admin/api/kb/:id', ...app.services.auth.guard, async (ctx) => {
 *     const body = await ctx.readJson(); …
 *   });
 *
 * Handlers of a route run one after the other until one of them answers. A handler answers by calling a `ctx` method
 * (`json`, `html`, …), by writing to `ctx.res`, or simply by returning a value, which is sent as JSON with status 200.
 * Middleware is a handler that returns nothing; it stops the chain by throwing an HttpError.
 *
 * Patterns: `/orders/:id`, `/export/:entity.csv`, and `/assets/*` (rest of the path in `ctx.params['*']`, still
 * percent-encoded). Exact paths win over patterns; patterns are tried in the order they were registered. Page patterns
 * never match addresses below an API prefix.
 */
import { STATUS_CODES } from 'node:http';
import { errorMessage, escapeHtml, HttpError } from '../util.js';
import { readJsonBody, readRawBody } from './body.js';
import { applySecurityHeaders, ipRateKey, parseCookies, rememberAddressKey, setCookie } from './security.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {(ctx: Context) => any} Handler */
/** @typedef {{ ip: string, secure: boolean, ipHash: string, ipWideHash?: string }} RequestInfo
 *   salted fingerprints: of the address (IPv6: its /64 network), and wider, of the /48 network of an IPv6 address */
/** @typedef {(ctx: Context, error: { status: number, code: string, message: string }) => string} ErrorPage */
/** @typedef {'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'} Method */
/** @typedef {{ pattern: string, regex: RegExp | null, names: string[], methods: Map<string, Handler[]> }} Route */

const API_PREFIXES = ['/api', '/admin/api', '/webhooks'];

/** @param {string} path @param {string} prefix */
const isUnder = (path, prefix) => path === prefix || path.startsWith(`${prefix}/`);

/** @param {string} path */
const isApiPath = (path) => API_PREFIXES.some((prefix) => isUnder(path, prefix));

/** Everything a handler needs to know about one request. */
export class Context {
  /** @type {Record<string, string> | undefined} */
  #cookies;
  /** @type {Promise<Record<string, any>> | undefined} */
  #json;
  /** @type {Promise<Buffer> | undefined} */
  #raw;

  /** @param {IncomingMessage} req @param {ServerResponse} res @param {RequestInfo} info */
  constructor(req, res, info) {
    this.req = req;
    this.res = res;
    this.method = req.method ?? 'GET';
    const target = req.url ?? '/';
    const mark = target.indexOf('?');
    /** Path as sent by the client, percent-encoded and not normalised. */
    this.path = mark < 0 ? target : target.slice(0, mark);
    /** Raw query string including `?`, or ''. */
    this.search = mark < 0 ? '' : target.slice(mark);
    this.query = new URLSearchParams(this.search);
    /** @type {Record<string, string>} decoded path parameters */
    this.params = {};
    /** Visitor's address (honours TRUST_PROXY). Never store it; store `ipHash`. */
    this.ip = info.ip;
    this.ipHash = info.ipHash;
    /** Key for rate limits per address. */
    this.ipKey = ipRateKey(info.ip);
    rememberAddressKey(req, this.ipKey);
    /** Whether the visitor uses https (honours TRUST_PROXY). */
    this.secure = info.secure;
    /** Whether errors are answered as JSON. */
    this.isApi = isApiPath(this.path);
    /** @type {{ id: number, username: string } | null} set by `requireAdmin` */
    this.admin = null;
    /** @type {{ tokenHash: string, csrf: string, expiresAt: number } | null} set by `requireAdmin` */
    this.session = null;
    /** @type {Record<string, any>} free space for middleware */
    this.state = {};
  }

  /** Whether an answer was already started. */
  get answered() {
    return this.res.headersSent || this.res.writableEnded || this.res.destroyed;
  }

  get cookies() {
    this.#cookies ??= parseCookies(this.req.headers.cookie);
    return this.#cookies;
  }

  /**
   * Body as a JSON object. May be called repeatedly.
   * @param {{ limit?: number, allowEmpty?: boolean }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  readJson(options) {
    this.#json ??= readJsonBody(this.req, options);
    return this.#json;
  }

  /**
   * Exact bytes of the body, for signature checks. Use this or `readJson`, not both; `parseJsonBytes` from body.js
   * turns the bytes into JSON afterwards.
   * @param {{ limit?: number }} [options]
   * @returns {Promise<Buffer>}
   */
  readRaw(options) {
    this.#raw ??= readRawBody(this.req, options);
    return this.#raw;
  }

  /**
   * @param {string} name @param {string} value
   * @param {import('./security.js').CookieOptions} [options] `secure` defaults to whether the request uses https
   */
  setCookie(name, value, options) {
    setCookie(this.res, name, value, { secure: this.secure, ...options });
  }

  /**
   * @param {number} status @param {string | Uint8Array} body @param {string} type
   * @param {Record<string, string>} [headers]
   */
  send(status, body, type, headers = {}) {
    const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    this.res.writeHead(status, { 'Content-Type': type, 'Content-Length': bytes.length, ...headers });
    this.res.end(bytes);
  }

  /** @param {number} status @param {unknown} data @param {Record<string, string>} [headers] */
  json(status, data, headers) {
    this.send(status, JSON.stringify(data ?? null), 'application/json; charset=utf-8', headers);
  }

  /** @param {number} status @param {string} html @param {Record<string, string>} [headers] */
  html(status, html, headers) {
    this.send(status, html, 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache', ...headers });
  }

  /** @param {number} status @param {string} text @param {Record<string, string>} [headers] */
  text(status, text, headers) {
    this.send(status, text, 'text/plain; charset=utf-8', headers);
  }

  /** @param {string} location never build it from unchecked input @param {number} [status] */
  redirect(location, status = 303) {
    this.res.writeHead(status, { Location: location, 'Content-Length': 0 });
    this.res.end();
  }
}

/**
 * @typedef {object} Router
 * @property {(path: string, ...handlers: Handler[]) => void} get      also answers HEAD
 * @property {(path: string, ...handlers: Handler[]) => void} post
 * @property {(path: string, ...handlers: Handler[]) => void} patch
 * @property {(path: string, ...handlers: Handler[]) => void} put
 * @property {(path: string, ...handlers: Handler[]) => void} delete
 * @property {(prefix: string, ...handlers: Handler[]) => void} use    middleware by prefix (`/` = all routes)
 * @property {(render: ErrorPage) => void} setErrorPage                HTML for 404 and other errors outside the API
 * @property {(req: IncomingMessage, res: ServerResponse) => Promise<void>} handle  never rejects
 */

/**
 * @param {{ log: import('../log.js').Logger, requestInfo: (req: IncomingMessage) => RequestInfo }} deps
 * @returns {Router}
 */
export function createRouter({ log, requestInfo }) {
  /** @type {Map<string, Route>} by pattern */
  const routes = new Map();
  /** @type {{ prefix: string, handlers: Handler[] }[]} */
  const middleware = [];
  /** @type {ErrorPage} */
  let errorPage = defaultErrorPage;

  /** @param {Method} method @returns {(path: string, ...handlers: Handler[]) => void} */
  const register = (method) => (pattern, ...handlers) => {
    if (handlers.length === 0 || handlers.some((h) => typeof h !== 'function')) {
      throw new TypeError(`${method} ${pattern}: every handler must be a function`);
    }
    const route = routes.get(pattern) ?? { pattern, ...compile(pattern), methods: new Map() };
    if (route.methods.has(method)) throw new Error(`The route ${method} ${pattern} is registered twice`);
    route.methods.set(method, handlers);
    routes.set(pattern, route);
  };

  /** @param {string} path @returns {{ route: Route, params: Record<string, string> }[]} */
  const match = (path) => {
    /** @type {{ route: Route, params: Record<string, string> }[]} */
    const found = [];
    const exact = routes.get(path);
    if (exact && !exact.regex) found.push({ route: exact, params: {} });
    const api = isApiPath(path);
    for (const route of routes.values()) {
      // A page pattern such as `/admin/*` must not answer for unknown addresses below `/admin/api`.
      if (!route.regex || isApiPath(route.pattern) !== api) continue;
      const groups = route.regex.exec(path);
      if (groups) found.push({ route, params: decodeParams(route.names, groups.slice(1)) });
    }
    return found;
  };

  /** @param {Context} ctx */
  const dispatch = async (ctx) => {
    const { method, path } = ctx;
    if (!path.startsWith('/')) throw new HttpError(400, 'Invalid request address.', { code: 'bad_request' });
    const candidates = match(path);
    const hit = candidates.find(({ route }) => route.methods.has(method))
      ?? (method === 'HEAD' ? candidates.find(({ route }) => route.methods.has('GET')) : undefined);
    if (!hit) {
      if (candidates.length === 0) return missing(ctx);
      const allow = new Set(candidates.flatMap(({ route }) => [...route.methods.keys()]));
      if (allow.has('GET')) allow.add('HEAD');
      const Allow = [...allow, 'OPTIONS'].join(', ');
      if (method === 'OPTIONS') {
        ctx.res.writeHead(204, { Allow });
        ctx.res.end();
        return;
      }
      throw new HttpError(405, 'This address does not support that method.', { headers: { Allow } });
    }
    ctx.params = hit.params;
    const chain = [
      ...middleware.filter(({ prefix }) => prefix === '/' || isUnder(path, prefix)).flatMap(({ handlers }) => handlers),
      ...(hit.route.methods.get(method) ?? hit.route.methods.get('GET') ?? []),
    ];
    for (const handler of chain) {
      const result = await handler(ctx);
      if (ctx.answered) return;
      if (result !== undefined) {
        ctx.json(200, result);
        return;
      }
    }
    throw new Error(`${method} ${hit.route.pattern}: no handler answered the request`);
  };

  /** @param {Context} ctx */
  const missing = (ctx) => {
    // `/track/` and `/track`, `/admin` and `/admin/` are the same page for people.
    // Browsers read a Location that begins with `//` or `/\` as another host.
    if ((ctx.method === 'GET' || ctx.method === 'HEAD') && !ctx.isApi && !/^\/\/|\\/.test(ctx.path)) {
      const other = ctx.path.endsWith('/') ? ctx.path.slice(0, -1) : `${ctx.path}/`;
      if (other && match(other).some(({ route }) => route.methods.has('GET'))) {
        ctx.redirect(other + ctx.search, 308);
        return;
      }
    }
    throw new HttpError(404, ctx.isApi ? 'There is nothing at this address.' : 'This page does not exist.');
  };

  /** @param {Context} ctx @param {unknown} err */
  const fail = (ctx, err) => {
    const known = err instanceof HttpError ? err : null;
    const error = {
      status: known?.status ?? 500,
      code: known?.code ?? 'internal',
      message: known?.message ?? 'Something went wrong on our side. Please try again in a moment.',
    };
    if (error.code === 'aborted') {
      ctx.res.destroy();
      return;
    }
    if (error.status >= 500) log.error(`${ctx.method} ${ctx.path} failed: ${errorMessage(err)}`, { err });
    if (ctx.res.headersSent || ctx.res.destroyed) {
      // The status line is gone; cutting the connection is the only way to tell the client that something is missing.
      ctx.res.destroy();
      return;
    }
    for (const name of ['Content-Length', 'Content-Type', 'ETag', 'Last-Modified']) ctx.res.removeHeader(name);
    const headers = { 'Cache-Control': 'no-store', ...known?.headers };
    if (ctx.isApi) {
      // `details` (optional, set on the error): what a page needs to ask a question back.
      ctx.json(error.status, { error: { code: error.code, message: error.message, fields: known?.fields,
        details: /** @type {{ details?: unknown } | null} */ (known)?.details } }, headers);
      return;
    }
    let page;
    try {
      page = errorPage(ctx, error);
    } catch (pageError) {
      log.error('The error page itself failed', { err: pageError });
      page = defaultErrorPage(ctx, error);
    }
    ctx.html(error.status, page, headers);
  };

  return {
    get: register('GET'),
    post: register('POST'),
    patch: register('PATCH'),
    put: register('PUT'),
    delete: register('DELETE'),
    use(prefix, ...handlers) {
      middleware.push({ prefix, handlers });
    },
    setErrorPage(render) {
      errorPage = render;
    },
    async handle(req, res) {
      /** @type {Context | undefined} */
      let ctx;
      try {
        // Writing to a connection the visitor has closed is normal and must not crash the process.
        res.on('error', (err) => log.debug('Response failed', { err }));
        ctx = new Context(req, res, requestInfo(req));
        applySecurityHeaders(res, ctx);
        if (ctx.isApi) res.setHeader('Cache-Control', 'no-store');
        await dispatch(ctx);
      } catch (err) {
        try {
          if (!ctx) throw err;
          fail(ctx, err);
        } catch (fatal) {
          log.error('Could not answer a request', { err: fatal });
          res.destroy();
        }
      }
    },
  };
}

/** @param {string} pattern @returns {{ regex: RegExp | null, names: string[] }} */
function compile(pattern) {
  if (!pattern.startsWith('/')) throw new TypeError(`Route pattern must start with "/": ${pattern}`);
  if (!/[:*]/.test(pattern)) return { regex: null, names: [] };
  /** @type {string[]} */
  const names = [];
  const source = pattern.split(/(:[A-Za-z_][A-Za-z0-9_]*|\*$)/).map((part) => {
    if (part === '*') {
      names.push('*');
      return '(.*)';
    }
    if (/^:[A-Za-z_]/.test(part)) {
      names.push(part.slice(1));
      return '([^/]+?)';
    }
    if (/[:*]/.test(part)) throw new TypeError(`Invalid route pattern: ${pattern}`);
    return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  if (new Set(names).size !== names.length) throw new TypeError(`Duplicate parameter in route pattern: ${pattern}`);
  return { regex: new RegExp(`^${source}$`, 's'), names };
}

/** @param {string[]} names @param {string[]} values @returns {Record<string, string>} */
function decodeParams(names, values) {
  /** @type {Record<string, string>} */
  const params = {};
  names.forEach((name, i) => {
    try {
      params[name] = name === '*' ? values[i] : decodeURIComponent(values[i]);
    } catch {
      throw new HttpError(400, 'Invalid request address.', { code: 'bad_request' });
    }
  });
  return params;
}

/** @type {ErrorPage} */
function defaultErrorPage(_ctx, { status, message }) {
  const title = `${status} ${STATUS_CODES[status] ?? 'Error'}`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>
<p><a href="/">Go to the home page</a></p></main></body>
</html>
`;
}
