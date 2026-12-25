// @ts-check
/**
 * The tools every agent and workflow can use: files, commands, HTTP, web research and the research base.
 *
 * Everything in `input` comes from a model or a workflow file and is untrusted: paths go through `resolveInside`,
 * commands through the command policy, URLs through the network guard.
 */
import dns from 'node:dns';
import fsp from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';
import { applyEdit } from '../agent/protocol.js';
import {
  CancelledError, ForgeError, NotFoundError, PolicyError, TimeoutError, ValidationError, errorMessage,
} from '../core/errors.js';
import { isProbablyBinary, listFiles, removeDir, resolveInside, toPosix, writeFileAtomic } from '../core/fsx.js';
import { assertSafeUrl, isPrivateAddress } from '../core/netguard.js';
import { runCommand } from '../core/proc.js';
import { SETTINGS, getSetting } from '../core/settings.js';
import { trimLog } from '../llm/text.js';
import { assertCommandAllowed, getSafety } from './policy.js';

/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').ToolContext} ToolContext */
/** @typedef {import('../types.js').ToolRegistry} ToolRegistry */
/** @typedef {import('./registry.js').TimedToolDefinition} TimedToolDefinition */

const MAX_READ_BYTES = 200_000;
/** Larger files are not text a person or model wrote; searching and patching skip them. */
const MAX_TEXT_FILE_BYTES = 2_000_000;
const MAX_SEARCH_FILES = 10_000;
const MAX_MATCH_CHARS = 300;
const REGEX_BUDGET_MS = 10_000;
const HTTP_TIMEOUT_MS = 30_000;
const HTTP_MAX_BYTES = 1_000_000;
const HTTP_MAX_REDIRECTS = 5;
const MAX_PAGE_CHARS = 100_000;
/** Time a timed-out command needs to be killed before the registry's own deadline may strike. */
const SHELL_MARGIN_MS = 15_000;

/** @param {Record<string, JsonSchema>} properties @param {string[]} [required] @returns {JsonSchema} */
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
/** @type {JsonSchema} */
const PATH = { type: 'string', minLength: 1, maxLength: 1000, description: 'path relative to the project folder' };

/**
 * Register the built-in tools (ARCHITECTURE.md section 7).
 * @param {ToolRegistry} registry
 * @returns {void}
 */
