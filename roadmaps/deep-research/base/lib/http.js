// @ts-check
/**
 * Requests to a source, with everything that every source needs: a time limit, a size limit, two more tries when the
 * server fails, one kind of error for "wait before you ask again", and one for an answer that is not understood.
 *
 *   const answer = await getJson(url);                 // the answer, parsed
 *   const page = await getText(url);                   // the answer as text
 *   const answer = await postJson(url, { any: 'body' });
 *   const books = listIn(answer, 'found.books');       // a list of the answer, or a SourceError when it is not there
 *   const book = partIn(answer, 'found.book');         // the same for an object
 *   const answer = await findJson(url);                // the answer, or null when the source does not have the thing
 */

const USER_AGENT = 'research-tool/1.0'; // says nothing about who asks
/** Slow sources are slow, not broken: arXiv took between 2 and 27 seconds. AutoForge itself ends a tool after 30. */
const TRY_MS = 25_000;
const ALL_TRIES_MS = 27_000;
/** The list of all versions of a package that has thousands of them is 70 MB large. */
const MAX_BYTES = 120_000_000;
/** Pauses before the second and the third try. */
const PAUSES_MS = [250, 1_000];
const WAIT_MS = 60_000;

/** The source answered, but not with what was asked for. `status` is the HTTP status, when that was the reason, and
 * `body` what came with it. */
