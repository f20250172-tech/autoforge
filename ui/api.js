// @ts-check
/**
 * The one way the dashboard talks to the daemon (docs/API.md). Same origin, cookie session.
 * Every failure becomes an ApiError whose message can be shown to a person as it is.
 */

export class ApiError extends Error {
  /** @param {string} message @param {{ status?: number, code?: string, details?: any, cause?: unknown }} [info] */
  constructor(message, info = {}) {
    super(message, { cause: info.cause });
    this.name = 'ApiError';
    this.status = info.status ?? 0;
    this.code = info.code ?? 'E_UNKNOWN';
    /** @type {any} */
    this.details = info.details ?? {};
  }

  /** @returns {Array<{ path: string, message: string }>} problems found by the server's validation */
  get problems() {
    const errors = this.details?.errors;
    return Array.isArray(errors)
      ? errors.filter((e) => e && typeof e.message === 'string').map((e) => ({ path: String(e.path ?? ''), message: e.message }))
      : [];
  }
}

/** @param {unknown} err whether the page moved on, so nobody is waiting for this answer */
export const isAbort = (err) => err instanceof Error && err.name === 'AbortError';

/** @param {unknown} err @returns {string} */
export function errorText(err) {
  if (err instanceof ApiError) {
    const list = err.problems.slice(0, 3).map((p) => (p.path ? `${p.path}: ${p.message}` : p.message)).filter((t) => !err.message.includes(t));
    return list.length > 0 ? `${err.message} ${list.join('; ')}` : err.message;
  }
  return err instanceof Error ? `Something went wrong in the dashboard: ${err.message}` : 'Something went wrong in the dashboard.';
}

/**
 * Build a path; every inserted value is encoded, so an id can never reach another endpoint.
 * @param {TemplateStringsArray} strings @param {...unknown} values
 */
export function path(strings, ...values) {
  return strings.reduce((out, s, i) => out + encodeSegment(values[i - 1]) + s);
}

/** @param {unknown} value */
function encodeSegment(value) {
  const text = String(value);
  // Browsers resolve "." and ".." even when the rest of the URL is encoded.
  if (text === '' || text === '.' || text === '..') throw new ApiError('This link is not valid.', { code: 'E_LINK' });
  return encodeURIComponent(text);
}

/** @param {Record<string, unknown>} params @returns {string} `?a=1&b=2`, without empty values */
export function query(params) {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') search.set(k, String(v));
  const text = search.toString();
  return text ? `?${text}` : '';
}

/**
 * @typedef {object} Api
 * @property {(path: string, signal?: AbortSignal) => Promise<any>} get
 * @property {(path: string, body?: unknown) => Promise<any>} post
 * @property {(path: string, body?: unknown) => Promise<any>} put
 * @property {(path: string, body?: unknown) => Promise<any>} patch
 * @property {(path: string) => Promise<any>} del
 */

/**
 * @param {{ fetchImpl?: typeof fetch, onUnauthorized?: () => void }} [options]
 * @returns {Api}
 */
export function createApi({ fetchImpl = (...args) => fetch(...args), onUnauthorized = () => {} } = {}) {
  /** @param {string} method @param {string} url @param {unknown} [body] @param {AbortSignal} [signal] */
  async function request(method, url, body, signal) {
    /** @type {Response} */
    let response;
    let text;
    try {
      response = await fetchImpl(url, {
        method,
        signal,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      text = await response.text();
    } catch (err) {
      if (isAbort(err)) throw err;
      throw new ApiError('AutoForge does not answer. Check that it is still running ("forge start") and try again.', { code: 'E_OFFLINE', cause: err });
    }
    /** @type {any} */
    let data;
    try {
      data = text === '' ? {} : JSON.parse(text);
    } catch {
      data = undefined;
    }
    if (response.ok && data !== undefined) return data;
    if (response.status === 401) onUnauthorized();
    const error = data?.error;
    const fallback = response.ok
      ? 'AutoForge sent an answer that the dashboard does not understand. Reload the page.'
      : `AutoForge could not do this (HTTP ${response.status}).`;
    throw new ApiError(typeof error?.message === 'string' && error.message ? error.message : fallback, {
      status: response.status,
      code: typeof error?.code === 'string' ? error.code : 'E_HTTP',
      details: error?.details,
    });
  }

  return {
    get: (url, signal) => request('GET', url, undefined, signal),
    post: (url, body = {}) => request('POST', url, body),
    put: (url, body = {}) => request('PUT', url, body),
    patch: (url, body = {}) => request('PATCH', url, body),
    del: (url) => request('DELETE', url),
  };
}