export function registerBuiltinTools(registry) {
  /** @type {Array<Omit<TimedToolDefinition, 'source'>>} */
  const tools = [
    {
      name: 'fs.list',
      risk: 'safe',
      description: 'List the files of the project (or of one folder), without dependencies and build output.',
      inputSchema: object({
        dir: { type: 'string', maxLength: 1000, description: 'folder relative to the project, default: all' },
        maxFiles: { type: 'integer', minimum: 1, maximum: 5000, default: 500 },
      }),
      handler: fsList,
    },
    {
      name: 'fs.read',
      risk: 'safe',
      description: 'Read a text file. "truncated" is true when only the beginning was returned.',
      inputSchema: object({
        path: PATH,
        maxBytes: { type: 'integer', minimum: 1, maximum: MAX_READ_BYTES, default: MAX_READ_BYTES },
      }, ['path']),
      handler: fsRead,
    },
    {
      name: 'fs.search',
      risk: 'safe',
      description: 'Find lines that contain a text (case-sensitive), or match a JavaScript regular expression.',
      inputSchema: object({
        pattern: { type: 'string', minLength: 1, maxLength: 1000, description: 'searched within single lines' },
        regex: { type: 'boolean', default: false },
        maxResults: { type: 'integer', minimum: 1, maximum: 500, default: 50 },
      }, ['pattern']),
      handler: fsSearch,
    },
    {
      name: 'fs.write',
      risk: 'write',
      description: 'Create or completely replace a text file. Folders are created as needed.',
      inputSchema: object({ path: PATH, content: { type: 'string' } }, ['path', 'content']),
      handler: fsWrite,
    },
    {
      name: 'fs.patch',
      risk: 'write',
      description: 'Replace one passage of a file. "search" must be whole lines that occur exactly once in the file.',
      inputSchema: object({
        path: PATH, search: { type: 'string' }, replace: { type: 'string' },
      }, ['path', 'search', 'replace']),
      handler: fsPatch,
    },
    {
      name: 'fs.delete',
      risk: 'write',
      description: 'Delete a file, or a folder with everything in it. "deleted" is false when it did not exist.',
      inputSchema: object({ path: PATH }, ['path']),
      handler: fsDelete,
    },
    {
      name: 'shell.run',
      risk: 'exec',
      description: 'Run a program in the project folder. There is no shell: pipes, "&&" and "cd" do not work. '
        + 'Put the program in "cmd" and each argument separately in "args".',
      inputSchema: object({
        cmd: { type: 'string', minLength: 1, maxLength: 1000, description: 'e.g. "npm"' },
        args: { type: 'array', items: { type: 'string' }, maxItems: 500, default: [], description: 'e.g. ["test"]' },
        timeoutMs: { type: 'integer', minimum: 1, description: 'can only shorten the configured limit' },
      }, ['cmd']),
      timeoutMs: (input, ctx) => shellTimeout(input, ctx) + SHELL_MARGIN_MS,
      handler: shellRun,
    },
    {
      name: 'http.fetch',
      risk: 'network',
      description: 'Send an HTTP request and return the response as text. Use web.read to read an article.',
      inputSchema: object({
        url: { type: 'string', minLength: 1, maxLength: 8000 },
        method: { type: 'string', enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'], default: 'GET' },
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        body: { type: ['string', 'object', 'array'], description: 'text, or a value that is sent as JSON' },
      }, ['url']),
      handler: httpFetch,
    },
    {
      name: 'web.search',
      risk: 'network',
      description: 'Search the web. Returns titles, addresses and snippets; read promising pages with web.read.',
      inputSchema: object({
        query: { type: 'string', minLength: 1, maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 8 },
      }, ['query']),
      handler: async (input, ctx) => ({
        results: await ctx.services.web.search(input.query, { limit: input.limit, signal: ctx.signal }),
      }),
    },
    {
      name: 'web.read',
      risk: 'network',
      description: 'Fetch a web page and return its readable text.',
      inputSchema: object({ url: { type: 'string', minLength: 1, maxLength: 8000 } }, ['url']),
      handler: async (input, ctx) => {
        const page = await ctx.services.web.fetchPage(input.url, { signal: ctx.signal });
        const truncated = page.text.length > MAX_PAGE_CHARS;
        return { url: page.url, title: page.title, text: page.text.slice(0, MAX_PAGE_CHARS), truncated };
      },
    },
    {
      name: 'kb.search',
      risk: 'safe',
      description: 'Search the local research base (saved pages, documents and notes).',
      inputSchema: object({
        query: { type: 'string', minLength: 1, maxLength: 500 },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 8 },
        collection: { type: 'string', minLength: 1, maxLength: 200 },
      }, ['query']),
      handler: async (input, ctx) => ({
        hits: ctx.services.research
          .search(input.query, { limit: input.limit, collection: input.collection })
          .map(({ title, uri, snippet, text }) => ({ title, uri, snippet, text })),
      }),
    },
    {
      name: 'kb.add',
      risk: 'write',
      description: 'Save a text in the local research base so that later work can find it.',
      inputSchema: object({
        title: { type: 'string', minLength: 1, maxLength: 500 },
        text: { type: 'string', minLength: 1 },
        uri: { type: 'string', minLength: 1, maxLength: 8000, description: 'where the text comes from' },
        collection: { type: 'string', minLength: 1, maxLength: 200 },
      }, ['title', 'text']),
      handler: async (input, ctx) => ({ sourceId: ctx.services.research.addText(input).id }),
    },
  ];
  for (const tool of tools) registry.register(/** @type {TimedToolDefinition} */ ({ ...tool, source: 'builtin' }));
}

/* ------------------------------------------------------------------------------------------------
 * Files
 * ---------------------------------------------------------------------------------------------- */

/** @param {ToolContext} ctx @returns {string} */
function workspaceOf(ctx) {
  if (!ctx.workspace) throw new PolicyError('This tool needs a project folder, and none is available here.');
  return ctx.workspace;
}

