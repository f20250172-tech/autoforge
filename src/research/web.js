// @ts-check
/**
 * Web access for research: search through several engines, and reading of single pages (ARCHITECTURE.md §9).
 *
 * Everything that comes back is untrusted data. Page addresses may come from a model or from another page, so each
 * one, including every redirect target, is checked against the network guard, and again when the connection is made
 * (core/outbound.js, also about what is possible behind a proxy). Search engine addresses come from the program or from the person's settings and are not
 * restricted.
 */
import dns from 'node:dns/promises';
import { decodeText } from '../core/charset.js';
import {
  CancelledError,
  ConfigError,
  ForgeError,
  PolicyError,
  TimeoutError,
  errorMessage,
} from '../core/errors.js';
import { isProbablyBinary } from '../core/fsx.js';
import { assertSafeUrl, parseWebUrl } from '../core/netguard.js';
import { createGuardedFetch, usesProxy } from '../core/outbound.js';
import { getSetting } from '../core/settings.js';
import { clamp, safeJsonParse } from '../core/util.js';
import { search as searchFreeLlmApi } from '../llm/freellmapi.js';
import { getAttribute, htmlToText, tokenizeHtml } from './html.js';

/**
 * @typedef {import('../types.js').Logger} Logger
 * @typedef {import('../types.js').SecretStore} SecretStore
 * @typedef {import('../types.js').SettingsStore} SettingsStore
 * @typedef {import('../types.js').WebClient} WebClient
 * @typedef {import('../types.js').WebPage} WebPage
 * @typedef {import('../types.js').WebSearchResult} WebSearchResult
 * @typedef {import('../llm/providers.js').ProviderStore} ProviderStore
 * @typedef {import('../core/outbound.js').PinnedResponse} PinnedResponse
 * @typedef {{ query: string, limit: number, signal: AbortSignal | undefined }} EngineRequest
 */

const DEFAULT_RESULTS = 8;
const MAX_RESULTS = 20;
const MAX_QUERY_CHARS = 400;
const SEARCH_TIMEOUT_MS = 15_000;
const PAGE_TIMEOUT_MS = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;
/** Enough for the head of a page, where it says when it was published. */
const MAX_HTML_CHARS = 200_000;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const USER_AGENT = 'Mozilla/5.0 (compatible; AutoForge/1.0)';
/** DuckDuckGo's HTML page refuses clients that do not look like a browser. */
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'application/json', 'application/xml', 'text/xml']);

/** Secrets holding the keys of the search engines that need one. */
export const BRAVE_KEY_SECRET = 'research.brave.key';
export const TAVILY_KEY_SECRET = 'research.tavily.key';

/**
 * @param {{
 *   settings: SettingsStore,
 *   secrets: Pick<SecretStore, 'get'>,
 *   providers: Pick<ProviderStore, 'list' | 'secretOf'>,
 *   fetchImpl?: typeof fetch,
 *   logger: Logger,
 *   lookup?: (host: string) => Promise<string[]>,
 * }} deps `lookup` resolves a host name to its addresses for the network guard (default: the system resolver);
 *   `fetchImpl` replaces every request (tests). Without it, pages are read through connections whose address is checked
 * @returns {WebClient}
 */
