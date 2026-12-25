// @ts-check
/**
 * Request body readers with hard size limits (SPEC §5): JSON up to 64 KB by default; routes that must verify a
 * signature read the exact raw bytes with their own limit. Handlers normally use `ctx.readJson()` / `ctx.readRaw()`.
 */
import { HttpError, isPlainObject } from '../util.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */

export const JSON_BODY_LIMIT = 64 * 1024;

/** Limit for `POST /webhooks/whatsapp`; Meta sends batches of up to 3 MB. */
export const WEBHOOK_BODY_LIMIT = 3 * 1024 * 1024;

/** How much of a too-large upload is still read (and thrown away) before answering. */
const DISCARD_BYTES = 1024 * 1024;
const DISCARD_MS = 1000;

/**
 * Read the exact bytes of the body.
 * @param {IncomingMessage} req
 * @param {{ limit?: number }} [options]
 * @returns {Promise<Buffer>}
 * @throws {HttpError} 413 above the limit, 400 when the client disconnects
 */
export function readRawBody(req, { limit = JSON_BODY_LIMIT } = {}) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    let chunks = [];
    let size = 0;
    /** @type {NodeJS.Timeout | undefined} */
    let timer;

    /** @param {HttpError} err */
    const fail = (err) => {
      cleanup();
      req.resume();
      reject(err);
    };
    const tooLarge = () => fail(new HttpError(413, `The request is too large (limit ${Math.floor(limit / 1024)} KB).`, {
      // An unread rest of the upload would be taken for the next request on this connection.
      headers: req.complete ? {} : { Connection: 'close' },
    }));
    // Answering while the client is still sending resets the connection on many systems and the client never sees the
    // 413. So the rest of a moderately large upload is swallowed first, within limits.
    const beginDiscard = () => {
      chunks = [];
      timer = setTimeout(tooLarge, DISCARD_MS);
    };
    /** @param {Buffer} chunk */
    const onData = (chunk) => {
      size += chunk.length;
      if (!timer && size > limit) beginDiscard();
      if (!timer) chunks.push(chunk);
      else if (size > limit + DISCARD_BYTES) tooLarge();
    };
    const onEnd = () => {
      if (timer) return tooLarge();
      cleanup();
      resolve(Buffer.concat(chunks, size));
    };
    const onLost = () => fail(new HttpError(400, 'The connection was closed too early.', { code: 'aborted' }));
    const cleanup = () => {
      clearTimeout(timer);
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('close', onLost);
      req.off('error', onLost);
      // A late 'error' event without a listener would crash the process.
      req.on('error', () => {});
    };

    if (req.destroyed && !req.complete) {
      onLost();
      return;
    }
    if (req.readableEnded) {
      reject(new Error('The request body was already read; use ctx.readJson()/ctx.readRaw(), which remember it.'));
      return;
    }
    if (Number(req.headers['content-length'] ?? 0) > limit) beginDiscard();
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('close', onLost);
    req.on('error', onLost);
  });
}

/**
 * Check the content type of a JSON request. Demanding `application/json` also stops cross-site HTML forms, which can
 * only send other types.
 * @param {IncomingMessage} req
 * @throws {HttpError} 415
 */
export function requireJsonType(req) {
  const type = String(req.headers['content-type'] ?? '');
  const [mime, ...parameters] = type.split(';').map((part) => part.trim().toLowerCase());
  const charset = parameters.find((p) => p.startsWith('charset='))?.slice(8).replaceAll('"', '');
  const encoding = String(req.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  const isJson = /^application\/(?:[a-z0-9.!#$&^_-]+\+)?json$/.test(mime);
  if (!isJson || (charset && charset !== 'utf-8' && charset !== 'utf8')) {
    throw new HttpError(415, 'Send the data as JSON (Content-Type: application/json).');
  }
  if (encoding !== 'identity') throw new HttpError(415, 'Compressed request bodies are not supported.');
}

/**
 * @param {Uint8Array} bytes
 * @returns {any}
 * @throws {HttpError} 400
 */
export function parseJsonBytes(bytes) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // A "__proto__" key would change the prototype of objects that are later merged with Object.assign.
    return text.includes('__proto__') || text.includes('\\u')
      ? JSON.parse(text, (key, value) => (key === '__proto__' ? undefined : value))
      : JSON.parse(text);
  } catch (err) {
    throw new HttpError(400, 'The request body is not valid JSON.', { code: 'invalid_json', cause: err });
  }
}

/**
 * Read a JSON object.
 * @param {IncomingMessage} req
 * @param {{ limit?: number, allowEmpty?: boolean }} [options] `allowEmpty`: no body at all counts as `{}`
 * @returns {Promise<Record<string, any>>}
 * @throws {HttpError} 413, 415 or 400
 */
export async function readJsonBody(req, options = {}) {
  const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;
  if (!hasBody && options.allowEmpty) return {};
  requireJsonType(req);
  return asJsonObject(await readRawBody(req, { limit: options.limit }));
}

/**
 * @param {Uint8Array} bytes
 * @returns {Record<string, any>}
 */
function asJsonObject(bytes) {
  const value = parseJsonBytes(bytes);
  if (!isPlainObject(value)) {
    throw new HttpError(400, 'The request body must be a JSON object.', { code: 'invalid_json' });
  }
  return value;
}