/**
 * Turn file system errors into messages a model can act on, without revealing absolute paths.
 * @template T
 * @param {string} shown path as given by the caller
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
async function fileOperation(shown, work) {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ForgeError || !err.code) throw err;
    if (err.code === 'ENOENT') throw new NotFoundError(`"${shown}" in the project folder`, { path: shown });
    if (err.code === 'EISDIR') throw new ValidationError(`"${shown}" is a folder, not a file.`);
    if (err.code === 'ENOTDIR' || err.code === 'EEXIST') {
      throw new ValidationError(`"${shown}" cannot be used: a part of the path is a file, not a folder.`);
    }
    throw new ForgeError(`Cannot access "${shown}": ${err.code}`, {
      code: 'E_FILE', details: { path: shown }, cause: err,
    });
  }
}

/**
 * The first `maxBytes` of a regular text file.
 * @param {string} file @param {string} shown @param {number} maxBytes
 * @returns {Promise<{ bytes: Buffer, truncated: boolean }>}
 */
async function readTextBytes(file, shown, maxBytes) {
  const stat = await fsp.stat(file); // before opening: opening a FIFO would block
  if (stat.isDirectory()) {
    throw new ValidationError(`"${shown}" is a folder, not a file. Use fs.list to see its files.`);
  }
  if (!stat.isFile()) throw new ValidationError(`"${shown}" is not a regular file.`);
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes));
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const bytes = buffer.subarray(0, length);
    if (isProbablyBinary(bytes)) throw new ValidationError(`"${shown}" is a binary file and cannot be used as text.`);
    return { bytes, truncated: stat.size > maxBytes };
  } finally {
    await handle.close();
  }
}

/** @param {{ dir?: string, maxFiles: number }} input @param {ToolContext} ctx */
async function fsList(input, ctx) {
  const workspace = workspaceOf(ctx);
  const dir = input.dir?.trim() || '.';
  const target = resolveInside(workspace, dir);
  return fileOperation(dir, async () => {
    if (!(await fsp.stat(target)).isDirectory()) throw new ValidationError(`"${dir}" is a file, not a folder.`);
    const found = await listFiles(target, { maxFiles: input.maxFiles + 1 });
    const prefix = toPosix(path.relative(path.resolve(workspace), target));
    return {
      files: found.slice(0, input.maxFiles).map((f) => (prefix ? `${prefix}/${f}` : f)),
      truncated: found.length > input.maxFiles,
    };
  });
}

/** @param {{ path: string, maxBytes: number }} input @param {ToolContext} ctx */
async function fsRead(input, ctx) {
  const file = resolveInside(workspaceOf(ctx), input.path);
  return fileOperation(input.path, async () => {
    const { bytes, truncated } = await readTextBytes(file, input.path, input.maxBytes);
    // `stream` drops a character that was cut in half by the limit instead of showing a replacement mark.
    return { path: input.path, content: new TextDecoder().decode(bytes, { stream: truncated }), truncated };
  });
}

/** @param {{ path: string, content: string }} input @param {ToolContext} ctx */
async function fsWrite(input, ctx) {
  const file = resolveInside(workspaceOf(ctx), input.path);
  return fileOperation(input.path, async () => {
    const existing = await fsp.stat(file).catch(() => null);
    if (existing?.isDirectory()) throw new ValidationError(`"${input.path}" is a folder; give the path of a file.`);
    await writeFileAtomic(file, input.content);
    return { path: input.path, bytes: Buffer.byteLength(input.content) };
  });
}

/** @param {{ path: string, search: string, replace: string }} input @param {ToolContext} ctx */
async function fsPatch(input, ctx) {
  const file = resolveInside(workspaceOf(ctx), input.path);
  return fileOperation(input.path, async () => {
    const { bytes, truncated } = await readTextBytes(file, input.path, MAX_TEXT_FILE_BYTES);
    if (truncated) throw new ValidationError(`"${input.path}" is too large to patch.`);
    let original;
    try {
      original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      // Writing it back as UTF-8 would silently damage every non-ASCII character.
      throw new ValidationError(`"${input.path}" is not UTF-8 text and cannot be patched.`);
    }
    const result = applyEdit(original, input.search, input.replace);
    if (!result.ok) {
      const hint = result.hint ? `\n${result.hint}` : '';
      throw new ValidationError(`Could not patch "${input.path}": ${result.reason}.${hint}`);
    }
    await writeFileAtomic(file, result.content);
    return { path: input.path, replaced: true };
  });
}