export function createWebClient({ settings, secrets, providers, fetchImpl, logger, lookup = systemLookup }) {
  /** @type {Record<string, (request: EngineRequest) => Promise<WebSearchResult[]>>} */
  const engines = {
    async freellmapi({ query, limit, signal }) {
      const candidates = providers.list().filter((p) => p.kind === 'freellmapi' && p.enabled);
      if (candidates.length === 0) throw new ConfigError('no FreeLLMAPI provider is enabled');
      for (const provider of candidates) {
        const results = await searchFreeLlmApi(provider, providers.secretOf(provider), query, { limit, signal });
        if (results.length > 0) return results;
      }
      return [];
    },

    async duckduckgo({ query, signal }) {
      const html = await request(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
        { headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'text/html', 'Accept-Language': 'en-US,en;q=0.9' } },
        signal,
      );
      const results = parseDuckDuckGo(html);
      if (results.length === 0 && /anomaly|challenge-form/i.test(html)) {
        throw new ForgeError('DuckDuckGo asks for a human check; it is limiting automated searches for now');
      }
      return results;
    },

    async searxng({ query, signal }) {
      const base = getSetting(settings, 'research').searxngUrl;
      if (!base) throw new ConfigError('the setting research.searxngUrl is empty');
      const url = new URL(`${String(base).replace(/\/+$/, '')}/search`);
      url.searchParams.set('q', query);
      url.searchParams.set('format', 'json');
      const data = await requestJson(url.href, {}, signal);
      const results = toResults(data?.results, 'searxng', 'content');
      const silent = data?.unresponsive_engines;
      if (results.length === 0 && Array.isArray(silent) && silent.length > 0) {
        const names = silent.map((one) => [one].flat().join(' ')).join(', ');
        throw new ForgeError(`the engines behind SearXNG did not answer: ${oneLine(names, 200)}`);
      }
      return results;
    },

    async brave({ query, limit, signal }) {
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${limit}`;
      const headers = { 'X-Subscription-Token': requireSecret(BRAVE_KEY_SECRET) };
      // Never follow redirects with a key: fetch would pass this header on to the new host.
      const data = await requestJson(url, { headers, redirect: 'error' }, signal);
      return toResults(data?.web?.results, 'brave', 'description');
    },

    async tavily({ query, limit, signal }) {
      const headers = {
        Authorization: `Bearer ${requireSecret(TAVILY_KEY_SECRET)}`,
        'Content-Type': 'application/json',
      };
      const body = JSON.stringify({ query, max_results: limit });
      const init = { method: 'POST', headers, body, redirect: /** @type {const} */ ('error') };
      const data = await requestJson('https://api.tavily.com/search', init, signal);
      return toResults(data?.results, 'tavily', 'content');
    },
  };

  /** @param {string} name @returns {string} */
  function requireSecret(name) {
    const value = secrets.get(name);
    if (!value) throw new ConfigError(`no key is stored (secret "${name}")`);
    return value;
  }

  /**
   * Text body of a search engine's answer; anything but HTTP 200 is an error.
   * @param {string} url
   * @param {RequestInit} init
   * @param {AbortSignal | undefined} signal
   */
  function request(url, init, signal) {
    return withDeadline(SEARCH_TIMEOUT_MS, signal, 'The search', async (deadline) => {
      const response = await (fetchImpl ?? fetch)(url, {
        ...init,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...init.headers },
        signal: deadline,
      });
      if (response.status !== 200) {
        discard(response);
        throw new ForgeError(`HTTP ${response.status}`);
      }
      const { data } = await readCapped(response, MAX_BYTES);
      return new TextDecoder().decode(data);
    });
  }

  /** @param {string} url @param {RequestInit} init @param {AbortSignal | undefined} signal @returns {Promise<any>} */
  async function requestJson(url, init, signal) {
    const text = await request(url, init, signal);
    const data = safeJsonParse(text, null);
    if (data === null) throw new ForgeError('the answer is not JSON');
    return data;
  }

  return {
    async search(query, options = {}) {
      const { signal } = options;
      // Lone surrogates have no UTF-8 form, and encodeURIComponent() throws on them.
      const text = String(query ?? '')
        .slice(0, MAX_QUERY_CHARS)
        .replace(/[\ud800-\udfff]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
      const { webEnabled, engines: order } = getSetting(settings, 'research');
      if (!webEnabled || text === '') return [];
      const limit = clamp(Math.trunc(Number(options.limit ?? DEFAULT_RESULTS)) || DEFAULT_RESULTS, 1, MAX_RESULTS);
      let answered = false;
      /** @type {string[]} */
      const failures = [];
      for (const name of Array.isArray(order) ? order : []) {
        throwIfAborted(signal);
        if (!Object.hasOwn(engines, name)) {
          logger.warn('unknown search engine in the setting research.engines', { engine: name });
          continue;
        }
        try {
          const results = usable(await engines[name]({ query: text, limit, signal }), limit);
          if (results.length > 0) return results;
          answered = true;
          logger.debug('search engine found nothing', { engine: name });
        } catch (err) {
          throwIfAborted(signal);
          // An engine that is merely not set up is normal; one that fails is worth a warning.
          const level = err instanceof ConfigError ? 'debug' : 'warn';
          logger[level]('search engine skipped', { engine: name, reason: describe(err) });
          if (level === 'warn') failures.push(`${name}: ${describe(err)}`);
        }
      }
      throwIfAborted(signal);
      if (answered) return [];
      // "Nobody could be asked" must not look like "there is nothing about it".
      throw new ForgeError(failures.length > 0
        ? `No search engine answered (${failures.join('; ')}).`
        : 'No search engine is set up. Check the setting research.engines.', { code: 'E_SEARCH_FAILED' });
    },

    async fetchPage(url, options = {}) {
      const { webEnabled, allowLocal } = getSetting(settings, 'research');
      if (!webEnabled) {
        throw new PolicyError('Web access is switched off. Turn on the setting research.webEnabled to read web pages.');
      }
      const maxBytes = Math.max(1, options.maxBytes ?? MAX_BYTES);
      const timeoutMs = options.timeoutMs ?? PAGE_TIMEOUT_MS;
      const pageFetch = fetchImpl ?? createGuardedFetch({ allowLocal: allowLocal === true });
      return withDeadline(timeoutMs, options.signal, `Reading ${short(url)}`, async (deadline) => {
        /** @param {string} href */
        const check = async (href) => {
          const target = parseWebUrl(href);
          // Only the proxy can look the name up. What is local as written is refused by `pageFetch`.
          if (!fetchImpl && usesProxy(target)) return target;
          return guard(href, allowLocal === true, lookup, deadline);
        };
        let current = await check(url);
        for (let hop = 0; ; hop++) {
          const response = await send(pageFetch, current, deadline);
          if (!REDIRECTS.has(response.status)) return await readPage(response, current, maxBytes, options.withHtml === true);
          const location = response.headers.get('location');
          discard(response);
          if (!location) throw httpError(current, response.status, 'a redirect without a target');
          if (hop === MAX_REDIRECTS) {
            throw new ForgeError(`${short(url)} redirects more than ${MAX_REDIRECTS} times.`, {
              code: 'E_FETCH_REDIRECTS',
              details: { url: short(url) },
            });
          }
          const target = URL.canParse(location, current.href) ? new URL(location, current.href).href : location;
          current = await check(target);
        }
      });
    },
  };
}

/* ───────────── pages ───────────── */

/**
 * Network guard for one address.
 * @param {string} url
 * @param {boolean} allowLocal
 * @param {(host: string) => Promise<string[]>} lookup
 * @param {AbortSignal} signal
 * @returns {Promise<URL>}
 */
async function guard(url, allowLocal, lookup, signal) {
  const lookupIpv4 = async (/** @type {string} */ host) => (await lookup(host)).map(embeddedIpv4);
  const checked = assertSafeUrl(url, { allowLocal, lookup: lookupIpv4 });
  const parsed = await abortable(checked, signal);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  // The guard sees an IPv6 literal as written, but `[::ffff:7f00:1]` reaches 127.0.0.1 like its dotted form does.
  const inner = embeddedIpv4(host);
  if (!allowLocal && inner !== host) await assertSafeUrl(`http://${inner}/`);
  return parsed;
}

/**
 * The IPv4 address inside an IPv4-mapped, IPv4-compatible or 6to4 IPv6 address; any other address unchanged.
 * @param {string} address
 */
function embeddedIpv4(address) {
  const match =
    /^::(?:ffff:(?:0:)?)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address) ??
    /^2002:([0-9a-f]{1,4}):([0-9a-f]{0,4}):/i.exec(address);
  if (!match) return address;
  const [high, low] = [Number.parseInt(match[1], 16), Number.parseInt(match[2] || '0', 16)];
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** @param {string} host @returns {Promise<string[]>} */
async function systemLookup(host) {
  return (await dns.lookup(host, { all: true })).map((entry) => entry.address);
}

/**
 * @param {typeof fetch | ReturnType<typeof createGuardedFetch>} pageFetch @param {URL} url @param {AbortSignal} signal
 * @returns {Promise<PinnedResponse>}
 */
async function send(pageFetch, url, signal) {
  try {
    return await pageFetch(url.href, {
      redirect: 'manual',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html, text/markdown, text/plain, application/json, application/xml;q=0.8, */*;q=0.1',
        'Accept-Language': 'en, *;q=0.5',
      },
      signal,
    });
  } catch (err) {
    if (err instanceof PolicyError) throw err;
    throw fetchError(url, err);
  }
}

/** @param {PinnedResponse} response @param {URL} url @param {number} maxBytes @param {boolean} withHtml
 * @returns {Promise<WebPage>} */
async function readPage(response, url, maxBytes, withHtml) {
  if (response.status < 200 || response.status > 299) {
    discard(response);
    throw httpError(url, response.status, 'instead of a page');
  }
  const header = response.headers.get('content-type') ?? '';
  const declared = header.split(';')[0].trim().toLowerCase();
  if (declared && !HTML_TYPES.has(declared) && !TEXT_TYPES.has(declared)) {
    discard(response);
    throw typeError(url, declared);
  }
  /** @type {{ data: Buffer, truncated: boolean }} */
  let body;
  try {
    body = await readCapped(response, maxBytes);
  } catch (err) {
    throw fetchError(url, err);
  }
  const { data } = body;
  if (!declared && isProbablyBinary(data)) throw typeError(url, 'unknown (binary data without a content type)');
  const looksLikeHtml = !declared && /^\s*(?:<!doctype html|<html)/i.test(data.toString('latin1', 0, 500));
  const contentType = declared || (looksLikeHtml ? 'text/html' : 'text/plain');
  const isHtml = HTML_TYPES.has(contentType);
  const decoded = decode(data, header, isHtml, body.truncated);
  const page = isHtml ? htmlToText(decoded) : { title: '', text: decoded.replace(/\r\n?/g, '\n').trim() };
  return {
    url: url.href, title: page.title || fallbackTitle(url), text: page.text, contentType, bytes: data.length,
    ...(withHtml && isHtml ? { html: decoded.slice(0, MAX_HTML_CHARS) } : {}),
  };
}

/** @param {Buffer} data @param {string} header @param {boolean} isHtml @param {boolean} truncated @returns {string} */
function decode(data, header, isHtml, truncated) {
  const inHeader = /charset\s*=\s*["']?([^\s"';]+)/i.exec(header)?.[1];
  const head = isHtml ? data.toString('latin1', 0, 4096) : '';
  const inPage = /<meta[^>]{0,200}?charset\s*=\s*["']?([^\s"'/>]+)/i.exec(head)?.[1];
  return decodeText(data, inHeader ?? inPage, { cut: truncated });
}

/** @param {URL} url */
function fallbackTitle(url) {
  const name = url.pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return decodeURIComponent(name) || url.hostname;
  } catch {
    return name;
  }
}

/**
 * Read a body up to `maxBytes` and stop the transfer there.
 * @param {PinnedResponse} response
 * @param {number} maxBytes
 * @returns {Promise<{ data: Buffer, truncated: boolean }>}
 */
async function readCapped(response, maxBytes) {
  if (!response.body) return { data: Buffer.alloc(0), truncated: false };
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { data: Buffer.concat(chunks), truncated: false };
    chunks.push(value.subarray(0, maxBytes - total));
    total += value.length;
    if (total > maxBytes) {
      reader.cancel().catch(() => {});
      return { data: Buffer.concat(chunks), truncated: true };
    }
  }
}

/** Free the connection of a response whose body is not wanted. @param {PinnedResponse} response */
function discard(response) {
  response.body?.cancel().catch(() => {});
}

/* ───────────── search results ───────────── */

/**
 * Results from DuckDuckGo's HTML page. Advertisements and links back to DuckDuckGo itself are left out.
 * @param {string} html
 * @returns {WebSearchResult[]}
 */
export function parseDuckDuckGo(html) {
  /** @type {WebSearchResult[]} */
  const results = [];
  /** Element whose text is being collected. @type {{ tag: string, isTitle: boolean, html: string } | null} */
  let open = null;
  /** Result that the next snippet belongs to; undefined while skipping an unusable one. */
  let current = /** @type {WebSearchResult | undefined} */ (undefined);
  for (const token of tokenizeHtml(html)) {
    if (open) {
      if (token.type === 'text') open.html += token.value;
      else if (token.type === 'close' && token.name === open.tag) {
        if (current) current[open.isTitle ? 'title' : 'snippet'] = htmlToText(open.html).text;
        open = null;
      }
      continue;
    }
    if (token.type !== 'open') continue;
    const classes = (getAttribute(token.attrs, 'class') ?? '').split(/\s+/);
    if (classes.includes('result__a')) {
      const url = unwrapDuckDuckGo(getAttribute(token.attrs, 'href') ?? '');
      current = url ? { title: url, url, snippet: '', engine: 'duckduckgo' } : undefined;
      if (current) results.push(current);
      open = { tag: token.name, isTitle: true, html: '' };
    } else if (classes.includes('result__snippet')) {
      open = { tag: token.name, isTitle: false, html: '' };
    }
  }
  return results;
}

/** Target of a DuckDuckGo result link (`//duckduckgo.com/l/?uddg=…`), or ''. @param {string} href */
function unwrapDuckDuckGo(href) {
  const base = 'https://html.duckduckgo.com/';
  if (!URL.canParse(href, base)) return '';
  const url = new URL(href, base);
  if (!/(?:^|\.)duckduckgo\.com$/.test(url.hostname)) return url.href;
  const target = url.pathname === '/l/' ? url.searchParams.get('uddg') : null;
  // Advertisements are wrapped too, around another DuckDuckGo address (y.js).
  return target && URL.canParse(target) && !/(?:^|\.)duckduckgo\.com$/.test(new URL(target).hostname) ? target : '';
}

/**
 * @param {unknown} rows
 * @param {string} engine
 * @param {'content' | 'description'} snippetField
 * @returns {WebSearchResult[]}
 */
function toResults(rows, engine, snippetField) {
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row) => typeof row?.url === 'string')
    .map((row) => ({
      title: plain(row.title),
      url: row.url,
      snippet: plain(row[snippetField]),
      engine,
    }));
}

/** Engines mark hits with <strong> and send entities. @param {unknown} value */
function plain(value) {
  return typeof value === 'string' ? htmlToText(value.slice(0, 5000)).text : '';
}

/**
 * Drop unusable and repeated addresses, and bound every field.
 * @param {WebSearchResult[]} results
 * @param {number} limit
 */
function usable(results, limit) {
  /** @type {Map<string, WebSearchResult>} */
  const byUrl = new Map();
  for (const { title, url, snippet, engine } of results) {
    if (byUrl.size >= limit) break;
    if (!/^https?:\/\//i.test(url) || !URL.canParse(url) || byUrl.has(url)) continue;
    byUrl.set(url, { title: oneLine(title, 300) || url, url, snippet: oneLine(snippet, 500), engine });
  }
  return [...byUrl.values()];
}

/** @param {string} text @param {number} max */
function oneLine(text, max) {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

/* ───────────── deadlines and errors ───────────── */

/**
 * Run `work` with a signal that aborts on the caller's signal or after `ms`, and translate the resulting errors.
 * @template T
 * @param {number} ms
 * @param {AbortSignal | undefined} signal
 * @param {string} what for the timeout message
 * @param {(deadline: AbortSignal) => Promise<T>} work
 * @returns {Promise<T>}
 */
async function withDeadline(ms, signal, what, work) {
  throwIfAborted(signal);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await work(controller.signal);
  } catch (err) {
    throwIfAborted(signal);
    if (timedOut) throw new TimeoutError(`${what} took longer than ${Math.round(ms / 100) / 10} s.`, { ms });
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Stop waiting for work that cannot be aborted itself (a DNS lookup) when `signal` aborts.
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal} signal
 * @returns {Promise<T>}
 */
function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new CancelledError());
    if (signal.aborted) onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** @param {AbortSignal | undefined} signal */
function throwIfAborted(signal) {
  if (signal?.aborted) throw new CancelledError();
}

/** @param {URL} url @param {unknown} err */
function fetchError(url, err) {
  return new ForgeError(`Cannot read ${short(url.href)}: ${describe(err)}`, {
    code: 'E_FETCH',
    details: { url: short(url.href) },
    cause: err,
    retryable: true,
  });
}

/** @param {URL} url @param {number} status @param {string} explanation */
function httpError(url, status, explanation) {
  return new ForgeError(`${short(url.href)} answered HTTP ${status} ${explanation}.`, {
    code: 'E_FETCH_STATUS',
    details: { url: short(url.href), status },
    retryable: status === 429 || status >= 500,
  });
}

/** @param {URL} url @param {string} type */
function typeError(url, type) {
  return new ForgeError(`${short(url.href)} is not a readable page: its content type is ${short(type)}.`, {
    code: 'E_FETCH_TYPE',
    details: { url: short(url.href), contentType: short(type) },
  });
}

/** `fetch` reports "fetch failed" and hides the reason in `cause`. @param {unknown} err */
function describe(err) {
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : '';
  return cause ? `${errorMessage(err)} (${cause})` : errorMessage(err);
}

/** @param {string} text */
function short(text) {
  return String(text).slice(0, 300);
}
