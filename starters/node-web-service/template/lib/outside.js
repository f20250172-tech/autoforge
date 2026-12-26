// @ts-check
/**
 * The one way for a feature to ask another service, such as WhatsApp, e-mail or a payment page:
 *
 *   const { status, json } = await outside('https://api.example.com/messages', { headers, body: { to, text } });
 *
 * In a test nothing leaves the computer: `site.outside(address, answer)` of lib/testing.js answers instead.
 */
import { HttpError } from './errors.js';

/** @typedef {{ status: number, json: any, text: string }} OutsideAnswer `json`: null when the answer is no JSON */
/**
 * @typedef {object} OutsideOptions
 * @property {string} [method]                    GET, or POST when there is a body
 * @property {Record<string, string>} [headers]
 * @property {unknown} [body]                     an object is sent as JSON; a text or URLSearchParams as they are
 */
/** @typedef {{ method: string, url: string, headers: Record<string, string>, body: any }} OutsideRequest */
/** @typedef {(request: OutsideRequest) => Promise<OutsideAnswer>} StandIn */

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1_000_000;

/**
 * For the visitor; the log names the cause. A handler that can go on without the other service catches this.
 * @param {string} host @param {unknown} cause
 */
export const notReached = (host, cause) => new HttpError(502,
  'Another service that is needed for this does not answer. Please try again in a few minutes.',
  { code: 'outside', cause: new Error(`${host}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause }) });

/** @param {string} text @returns {any} */
export const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** @param {Response} response @returns {Promise<string>} */
async function readText(response) {
  /** @type {Uint8Array[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) { // leaving the loop ends the connection
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('the answer is larger than 1 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {{ standIn?: StandIn, fetchImpl?: typeof fetch, timeoutMs?: number }} [deps] all of them for tests
 */
export function createOutside({ standIn, fetchImpl = fetch, timeoutMs = TIMEOUT_MS } = {}) {
  /**
   * Ask another service. Redirects are not followed: they are an answer like others, also one with an error status.
   * @param {string} url begins with https:// @param {OutsideOptions} [options] @returns {Promise<OutsideAnswer>}
   * @throws {HttpError} 502 when the service cannot be reached within 10 seconds or sends more than 1 MB
   */
  return async function outside(url, options = {}) {
    const target = typeof url === 'string' && URL.canParse(url) ? new URL(url) : null;
    if (target?.protocol !== 'https:' || target.username || target.password) {
      throw new TypeError("outside(url, options) needs a full address that begins with https://, for example "
        + "'https://api.example.com/messages'. A key belongs into options.headers.");
    }
    const { method: said, headers = {}, body, ...others } = options;
    const [unknown] = Object.keys(others);
    if (unknown !== undefined) {
      throw new TypeError(`outside(url, options) does not know the option "${unknown}". It takes: method, headers, body.`);
    }
    const method = (said ?? (body === undefined ? 'GET' : 'POST')).toUpperCase();
    if (method === 'GET' && body !== undefined) throw new TypeError('outside(): a GET has no body. Use method: \'POST\'.');
    if (standIn) return standIn({ method, url: target.href, headers, body });

    const sent = new Headers(headers);
    const raw = typeof body === 'string' || body instanceof URLSearchParams || body instanceof Uint8Array;
    if (body !== undefined && !raw && !sent.has('content-type')) sent.set('content-type', 'application/json');
    try {
      const response = await fetchImpl(target, {
        method, headers: sent, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
        body: raw || body === undefined ? /** @type {any} */ (body) : JSON.stringify(body),
      });
      const text = await readText(response);
      return { status: response.status, json: parseJson(text), text };
    } catch (err) {
      // Without the path and the query, which can hold a key.
      throw notReached(target.host, /** @type {any} */ (err)?.cause ?? err);
    }
  };
}