/** @param {{ path: string }} input @param {ToolContext} ctx */
async function fsDelete(input, ctx) {
  const workspace = workspaceOf(ctx);
  const target = resolveInside(workspace, input.path);
  if (target === path.resolve(workspace)) throw new PolicyError('The project folder itself cannot be deleted.');
  return fileOperation(input.path, async () => {
    const stat = await fsp.lstat(target).catch((err) => {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
      throw err;
    });
    if (!stat) return { deleted: false };
    if (stat.isDirectory()) await removeDir(target);
    else await fsp.rm(target, { force: true }); // for a link: the link, not what it points to
    return { deleted: true };
  });
}

/* ------------------------------------------------------------------------------------------------
 * Search
 * ---------------------------------------------------------------------------------------------- */

/** @typedef {(text: string, limit: number) => Promise<Array<{ line: number, text: string }>>} LineMatcher */

/** @param {{ pattern: string, regex: boolean, maxResults: number }} input @param {ToolContext} ctx */
async function fsSearch(input, ctx) {
  const workspace = workspaceOf(ctx);
  const matcher = input.regex
    ? regexMatcher(input.pattern, ctx.signal)
    : { find: plainMatcher(input.pattern), close() {} };
  /** @type {Array<{ path: string, line: number, text: string }>} */
  const matches = [];
  try {
    for (const rel of await fileOperation('.', () => listFiles(workspace, { maxFiles: MAX_SEARCH_FILES }))) {
      if (ctx.signal?.aborted) throw new CancelledError();
      const text = await readSearchable(path.join(workspace, rel));
      if (text === null) continue;
      const hits = await matcher.find(text, input.maxResults - matches.length);
      matches.push(...hits.map((hit) => ({ path: rel, ...hit })));
      if (matches.length >= input.maxResults) break;
    }
  } finally {
    matcher.close();
  }
  return { matches };
}

/** @param {string} file @returns {Promise<string | null>} null for binary, oversized and unreadable files */
async function readSearchable(file) {
  try {
    if ((await fsp.stat(file)).size > MAX_TEXT_FILE_BYTES) return null;
    const bytes = await fsp.readFile(file);
    return isProbablyBinary(bytes) ? null : bytes.toString('utf8');
  } catch {
    return null; // removed or locked since it was listed; the other files are still worth searching
  }
}

/** @param {string} needle @returns {LineMatcher} */
function plainMatcher(needle) {
  return async (text, limit) => {
    /** @type {Array<{ line: number, text: string }>} */
    const hits = [];
    if (!text.includes(needle)) return hits;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length && hits.length < limit; i++) {
      if (lines[i].includes(needle)) hits.push({ line: i + 1, text: lines[i].trim().slice(0, MAX_MATCH_CHARS) });
    }
    return hits;
  };
}

