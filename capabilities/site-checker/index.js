// @ts-check
/**
 * site-checker: crawl a running site and report what a visitor would find broken.
 *
 * Every request stays on the origin of `baseUrl`, also after redirects, and the crawl is bounded in pages, requests,
 * bytes per page and time.
 */
import { readPage } from './html.js';

/** @typedef {{ url: string, problem: string }} Problem */
/** @typedef {{ baseUrl: string, maxPages?: number, timeoutMs?: number, allowRemote?: boolean }} CheckInput */
/** @typedef {{ log?: (message: string, data?: unknown) => void }} ToolContext */
/** @typedef {{ url: string, status: number, type: string, html: string, error: string }} Fetched */

const DEFAULT_MAX_PAGES = 30;
const DEFAULT_TIMEOUT_MS = 10_000;
/** Pages, links and assets together. */
const MAX_REQUESTS = 2_000;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_PROBLEMS = 200;
/** Below the timeout in capability.json, so that a slow site yields a partial report instead of nothing. */
const TOTAL_TIME_MS = 100_000;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

/**
 * `complete` is false when a limit was reached, i.e. when parts of the site were not looked at.
 * @param {CheckInput} input
 * @param {ToolContext} [ctx]
 * @returns {Promise<{ pagesChecked: number, ok: boolean, complete: boolean, problems: Problem[] }>}
 */
async function check(input, ctx = {}) {
  const start = parseTarget(input);
  const { origin } = start;
  const maxPages = input.maxPages ?? DEFAULT_MAX_PAGES;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = performance.now() + TOTAL_TIME_MS;

  /** @type {Problem[]} */
  const problems = [];
  let complete = true;
  let requests = 0;
  let pagesChecked = 0;
  /**
   * URL → how it was found. Insertion order is the crawl order.
   * @type {Map<string, { kind: string, from: string }>}
   */
  const found = new Map([[start.href, { kind: 'page', from: '' }]]);

  /** @param {string} url @param {string} problem */
  const report = (url, problem) => {
    if (problems.length < MAX_PROBLEMS) problems.push({ url, problem });
    else complete = false;
  };
  /** @param {string} url @param {string} base @param {string} kind @param {string} from */
  const discover = (url, base, kind, from) => {
    const target = resolve(url, base);
    if (!target) return report(from, `invalid URL in a ${kind}: ${url.slice(0, 200)}`);
    if (target.origin !== origin || !/^https?:$/.test(target.protocol)) return undefined;
    target.hash = '';
    if (!found.has(target.href)) found.set(target.href, { kind, from });
    return undefined;
  };

  // A Map iterates over entries added during the iteration, so this is the crawl queue.
  for (const [url, { kind, from }] of found) {
    if (requests >= MAX_REQUESTS || performance.now() > deadline) {
      complete = false;
      break;
    }
    const isPage = kind === 'page' || kind === 'link';
    // Links beyond the page limit are still requested, only their content is not read.
    const read = isPage && pagesChecked < maxPages;
    requests++;
    const res = await request(url, { timeoutMs, read });
    if (res.error || res.status < 200 || res.status > 299) {
      const what = res.error || `HTTP ${res.status}`;
      const where = res.url === url ? '' : ` at ${pathOf(res.url)}`;
      report(url, from
        ? `broken ${kind}: ${what}${where} (found on ${pathOf(from)})`
        : `page not available: ${what}${where}`);
      if (read && !res.error) pagesChecked++;
      continue;
    }
    if (!isPage || !/\bhtml\b/i.test(res.type)) continue;
    if (!read) {
      complete = false;
      continue;
    }
    // Two addresses that redirect to the same page are one page.
    if (res.url !== url) {
      if (new URL(res.url).origin !== origin || found.has(res.url)) continue;
      found.set(res.url, { kind, from });
      continue;
    }
    pagesChecked++;
    ctx.log?.(`checked ${url}`);
    const page = readPage(res.html);
    if (!page.hasTitle) report(url, 'the page has no <title>');
    for (const id of page.duplicateIds) report(url, `duplicate id "${id.slice(0, 100)}"`);
    const base = resolve(page.base, url)?.href ?? url;
    for (const link of page.links) discover(link, base, 'link', url);
    for (const asset of page.assets) discover(asset.url, base, asset.kind, url);
  }
  return { pagesChecked, ok: problems.length === 0, complete, problems };
}

export const tools = { check };

/** @param {CheckInput} input @returns {URL} */
function parseTarget({ baseUrl, allowRemote }) {
  const url = typeof baseUrl === 'string' ? resolve(baseUrl) : null;
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw new TypeError(`baseUrl must be a URL such as http://127.0.0.1:3000/, got ${JSON.stringify(baseUrl)}`);
  }
  if (url.username || url.password) throw new TypeError('baseUrl must not contain a user name or password');
  if (allowRemote !== true && !LOCAL_HOSTS.has(url.hostname)) {
    throw new TypeError(`Only sites on this computer (127.0.0.1, localhost) are checked, not ${url.hostname}. `
      + 'Set allowRemote to true to check another host.');
  }
  url.hash = '';
  return url;
}

/** @param {string} url @param {string} [base] @returns {URL | null} */
function resolve(url, base) {
  try {
    return new URL(url, base);
  } catch {
    return null;
  }
}

/** @param {string} href */
function pathOf(href) {
  const url = new URL(href);
  return url.pathname + url.search;
}

/**
 * GET a URL, following redirects as long as they stay on its origin. A redirect to another origin counts as success:
 * the link works as far as this site is concerned, and other sites are not contacted.
 * @param {string} href
 * @param {{ timeoutMs: number, read: boolean }} options
 * @returns {Promise<Fetched>}
 */
async function request(href, { timeoutMs, read }) {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = new URL(href);
  /** @param {Partial<Fetched>} rest @returns {Fetched} */
  const result = (rest) => ({ url: url.href, status: 0, type: '', html: '', error: '', ...rest });
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await fetch(url, { redirect: 'manual', signal, headers: { accept: 'text/html,*/*' } });
      const { status } = res;
      if (![301, 302, 303, 307, 308].includes(status)) {
        const type = res.headers.get('content-type') ?? '';
        const wanted = read && res.ok && /\bhtml\b/i.test(type);
        const html = wanted ? await readText(res) : '';
        if (!wanted) await res.body?.cancel();
        return result({ status, type, html });
      }
      const location = res.headers.get('location');
      await res.body?.cancel();
      const next = location ? resolve(location, url.href) : null;
      if (!next) return result({ status, error: `HTTP ${status} without a usable Location` });
      if (next.origin !== url.origin) return result({ status: 200 });
      next.hash = '';
      url = next;
    }
    return result({ error: `more than ${MAX_REDIRECTS} redirects` });
  } catch (err) {
    if (err.name === 'TimeoutError') return result({ error: `no complete answer within ${timeoutMs} ms` });
    return result({ error: `no answer (${err.cause?.code ?? err.cause?.message ?? err.message})` });
  }
}

/** The first MAX_PAGE_BYTES of a body as text. @param {Response} res */
async function readText(res) {
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  if (!res.body) return text;
  for await (const chunk of res.body) {
    text += decoder.decode(chunk, { stream: true });
    bytes += chunk.length;
    if (bytes > MAX_PAGE_BYTES) break; // leaving the loop cancels the body
  }
  return text + decoder.decode();
}
