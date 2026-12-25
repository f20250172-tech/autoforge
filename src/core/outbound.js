// @ts-check
/**
 * Requests to addresses that a model, a web page or a workflow supplied.
 *
 * `assertSafeUrl` resolves a host name to check it, and the connection resolves it again. A hostile DNS server can
 * answer the first question with a public address and the second with 127.0.0.1 ("DNS rebinding"). Here the address
 * is checked at the moment the socket connects, so what is connected to is what was checked. That needs node:http;
 * global fetch offers no such place.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { Readable, pipeline } from 'node:stream';
import zlib from 'node:zlib';
import { PolicyError, ValidationError } from './errors.js';
import { assertSafeUrl, isPrivateAddress } from './netguard.js';

/**
 * What callers of `createPinnedFetch` get: the part of a fetch Response that streams and headers need.
 * @typedef {Pick<Response, 'status' | 'ok' | 'headers' | 'body'>} PinnedResponse
 */

/** Headers that frame the message; setting them could smuggle a second request past the checks. */
const FRAMING_HEADERS = /^(?:transfer-encoding|upgrade|te|trailer|expect|keep-alive|proxy-.*)$/i;
/** Set by the connection itself; a caller's value has no use and does no harm. */
const OWN_HEADERS = new Set(['connection', 'content-length']);

/**
 * Check an address before a request. The connection is checked again by `sendRequest`.
 * @param {string} href @param {boolean} allowLocal
 * @returns {Promise<URL>}
 * @throws {PolicyError}
 */
export async function checkUrl(href, allowLocal) {
  const url = await assertSafeUrl(href, { allowLocal });
  // `[::ffff:127.0.0.1]` is normalised to `[::ffff:7f00:1]`. No public site is addressed through `::/16`.
  if (!allowLocal && url.hostname.startsWith('[::')) throw blocked(url.hostname);
  return url;
}

/** @param {string} host */
function blocked(host) {
  return new PolicyError(`Requests to private or local network addresses are blocked (${host})`);
}

/**
 * Resolves a name for a socket and refuses it when any of its addresses is private.
 * @type {import('node:net').LookupFunction}
 */
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const isBlocked = (/** @type {string} */ ip) => isPrivateAddress(ip) || ip.startsWith('::');
    if (addresses.length === 0 || addresses.some((a) => isBlocked(a.address))) {
      return callback(blocked(hostname), '', 0);
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

/**
 * Send one request; redirects are not followed. The caller has checked `url` with `checkUrl` or `assertSafeUrl`
 * (a host that is an IP address is not looked up, so nothing here would check it).
 * @param {URL} url
 * @param {{
 *   method: string, headers: Record<string, string>, body?: string, signal?: AbortSignal, allowLocal: boolean,
 * }} options
 * @returns {Promise<http.IncomingMessage>}
 */
export function sendRequest(url, { method, headers, body, signal, allowLocal }) {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) },
      signal,
      agent: false, // a pooled connection would skip the address check
      ...(allowLocal ? {} : { lookup: guardedLookup }),
    });
    req.on('response', resolve);
    req.on('error', reject); // stays attached: an error after the response arrives here as well
    req.end(body);
  });
}

/** These answers have no body, whatever their headers say. */
const WITHOUT_BODY = new Set([204, 205, 304]);
/** More layers of compression than this are an attack, not a saving. */
const MAX_ENCODINGS = 5;

/**
 * The body of a response, decompressed when the server compressed it. Errors surface while reading.
 *
 * As tolerant as fetch: servers and proxies announce compression for empty bodies, leave out the end of compressed
 * data, and send "deflate" without its header. The request was carried out all the same, so none of this may turn an
 * answer into a failure.
 * @param {http.IncomingMessage} res @param {string} method
 * @returns {Readable}
 */
export function bodyOf(res, method) {
  const isEmpty = method === 'HEAD' || WITHOUT_BODY.has(res.statusCode ?? 0) || res.headers['content-length'] === '0';
  const encodings = isEmpty ? [] : encodingsOf(res.headers['content-encoding']);
  if (encodings.length === 0) return res;
  /** @type {AsyncIterable<Buffer>} */
  let source = res;
  for (const encoding of encodings) source = decoded(source, encoding);
  const body = Readable.from(source, { objectMode: false });
  // Reading may wait for a server that has gone silent; ending the response is what ends that wait.
  body.once('close', () => res.destroy());
  return body;
}

