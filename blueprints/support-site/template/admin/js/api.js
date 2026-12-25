// @ts-check
/** The only place that talks to the server: CSRF token, readable errors and the way back to the login. */

/** An answer that is not a success. `message` can be shown as it is. */
export class ApiError extends Error {
  /**
   * @param {number} status @param {string} message
   * @param {{ code?: string, fields?: Record<string, string>, details?: any }} [more]
   */
  constructor(status, message, { code = '', fields = {}, details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    /** Messages by field name. */
    this.fields = fields;
    /** What the page needs to ask a question back, for some codes. */
    this.details = details;
  }
}

const TIMEOUT_MS = 75_000; // longer than the server needs to get a pairing code from WhatsApp

/** @type {{ csrf: string, admin: { id: number, username: string } | null }} */
export const session = { csrf: '', admin: null };

/** @type {() => void} */
let onSignedOut = () => {};
/** Called when the server no longer knows this login. @param {() => void} fn */
export function whenSignedOut(fn) {
  onSignedOut = fn;
}

/** Whether an error only means that the page was left in the meantime. @param {unknown} err */
export const isAbort = (err) => err instanceof DOMException && err.name === 'AbortError';

/**
 * @param {string} method @param {string} path below `/admin/api/`
 * @param {{ body?: unknown, signal?: AbortSignal }} [options]
 * @returns {Promise<Response>}
 */
async function send(method, path, { body, signal } = {}) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new DOMException('timeout', 'TimeoutError')), TIMEOUT_MS);
  const leave = () => stop.abort(new DOMException('left', 'AbortError'));
  signal?.addEventListener('abort', leave);
  if (signal?.aborted) leave();
  try {
    return await fetch(`api/${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(method === 'GET' ? {} : { 'X-CSRF-Token': session.csrf }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal: stop.signal,
    });
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new ApiError(0, 'The site cannot be reached. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', leave);
  }
}

/** @param {Response} response @returns {Promise<ApiError>} */
async function toError(response) {
  const { error } = await response.json().catch(() => ({ error: null }));
  let message = error?.message ?? `The server answered with an error (${response.status}).`;
  const wait = Number(response.headers.get('Retry-After'));
  // During an attack the next attempt may be used up as well, so no time is promised.
  if (response.status === 429 && wait > 0 && error?.code !== 'login_unknown') message += ` You can try again in ${wait} seconds.`;
  return new ApiError(response.status, message, { code: error?.code, fields: error?.fields,
    details: error?.details });
}

/**
 * @param {string} method @param {string} path @param {{ body?: unknown, signal?: AbortSignal }} [options]
 * @returns {Promise<Response>} a success
 */
async function request(method, path, options = {}) {
  let response = await send(method, path, options);
  if (response.ok) return response;
  let error = await toError(response);
  if (error.code === 'csrf' && await loadSession()) {
    // Somebody signed in again in another tab, which replaced the token but not the right to do this.
    response = await send(method, path, options);
    if (response.ok) return response;
    error = await toError(response);
  }
  if (error.status === 401 && path !== 'login' && path !== 'me') {
    session.csrf = '';
    session.admin = null;
    onSignedOut();
  }
  throw error;
}

/**
 * Call the admin API.
 * @param {string} method @param {string} path @param {{ body?: unknown, signal?: AbortSignal }} [options]
 * @returns {Promise<any>}
 * @throws {ApiError | DOMException} the latter (AbortError) when `signal` fired
 */
export async function api(method, path, options) {
  const response = await request(method, path, options);
  const data = await response.json();
  // The page may have been left between the headers and the end of the body.
  if (options?.signal?.aborted) throw new DOMException('left', 'AbortError');
  return data;
}

/** @param {string} path @param {{ signal?: AbortSignal }} [options] @returns {Promise<any>} */
export const get = (path, options) => api('GET', path, options);
/** @param {string} path @param {unknown} [body] @returns {Promise<any>} */
export const post = (path, body) => api('POST', path, { body });

/** Address with query; empty values are left out. @param {string} path @param {Record<string, any>} query */
export function withQuery(path, query) {
  const used = Object.entries(query).filter(([, value]) => value !== '' && value !== null && value !== undefined);
  return used.length === 0 ? path : `${path}?${new URLSearchParams(used.map(([k, v]) => [k, String(v)]))}`;
}

/** Load a file and hand it to the browser's downloads. @param {string} path */
export async function download(path) {
  const response = await request('GET', path);
  const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return name;
}

/** @param {{ csrf: string, admin: { id: number, username: string } }} answer */
function remember({ csrf, admin }) {
  session.csrf = csrf;
  session.admin = admin;
}

/** Why the sign-in link in the address did not work, for the login page. */
export let linkProblem = '';

/**
 * Sign in with the one-time link that `npm run set-password` prints: `/admin/#/sign-in/…`. The secret part leaves the
 * address at once, so that it stays neither in the history nor on the screen. @returns {Promise<boolean>}
 */
async function useSignInLink() {
  const token = /^#\/sign-in\/([\w-]+)$/.exec(location.hash)?.[1];
  if (!token) return false;
  history.replaceState(null, '', '#/');
  linkProblem = '';
  try {
    remember(await api('POST', 'login-link', { body: { token } }));
    return true;
  } catch (err) {
    if (!(err instanceof ApiError) || err.status === 0) throw err;
    linkProblem = err.message;
    return false;
  }
}

/** Ask who is signed in. @returns {Promise<boolean>} false when nobody is @throws {ApiError} when the site is down */
export async function loadSession() {
  if (await useSignInLink()) return true;
  try {
    const response = await send('GET', 'me', {});
    if (response.status === 401) return false;
    if (!response.ok) throw await toError(response);
    remember(await response.json());
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return false;
    throw err;
  }
}

/** @param {string} username @param {string} password */
export async function login(username, password) {
  remember(await api('POST', 'login', { body: { username, password } }));
}