export class SourceError extends Error {
  /** @param {string} message @param {{ status?: number, body?: string, cause?: unknown }} [more] */
  constructor(message, { status, body, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'SourceError';
    this.status = status;
    this.body = body;
  }
}

/** The source wants a pause. Nobody may ask it again before `retryAfterMs` milliseconds are over. */
export class RateLimited extends SourceError {
  /** @param {number} retryAfterMs @param {number} [status] */
  constructor(retryAfterMs, status) {
    super(`the source asks to wait ${Math.ceil(retryAfterMs / 1000)} seconds`, { status });
    this.name = 'RateLimited';
    this.retryAfterMs = retryAfterMs;
  }
}

/** Codes with which sources say "too fast" inside an answer, whatever its HTTP status is. */
const THROTTLE_CODES = ['throttle_violation', 'ratelimited', 'maxlag'];
/** The same in plain words, at the beginning of an answer that is no JSON. */
const THROTTLE_WORDS = /^\s*(rate exceeded|please limit requests|too many requests)/i;

/** @param {Headers} headers @returns {number} milliseconds, from a number of seconds or a date */
function waitOf(headers) {
  const said = headers.get('retry-after')?.trim();
  if (!said) return WAIT_MS;
  const ms = /^\d+(\.\d+)?$/.test(said) ? Number(said) * 1000 : Date.parse(said) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? ms : WAIT_MS;
}

/** @param {Response} res */
function isThrottled(res) {
  if (res.status === 429) return true;
  if (res.status === 403) return res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after');
  return res.status === 503 && res.headers.has('retry-after');
}

/** @param {string} body */
function saysThrottled(body) {
  if (THROTTLE_WORDS.test(body)) return true;
  if (!THROTTLE_CODES.some((code) => body.includes(`"${code}"`))) return false;
  try {
    const { error, error_name: name } = JSON.parse(body);
    return THROTTLE_CODES.includes(name) || THROTTLE_CODES.includes(error?.code);
  } catch {
    return false;
  }
}

/** @param {Response} res @returns {Promise<string>} the body, never more than MAX_BYTES */
async function bodyOf(res) {
  /** @type {Uint8Array[]} */
  const parts = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MAX_BYTES) throw new SourceError(`the answer is larger than ${MAX_BYTES / 1_000_000} MB`);
    parts.push(part);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

/** @param {string} body what the source says about an error, in one short line */
const inShort = (body) => (/^\s*</.test(body) ? '' : body.replace(/\s+/g, ' ').trim().slice(0, 200));

/** @param {string | URL} url @param {{ method?: string, headers?: Record<string, string>, body?: string }} init */
async function request(url, { headers, ...init }) {
  const all = AbortSignal.timeout(ALL_TRIES_MS);
  for (let failed = 0; ; failed++) {
    let res;
    let body;
    try {
      const signal = AbortSignal.any([all, AbortSignal.timeout(TRY_MS)]);
      res = await fetch(String(url), { ...init, headers: { 'user-agent': USER_AGENT, ...headers }, signal });
      if (isThrottled(res)) throw new RateLimited(waitOf(res.headers), res.status);
      body = await bodyOf(res);
    } catch (err) {
      const { name, message, cause } = /** @type {Error & { cause?: { code?: unknown, message?: string } }} */ (err);
      if (err instanceof SourceError || name === 'WrongRequest') throw err;
      if (name === 'TimeoutError') throw new SourceError('the source did not answer in time', { cause: err });
      // Some errors carry a number there, which tells a person nothing.
      const why = typeof cause?.code === 'string' ? cause.code : cause?.message || message;
      throw new SourceError(`the source could not be reached: ${why}`, { cause: err });
    }
    if (saysThrottled(body)) throw new RateLimited(waitOf(res.headers), res.status);
    if (res.ok) return body;
    if (res.status < 500 || failed >= PAUSES_MS.length) {
      const said = inShort(body);
      const { status } = res;
      throw new SourceError(`the source answered HTTP ${status}${said ? `: ${said}` : ''}`, { status, body });
    }
    await new Promise((resolve) => { setTimeout(resolve, PAUSES_MS[failed]); });
  }
}

/** @param {string} body @returns {any} an object or an array, so that a field of it can be read */
function parsed(body) {
  let answer;
  try {
    answer = JSON.parse(body);
  } catch (err) {
    throw new SourceError('the source did not answer with JSON', { cause: err });
  }
  if (typeof answer !== 'object' || answer === null) throw new SourceError('the source answered without any data');
  return answer;
}

/** @param {string} [body] */
function isJson(body = '') {
  try {
    return Boolean(parsed(body));
  } catch {
    return false;
  }
}

/** @param {string | URL} url @param {{ headers?: Record<string, string> }} [options]
 * @returns {Promise<any>} the parsed answer */
export async function getJson(url, { headers } = {}) {
  return parsed(await request(url, { headers: { accept: 'application/json', ...headers } }));
}

/**
 * getJson for one thing that has an address of its own. Only the source itself can say that it does not have it: a 404
 * with a page instead of JSON comes from a wrong address or from something in between, and stays an error.
 * @param {string | URL} url @param {{ headers?: Record<string, string> }} [options]
 * @returns {Promise<any>} the parsed answer, or null when the source says in JSON that it does not have the thing (404)
 */
export async function findJson(url, options) {
  try {
    return await getJson(url, options);
  } catch (err) {
    if (err instanceof SourceError && err.status === 404 && isJson(err.body)) return null;
    throw err;
  }
}

/** @param {string | URL} url @param {{ headers?: Record<string, string> }} [options] @returns {Promise<string>} */
export async function getText(url, { headers } = {}) {
  return await request(url, { headers });
}

/** @param {string | URL} url @param {unknown} value sent as JSON
 * @param {{ headers?: Record<string, string> }} [options]
 * @returns {Promise<any>} */
export async function postJson(url, value, { headers } = {}) {
  const all = { accept: 'application/json', 'content-type': 'application/json', ...headers };
  return parsed(await request(url, { method: 'POST', body: JSON.stringify(value), headers: all }));
}

/** What a source says about an error inside its answer, wherever it stands. @param {any} answer @returns {string} */
function complaintIn(answer) {
  const error = answer?.error ?? answer;
  const said = [error, error?.info, error?.message, error?.error_message, error?.errMsg, error?.code]
    .find((text) => typeof text === 'string');
  return said ? `: ${inShort(said)}` : '';
}

/** @param {any} answer @param {string} path */
function placeIn(answer, path) {
  let part = answer;
  for (const name of path.split('.').filter(Boolean)) part = part?.[name];
  return part;
}

/**
 * Takes an object out of an answer, or says that the answer is not understood.
 * @param {any} answer @param {string} path where the object stands, such as "query.page"
 * @returns {any}
 */
export function partIn(answer, path) {
  const part = placeIn(answer, path);
  if (typeof part === 'object' && part !== null && !Array.isArray(part)) return part;
  throw new SourceError(`the source answered without the part ${path}${complaintIn(answer)}`);
}

/**
 * Takes a list out of an answer. "Nothing found" is an empty list. An answer without the list says something else: the
 * source reports an error, or its form has changed, and then nobody knows whether there is something.
 * @param {any} answer @param {string} path where the list stands, such as "query.search"; '' for the answer itself
 * @returns {any[]}
 */
export function listIn(answer, path) {
  const part = placeIn(answer, path);
  if (Array.isArray(part)) return part;
  throw new SourceError(`the source answered without the list ${path || 'that was asked for'}${complaintIn(answer)}`);
}