/** Constant source, run in a worker thread; the pattern and the text arrive as data. */
const REGEX_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const re = new RegExp(workerData.pattern);
parentPort.on('message', ({ text, limit }) => {
  const hits = [];
  const lines = text.split(/\\r?\\n/);
  for (let i = 0; i < lines.length && hits.length < limit; i++) {
    if (re.test(lines[i])) hits.push({ line: i + 1, text: lines[i].trim().slice(0, workerData.maxChars) });
  }
  parentPort.postMessage(hits);
});`;

/**
 * A regular expression from a model can take exponential time, and JavaScript cannot interrupt one on its own
 * thread: it would freeze all of AutoForge. In a worker it can be stopped.
 * @param {string} pattern
 * @param {AbortSignal} [signal]
 * @returns {{ find: LineMatcher, close(): void }}
 */
function regexMatcher(pattern, signal) {
  try {
    new RegExp(pattern);
  } catch (err) {
    throw new ValidationError(`Invalid regular expression: ${errorMessage(err)}`, [
      { path: 'pattern', message: errorMessage(err) },
    ]);
  }
  const worker = new Worker(REGEX_WORKER, {
    eval: true, env: {}, workerData: { pattern, maxChars: MAX_MATCH_CHARS },
  });
  /** @type {(err: Error) => void} */
  let fail = () => {};
  /** @type {Promise<never>} */
  const failed = new Promise((_, reject) => {
    fail = reject;
  });
  failed.catch(() => {}); // it may fail while no search is waiting
  const timer = setTimeout(() => {
    fail(new ValidationError(`The regular expression is too slow (over ${REGEX_BUDGET_MS / 1000} s). Simplify it.`));
  }, REGEX_BUDGET_MS);
  const onAbort = () => fail(new CancelledError());
  signal?.addEventListener('abort', onAbort, { once: true });
  worker.on('error', (err) => {
    fail(new ForgeError(`The search failed: ${errorMessage(err)}`, { code: 'E_TOOL', cause: err }));
  });
  worker.on('exit', () => fail(new ForgeError('The search ended unexpectedly.', { code: 'E_TOOL' })));
  return {
    find: (text, limit) => Promise.race([
      failed,
      new Promise((resolve) => {
        worker.once('message', resolve);
        worker.postMessage({ text, limit });
      }),
    ]),
    close() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      void worker.terminate();
    },
  };
}

/* ------------------------------------------------------------------------------------------------
 * Commands
 * ---------------------------------------------------------------------------------------------- */

/** @param {{ timeoutMs?: number }} input @param {ToolContext} ctx */
function shellTimeout(input, ctx) {
  const limit = getSafety(ctx.services.settings).commandTimeoutMs;
  return Math.min(input.timeoutMs ?? limit, limit);
}

/** @param {{ cmd: string, args: string[], timeoutMs?: number }} input @param {ToolContext} ctx */
async function shellRun(input, ctx) {
  const cwd = workspaceOf(ctx);
  const safety = getSafety(ctx.services.settings);
  assertCommandAllowed(input, safety, { cwd, warn: ctx.log });
  const { code, output, timedOut } = await runCommand({
    cmd: input.cmd,
    args: input.args,
    cwd,
    timeoutMs: shellTimeout(input, ctx),
    maxOutputBytes: safety.maxOutputBytes,
    signal: ctx.signal,
  });
  return { code, output: trimLog(output), timedOut };
}

/* ------------------------------------------------------------------------------------------------
 * HTTP
 * ---------------------------------------------------------------------------------------------- */

/** Headers that frame the message or choose the server; setting them could smuggle a request past the checks. */
const FORBIDDEN_HEADERS =
  /^(?:host|connection|content-length|transfer-encoding|upgrade|te|trailer|expect|accept-encoding|proxy-.*)$/i;
/** The only caller headers that follow a redirect to another origin: all others may carry credentials. */
const PORTABLE_HEADERS = new Set(['accept', 'accept-encoding', 'accept-language', 'content-type', 'user-agent']);

/**
 * @param {{ url: string, method: string, headers?: Record<string, string>, body?: unknown }} input
 * @param {ToolContext} ctx
 */
async function httpFetch(input, ctx) {
  const { allowLocal } = getSetting(ctx.services.settings, SETTINGS.RESEARCH);
  let { method } = input;
  /** @type {Record<string, string>} */
  let headers = { 'user-agent': 'AutoForge', 'accept-encoding': 'identity' };
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (FORBIDDEN_HEADERS.test(name)) {
      throw new ValidationError(`The header "${name}" is set automatically; leave it out.`);
    }
    headers[name.toLowerCase()] = value;
  }
  /** @type {string | undefined} */
  let body;
  if (input.body !== undefined) {
    if (method === 'GET' || method === 'HEAD') throw new ValidationError(`A ${method} request cannot have a body.`);
    body = typeof input.body === 'string' ? input.body : JSON.stringify(input.body);
    if (typeof input.body !== 'string') headers['content-type'] ??= 'application/json';
  }

  const timeout = AbortSignal.timeout(HTTP_TIMEOUT_MS);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  let url = await checkUrl(input.url, allowLocal);
  try {
    for (let hops = 0; ; hops++) {
      const res = await sendRequest(url, { method, headers, body, signal, allowLocal });
      const status = res.statusCode ?? 0;
      const { location } = res.headers;
      if (![301, 302, 303, 307, 308].includes(status) || !location) return await readResponse(res, method);
      if (hops >= HTTP_MAX_REDIRECTS) {
        res.destroy();
        throw new ForgeError(`${input.url} redirects more than ${HTTP_MAX_REDIRECTS} times.`, { code: 'E_HTTP' });
      }
      if (!URL.canParse(location, url.href)) return await readResponse(res, method);
      res.destroy();
      const next = await checkUrl(new URL(location, url).href, allowLocal);
      if (method !== 'HEAD' && (status === 303 || (status < 303 && method === 'POST'))) {
        method = 'GET';
        body = undefined;
        delete headers['content-type'];
      }
      if (next.origin !== url.origin) {
        headers = Object.fromEntries(Object.entries(headers).filter(([name]) => PORTABLE_HEADERS.has(name)));
      }
      url = next;
    }
  } catch (err) {
    if (ctx.signal?.aborted) throw new CancelledError(`Cancelled while requesting ${url.origin}`);
    if (timeout.aborted) {
      throw new TimeoutError(`${url.origin} did not answer completely within ${HTTP_TIMEOUT_MS / 1000} s.`);
    }
    if (err instanceof ForgeError) throw err;
    throw new ForgeError(`The request to ${url.origin} failed: ${errorMessage(err) || err.code}`, {
      code: 'E_HTTP', retryable: true, cause: err,
    });
  }
}

/** @param {string} href @param {boolean} allowLocal @returns {Promise<URL>} */
async function checkUrl(href, allowLocal) {
  const url = await assertSafeUrl(href, { allowLocal });
  // `[::ffff:127.0.0.1]` is normalised to `[::ffff:7f00:1]`. No public site is addressed through `::/16`.
  if (!allowLocal && url.hostname.startsWith('[::')) {
    throw new PolicyError(`Requests to private or local network addresses are blocked (${url.hostname})`);
  }
  return url;
}

/**
 * Checks the address the socket really connects to. The check in `assertSafeUrl` resolves the name separately, so a
 * hostile DNS server could answer with a public address there and a private one here.
 * @type {import('node:net').LookupFunction}
 */
function guardedLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const isBlocked = (/** @type {string} */ ip) => isPrivateAddress(ip) || ip.startsWith('::');
    if (addresses.length === 0 || addresses.some((a) => isBlocked(a.address))) {
      const refusal = new PolicyError(`Requests to private or local network addresses are blocked (${hostname})`);
      return callback(refusal, '', 0);
    }
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
}

/**
 * Uses node:http instead of fetch because only that lets us check the address of the connection.
 * @param {URL} url
 * @param {{
 *   method: string, headers: Record<string, string>, body?: string, signal: AbortSignal, allowLocal: boolean,
 * }} options
 * @returns {Promise<http.IncomingMessage>}
 */
function sendRequest(url, { method, headers, body, signal, allowLocal }) {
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

/** @param {http.IncomingMessage} res @param {string} method */
async function readResponse(res, method) {
  const encoding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  const decoder = method === 'HEAD' ? null : decompressor(encoding);
  /** @type {NodeJS.ReadableStream & { destroy(): unknown }} */
  const stream = decoder ? pipeline(res, decoder, () => {}) : res; // errors surface while reading `stream`
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  let truncated = false;
  for await (const chunk of stream) {
    const room = HTTP_MAX_BYTES - size;
    chunks.push(/** @type {Buffer} */ (chunk).subarray(0, room));
    size += Math.min(chunk.length, room);
    if (chunk.length > room) {
      truncated = true;
      break; // leaving the loop destroys the stream and with it the connection
    }
  }
  res.destroy();
  const bytes = Buffer.concat(chunks);
  const type = String(res.headers['content-type'] ?? '');
  const text = isProbablyBinary(bytes) && !/charset=/i.test(type)
    ? `(binary content of type ${type || 'unknown'}, not shown)`
    : decodeText(bytes, type, truncated);
  const headers = Object.fromEntries(
    Object.entries(res.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(', ') : String(value)]),
  );
  return { status: res.statusCode, headers, text, truncated };
}

/** We ask for no compression, but some servers compress anyway. @param {string} encoding */
function decompressor(encoding) {
  if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate') return zlib.createUnzip();
  if (encoding === 'br') return zlib.createBrotliDecompress();
  return null;
}

/** @param {Buffer} bytes @param {string} contentType @param {boolean} truncated */
function decodeText(bytes, contentType, truncated) {
  const charset = /charset\s*=\s*"?([\w-]+)/i.exec(contentType)?.[1] ?? 'utf-8';
  let decoder;
  try {
    decoder = new TextDecoder(charset);
  } catch {
    decoder = new TextDecoder(); // unknown charset label
  }
  return decoder.decode(bytes, { stream: truncated });
}
