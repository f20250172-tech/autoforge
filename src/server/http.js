// @ts-check
/**
 * HTTP plumbing of the dashboard server: request targets, a small router, bodies, JSON answers and errors.
 */
import {
  AuthError, ConfigError, ConflictError, ForgeError, LlmError, LlmQuotaError, LlmRateLimitError, LlmUnavailableError,
  NotFoundError, PolicyError, ValidationError,
} from '../core/errors.js';
import { assertValid } from '../core/schema-validate.js';
import { clamp, isPlainObject } from '../core/util.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */
/** @typedef {import('../types.js').JsonSchema} JsonSchema */

/**
 * What a route handler gets.
 * @typedef {object} RequestContext
 * @property {IncomingMessage} req
 * @property {ServerResponse} res
 * @property {Record<string, string>} params decoded `:name` parts of the path
 * @property {string} rest decoded remainder matched by a trailing `*`
 * @property {URLSearchParams} query
 * @property {number} status status of the JSON answer; 200 unless the handler changes it
 * @property {AbortSignal} signal aborts when the client goes away or the server stops
 * @property {AbortSignal} stopSignal aborts when the server stops, for work that outlives a closed browser tab
 * @property {() => Promise<Buffer>} raw the request body
 * @property {(schema: JsonSchema, what: string) => Promise<Record<string, any>>} json the validated body
 */

/** @typedef {(ctx: RequestContext) => unknown} Handler returns the JSON answer, or HANDLED */

/** Returned by a handler that has written the response itself. */
export const HANDLED = Symbol('handled');

/** Largest request body. */
export const MAX_BODY_BYTES = 1024 * 1024;
/** An oversized body is read (and dropped) up to here: most clients see the answer only once they have sent it all. */
const MAX_DRAIN_BYTES = 16 * MAX_BODY_BYTES;

/** A failure whose HTTP status does not follow from its class. */
export class HttpError extends ForgeError {
  /**
   * @param {number} status @param {string} message
   * @param {{ code: string, details?: Record<string, unknown> }} options
   */
  constructor(status, message, options) {
    super(message, options);
    this.status = status;
  }
}

/* ------------------------------------------------------------------------------------------------
 * Routing
 * ---------------------------------------------------------------------------------------------- */

/**
 * Split a request target. Every decision (access control, routing, files) is made on the decoded segments, so that
 * an unusual spelling such as `/%61pi/status` cannot mean different things to different checks.
 * @param {string | undefined} target `req.url`
 * @returns {{ segments: string[], query: URLSearchParams }}
 */
export function parseTarget(target) {
  if (!target?.startsWith('/')) throw new ValidationError('The address of the request is not valid.');
  const [beforeQuery] = target.split('?', 1);
  const query = new URLSearchParams(target.slice(beforeQuery.length + 1));
  try {
    return { segments: beforeQuery.slice(1).split('/').map(decodeURIComponent), query };
  } catch {
    throw new ValidationError('The address of the request contains an invalid % sequence.');
  }
}

export function createRouter() {
  /** @type {Array<{ method: string, parts: string[], open: boolean, handler: Handler }>} */
  const routes = [];
  return {
    /**
     * @param {string} method
     * @param {string} pattern e.g. `/api/runs/:id` or `/hooks/:workflowId/*`; the first match wins
     * @param {Handler} handler
     */
    add(method, pattern, handler) {
      const parts = pattern.slice(1).split('/');
      const open = parts.at(-1) === '*';
      routes.push({ method, parts: open ? parts.slice(0, -1) : parts, open, handler });
    },
    /**
     * @param {string} method HEAD is answered like GET
     * @param {string[]} segments
     * @returns {{ handler: Handler, params: Record<string, string>, rest: string } | undefined}
     */
    match(method, segments) {
      const wanted = method === 'HEAD' ? 'GET' : method;
      for (const { method: routeMethod, parts, open, handler } of routes) {
        if (routeMethod !== wanted) continue;
        if (open ? segments.length <= parts.length : segments.length !== parts.length) continue;
        if (!parts.every((part, i) => (part.startsWith(':') ? segments[i] !== '' : part === segments[i]))) continue;
        const params = parts.flatMap((part, i) => (part.startsWith(':') ? [[part.slice(1), segments[i]]] : []));
        return { handler, params: Object.fromEntries(params), rest: segments.slice(parts.length).join('/') };
      }
      return undefined;
    },
  };
}

/** @typedef {ReturnType<typeof createRouter>} Router */

/* ------------------------------------------------------------------------------------------------
 * Requests
 * ---------------------------------------------------------------------------------------------- */

/** @param {IncomingMessage} req @returns {Promise<Buffer>} */
export function readBody(req) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => reject(new HttpError(413, 'The request is too large. The limit is 1 MB.', {
      code: 'E_TOO_LARGE', details: { maxBytes: MAX_BODY_BYTES },
    }));
    if (Number(req.headers['content-length']) > MAX_DRAIN_BYTES) {
      tooLarge();
      return;
    }
    /** @type {Buffer[]} */
    let chunks = [];
    let size = 0;
    req.on('data', (/** @type {Buffer} */ chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      else chunks = [];
      if (size > MAX_DRAIN_BYTES) tooLarge();
    });
    req.on('end', () => (size > MAX_BODY_BYTES ? tooLarge() : resolve(Buffer.concat(chunks))));
    // Has no effect after `end`. Nobody is left to read the answer; it only ends the handler.
    const interrupted = () => reject(new ValidationError('The request was interrupted.'));
    req.on('error', interrupted);
    req.on('close', interrupted);
  });
}

