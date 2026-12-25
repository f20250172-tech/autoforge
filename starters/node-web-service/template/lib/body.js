// @ts-check
/** Reading request bodies: JSON and HTML forms, never more than 100 kB. */
import { HttpError } from './errors.js';

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */

export const BODY_LIMIT = 100_000;
/** How much of a too large upload is still read and thrown away before the answer. */
const DISCARD_BYTES = 1024 * 1024;
const DISCARD_MS = 1000;

/** Marks the error for a visitor who has left: there is nobody to answer. */
export const ABORTED = 'aborted';

/** @param {IncomingMessage} req @returns {Promise<Buffer>} @throws {HttpError} 413, or 400 when the visitor left */
function readBytes(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    let chunks = [];
    let size = 0;
    /** @type {NodeJS.Timeout | undefined} */
    let discarding;

    const cleanup = () => {
      clearTimeout(discarding);
      req.off('data', onData).off('end', onEnd).off('close', onLost).off('error', onLost);
      req.on('error', () => {}); // a late error without a listener would end the process
    };
    /** @param {HttpError} err */
    const fail = (err) => {
      cleanup();
      req.resume();
      reject(err);
    };
    const tooLarge = () => fail(new HttpError(413, `This is too much data (at most ${BODY_LIMIT / 1000} kB).`, {
      // The unread rest would be taken for the next request on this connection.
      headers: req.complete ? {} : { Connection: 'close' },
    }));
    // An answer while the visitor is still sending cuts the connection on many systems, and the 413 is never seen. So
    // the rest of a moderately large upload is swallowed first.
    const discard = () => {
      chunks = [];
      discarding = setTimeout(tooLarge, DISCARD_MS);
    };
    /** @param {Buffer} chunk */
    const onData = (chunk) => {
      size += chunk.length;
      if (!discarding && size > BODY_LIMIT) discard();
      if (!discarding) chunks.push(chunk);
      else if (size > BODY_LIMIT + DISCARD_BYTES) tooLarge();
    };
    const onEnd = () => {
      if (discarding) return tooLarge();
      cleanup();
      resolve(Buffer.concat(chunks, size));
    };
    const onLost = () => fail(new HttpError(400, 'The connection was closed too early.', { code: ABORTED }));

    if (req.destroyed && !req.complete) return onLost();
    if (Number(req.headers['content-length'] ?? 0) > BODY_LIMIT) discard();
    req.on('data', onData).on('end', onEnd).on('close', onLost).on('error', onLost);
  });
}

/** @param {Buffer} bytes @returns {string} */
function decode(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (err) {
    throw new HttpError(400, 'The text of this request is not valid UTF-8.', { cause: err });
  }
}

/** @param {string} text @returns {Record<string, any>} */
function parseJson(text) {
  let value;
  try {
    // A "__proto__" key would change the prototype of objects that are later merged.
    value = JSON.parse(text, (key, item) => (key === '__proto__' ? undefined : item));
  } catch (err) {
    throw new HttpError(400, 'The request is not valid JSON.', { cause: err });
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'The request must be a JSON object.');
  }
  return value;
}

/** @param {Iterable<[string, string]>} pairs @returns {Record<string, string>} the first of several values counts */
export function firstValues(pairs) {
  /** @type {Record<string, string>} */
  const out = Object.create(null);
  for (const [name, value] of pairs) if (!(name in out)) out[name] = value;
  return out;
}

/**
 * @param {IncomingMessage} req
 * @returns {Promise<{ body: Record<string, any>, rawBody: Buffer }>} an empty object when nothing was sent
 * @throws {HttpError} 400, 413 or 415
 */
export async function readBody(req) {
  const rawBody = await readBytes(req);
  if (rawBody.length === 0) return { body: {}, rawBody };
  const [type, ...parameters] = String(req.headers['content-type'] ?? '').toLowerCase().split(';').map((p) => p.trim());
  const charset = parameters.find((p) => p.startsWith('charset='))?.slice(8).replaceAll('"', '');
  const encoding = req.headers['content-encoding'] ?? 'identity';
  const plain = encoding === 'identity' && (!charset || /^utf-?8$/.test(charset));
  if (plain && /^application\/(?:[\w.+-]+\+)?json$/.test(type)) return { body: parseJson(decode(rawBody)), rawBody };
  if (plain && type === 'application/x-www-form-urlencoded') {
    return { body: firstValues(new URLSearchParams(decode(rawBody))), rawBody };
  }
  throw new HttpError(415, 'Send the data as JSON (Content-Type: application/json) or as an ordinary HTML form.');
}