/**
 * @param {string | undefined} header
 * @returns {string[]} in the order in which they are undone; empty: leave the body as it is
 */
function encodingsOf(header) {
  const encodings = (header ?? '').toLowerCase().split(',').map((name) => name.trim())
    .filter((name) => name !== '' && name !== 'identity').reverse();
  const isKnown = encodings.every((name) => ['gzip', 'x-gzip', 'deflate', 'br'].includes(name));
  return isKnown && encodings.length <= MAX_ENCODINGS ? encodings : [];
}

/** @param {AsyncIterable<Buffer>} source @param {string} encoding @returns {AsyncGenerator<Buffer, void, void>} */
async function* decoded(source, encoding) {
  const chunks = source[Symbol.asyncIterator]();
  let first = await chunks.next();
  while (!first.done && first.value.length === 0) first = await chunks.next();
  if (first.done) return; // zero bytes are an empty text, not damaged data
  const start = first.value;
  const whole = async function* () {
    yield start;
    yield* { [Symbol.asyncIterator]: () => chunks };
  };
  yield* pipeline(Readable.from(whole(), { objectMode: false }), decompressor(encoding, start[0]), () => {});
}

/** @param {string} encoding @param {number} firstByte */
function decompressor(encoding, firstByte) {
  if (encoding === 'br') {
    const { BROTLI_OPERATION_FLUSH: flush } = zlib.constants;
    return zlib.createBrotliDecompress({ flush, finishFlush: flush });
  }
  const { Z_SYNC_FLUSH: flush } = zlib.constants;
  const options = { flush, finishFlush: flush };
  // The zlib header, which "deflate" should have, starts with a byte that ends in 8; gzip data starts with 1f.
  const isRaw = encoding === 'deflate' && (firstByte & 0x0f) !== 8 && firstByte !== 0x1f;
  return isRaw ? zlib.createInflateRaw(options) : zlib.createUnzip(options);
}

/**
 * A replacement for `fetch` for one kind of use: `redirect: 'manual'`, bodies that are text, and an address that the
 * caller has checked.
 * @param {{ allowLocal: boolean }} options
 * @returns {(href: string, init?: { method?: string, headers?: ConstructorParameters<typeof Headers>[0], body?: string,
 *   signal?: AbortSignal }) => Promise<PinnedResponse>}
 */
export function createPinnedFetch({ allowLocal }) {
  return async (href, init = {}) => {
    const method = init.method ?? 'GET';
    /** @type {Record<string, string>} */
    const headers = { accept: '*/*', 'accept-encoding': 'gzip, br', 'user-agent': 'AutoForge' };
    for (const [name, value] of new Headers(init.headers)) {
      if (FRAMING_HEADERS.test(name)) {
        throw new ValidationError(`The header "${name}" is set automatically; leave it out.`);
      }
      if (!OWN_HEADERS.has(name)) headers[name] = value;
    }
    const res = await sendRequest(new URL(href), { method, headers, body: init.body, signal: init.signal, allowLocal });
    const status = res.statusCode ?? 0;
    const body = streamOf(bodyOf(res, method), res);
    return { status, ok: status >= 200 && status < 300, headers: headersOf(res), body };
  };
}

/** @param {http.IncomingMessage} res */
function headersOf(res) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    for (const item of [value ?? []].flat()) headers.append(name, item);
  }
  return headers;
}

/**
 * @param {import('node:stream').Readable} source @param {http.IncomingMessage} res
 * @returns {ReadableStream<Uint8Array>}
 */
function streamOf(source, res) {
  source.on('error', () => {}); // reported by the iterator, or of no interest after cancel()
  res.on('error', () => {});
  const iterator = source[Symbol.asyncIterator]();
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(new Uint8Array(value));
    },
    cancel() {
      source.destroy();
      res.destroy();
    },
  }, { highWaterMark: 0 });
}
