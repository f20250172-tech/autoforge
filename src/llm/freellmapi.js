// @ts-check
/**
 * Optional extras of the FreeLLMAPI proxy beyond chat completions. Every helper degrades gracefully:
 * a missing or failing endpoint yields null / [] instead of an error, because none of this is required to build.
 */
import { authHeaders, endpointUrl, requestJson } from './client.js';

/**
 * @typedef {import('../types.js').ProviderConfig} ProviderConfig
 * @typedef {import('../types.js').WebSearchResult} WebSearchResult
 */

/**
 * @param {ProviderConfig} provider
 * @returns {string} the proxy origin, e.g. `http://localhost:3001`
 */
export function originOf(provider) {
  return new URL(provider.baseUrl).origin;
}

/**
 * Liveness and readiness without spending quota.
 * @param {ProviderConfig} provider
 * @returns {Promise<{ live: boolean, ready: boolean, version: string | null, detail: string }>}
 */
export async function health(provider) {
  const origin = originOf(provider);
  try {
    const live = await requestJson(`${origin}/livez`, { timeoutMs: 5000 });
    if (live.status >= 400 || !live.json) return { live: false, ready: false, version: null, detail: `HTTP ${live.status} from ${origin}/livez` };
    const ready = await requestJson(`${origin}/readyz`, { timeoutMs: 5000 });
    const isReady = ready.status === 200;
    return {
      live: true,
      ready: isReady,
      version: typeof live.json.version === 'string' ? live.json.version : null,
      detail: isReady ? 'ready' : String(ready.json?.reason ?? `not ready (HTTP ${ready.status})`),
    };
  } catch (err) {
    return { live: false, ready: false, version: null, detail: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Catalog rows that can serve a request now.
 * @param {ProviderConfig} provider
 * @param {string | undefined} secret
 * @param {{ supportsTools?: boolean, minContext?: number }} [filter]
 * @returns {Promise<Array<{ id: string, contextWindow: number | null, supportsTools: boolean, platforms: string[] }>>}
 */
export async function listReadyModels(provider, secret, filter = {}) {
  const params = new URLSearchParams({ execution_status: 'ready' });
  if (filter.supportsTools !== undefined) params.set('supports_tools', String(filter.supportsTools));
  if (filter.minContext) params.set('min_context', String(filter.minContext));
  try {
    const res = await requestJson(endpointUrl(provider, secret, `/models?${params}`), {
      headers: authHeaders(provider, secret),
      secret,
      timeoutMs: 10_000,
    });
    if (res.status >= 400 || !Array.isArray(res.json?.data)) return [];
    return res.json.data
      .filter((/** @type {any} */ m) => m && typeof m.id === 'string' && 'execution_status' in m)
      .map((/** @type {any} */ m) => ({
        id: m.id,
        contextWindow: typeof m.context_window === 'number' ? m.context_window : null,
        supportsTools: m.supports_tools === true,
        platforms: Array.isArray(m.platforms) ? m.platforms.map(String) : [],
      }));
  } catch {
    return [];
  }
}

/**
 * This month's usage as reported by the proxy (`GET /v1/usage`), or null when unavailable
 * (URL tokens and client-profile keys are not allowed to read it).
 * @param {ProviderConfig} provider
 * @param {string | undefined} secret
 * @returns {Promise<{ month: string, requests: number, tokens: number, resetsAt: string | null, byPlatform: Array<{ platform: string, requests: number, tokens: number }> } | null>}
 */
export async function getUsage(provider, secret) {
  if (provider.options.auth === 'url-token') return null;
  try {
    const res = await requestJson(`${provider.baseUrl}/usage`, { headers: authHeaders(provider, secret), secret, timeoutMs: 10_000 });
    if (res.status >= 400 || !res.json || typeof res.json !== 'object') return null;
    return {
      month: String(res.json.month ?? ''),
      requests: Number(res.json.requests ?? 0),
      tokens: Number(res.json.tokens ?? 0),
      resetsAt: typeof res.json.resetsAt === 'string' ? res.json.resetsAt : null,
      byPlatform: Array.isArray(res.json.byPlatform)
        ? res.json.byPlatform.map((/** @type {any} */ p) => ({
            platform: String(p.platform ?? ''),
            requests: Number(p.requests ?? 0),
            tokens: Number(p.tokens ?? 0),
          }))
        : [],
    };
  } catch {
    return null;
  }
}

/**
 * Web search through the proxy's enabled search engines (`POST /v1/search`). Returns [] when no engine is
 * enabled or the call fails.
 * @param {ProviderConfig} provider
 * @param {string | undefined} secret
 * @param {string} query
 * @param {{ limit?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<WebSearchResult[]>}
 */
export async function search(provider, secret, query, options = {}) {
  try {
    const res = await requestJson(endpointUrl(provider, secret, '/search'), {
      method: 'POST',
      headers: authHeaders(provider, secret),
      secret,
      body: { query, max_results: options.limit ?? 8 },
      timeoutMs: 30_000,
      signal: options.signal,
    });
    if (res.status >= 400 || !Array.isArray(res.json?.results)) return [];
    const engine = `freellmapi:${String(res.json.engine ?? res.json.provider ?? 'search')}`;
    return res.json.results
      .filter((/** @type {any} */ r) => r && typeof r.url === 'string' && /^https?:\/\//.test(r.url))
      .map((/** @type {any} */ r) => ({
        title: String(r.title ?? r.url),
        url: r.url,
        snippet: String(r.content ?? r.snippet ?? '').slice(0, 500),
        engine,
      }));
  } catch {
    return [];
  }
}