/**
 * @param {Buffer} body
 * @returns {Record<string, unknown>} an empty body counts as `{}`
 */
export function parseJsonObject(body) {
  const text = body.toString('utf8').replace(/^\uFEFF/, '');
  if (text.trim() === '') return {};
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ValidationError('The request body is not valid JSON.');
  }
  if (!isPlainObject(value)) throw new ValidationError('The request body must be a JSON object.');
  return value;
}

/**
 * @param {IncomingMessage} req @param {JsonSchema} schema @param {string} what what the body describes
 * @returns {Promise<Record<string, any>>}
 */
export async function readJson(req, schema, what) {
  const body = parseJsonObject(await readBody(req));
  assertValid(schema, body, what);
  return body;
}

/**
 * Whole number from the query string. Values above `max` are lowered to it.
 * @param {URLSearchParams} query @param {string} name
 * @param {{ min?: number, max?: number }} [range]
 * @returns {number | undefined} undefined when the parameter is missing or empty
 */
export function intParam(query, name, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const text = query.get(name);
  if (text === null || text === '') return undefined;
  if (!/^\d+$/.test(text) || Number(text) < min) {
    const message = `must be a whole number of at least ${min}`;
    throw new ValidationError(`The parameter "${name}" ${message}.`, [{ path: name, message }]);
  }
  return clamp(Number(text), min, max);
}

/**
 * Comma-separated choice from the query string.
 * @template {string} T
 * @param {URLSearchParams} query @param {string} name @param {readonly T[]} allowed
 * @returns {T[] | undefined}
 */
export function listParam(query, name, allowed) {
  const values = (query.get(name) ?? '').split(',').map((value) => value.trim()).filter(Boolean);
  if (values.length === 0) return undefined;
  if (values.some((value) => !(/** @type {readonly string[]} */ (allowed)).includes(value))) {
    const message = `must be one of ${allowed.join(', ')}`;
    throw new ValidationError(`The parameter "${name}" ${message}.`, [{ path: name, message }]);
  }
  return /** @type {T[]} */ (values);
}

/**
 * Text that must contain something. The schema check comes first; this one has a message people understand.
 * @param {unknown} value @param {string} path @param {string} message
 * @returns {string} trimmed
 */
export function requireText(value, path, message) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') throw new ValidationError(message, [{ path, message: 'must not be empty' }]);
  return text;
}

/**
 * Object schema that accepts only the listed properties, so that a misspelt one is reported instead of ignored.
 * @param {Record<string, JsonSchema>} properties @param {string[]} [required]
 * @returns {JsonSchema}
 */
export function strictObject(properties, required = []) {
  return { type: 'object', properties, required, additionalProperties: false };
}

/* ------------------------------------------------------------------------------------------------
 * Responses
 * ---------------------------------------------------------------------------------------------- */

const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; "
      + "form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  // Pages of built projects run on the same host (another port), and the browser sends them our cookie.
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
});

/** Set on every response before anything else happens. @param {ServerResponse} res */
export function setSecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

/** @param {ServerResponse} res @param {number} status @param {string} type @param {string | Buffer} body */
export function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  res.end(body); // Node leaves the body out for HEAD
}

/** @param {ServerResponse} res @param {number} status @param {unknown} value */
export function sendJson(res, status, value) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));
}

/** @param {unknown} err @returns {number} */
export function statusOf(err) {
  if (err instanceof HttpError) return err.status;
  if (err instanceof ValidationError || err instanceof ConfigError) return 400;
  if (err instanceof AuthError) return 401;
  if (err instanceof PolicyError) return 403;
  if (err instanceof NotFoundError) return 404;
  if (err instanceof ConflictError) return 409;
  if ([LlmUnavailableError, LlmRateLimitError, LlmQuotaError].some((type) => err instanceof type)) return 503;
  if (err instanceof LlmError) return 502;
  return 500;
}

/**
 * Body of an error answer. Unexpected errors are described in general terms only: their text may contain paths,
 * SQL or data that does not belong on a screen. The caller logs them.
 * @param {unknown} err @param {string} logsDir
 * @returns {{ error: { code: string, message: string, details: Record<string, unknown> } }}
 */
export function errorBody(err, logsDir) {
  if (statusOf(err) === 500 || !(err instanceof ForgeError)) {
    const message = `Something went wrong inside AutoForge. Try again; if it keeps happening, the log in ${logsDir} `
      + 'says what failed.';
    return { error: { code: 'E_UNEXPECTED', message, details: {} } };
  }
  const { code, message, details } = err;
  return { error: { code, message, details } };
}

/**
 * Run an operation whose ForgeErrors tell the person what to do although their class says nothing about the status
 * (a project that does not start, a page that cannot be loaded). They would otherwise become a generic 500.
 * @template T
 * @param {number} status
 * @param {() => Promise<T>} operation
 * @returns {Promise<T>}
 */
export async function reportFailuresAs(status, operation) {
  try {
    return await operation();
  } catch (err) {
    if (!(err instanceof ForgeError) || statusOf(err) !== 500) throw err;
    throw new HttpError(status, err.message, { code: err.code, details: err.details });
  }
}
