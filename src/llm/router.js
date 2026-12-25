// @ts-check
/**
 * LlmRouter: role-based model access with failover, pacing, cool-downs, budgets, a usage ledger, a response
 * cache, automatic continuation of truncated answers and schema-validated JSON output.
 *
 * The router never waits long: when no route can serve a request it throws LlmUnavailableError carrying the
 * earliest time worth retrying, and the run engine suspends the run until then.
 */
import {
  CancelledError,
  ConfigError,
  LlmAuthError,
  LlmBadRequestError,
  LlmContextError,
  LlmEmptyResponseError,
  LlmError,
  LlmInvalidOutputError,
  LlmModelGoneError,
  LlmNetworkError,
  LlmQuotaError,
  LlmRateLimitError,
  LlmServerError,
  LlmTimeoutError,
  LlmUnavailableError,
  isCancelled,
} from '../core/errors.js';
import { validate } from '../core/schema-validate.js';
import { safeJsonParse, sha256, sleep, stableStringify, truncateMiddle } from '../core/util.js';
import { chatCompletion } from './client.js';
import { createProviderStore } from './providers.js';
import { allowanceText, clockText, createRouteStates, isModelMissing, noteOf } from './route-state.js';
import { extractJson } from './text.js';

/**
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').SettingsStore} SettingsStore
 * @typedef {import('../types.js').SecretStore} SecretStore
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Logger} Logger
 * @typedef {import('../types.js').Role} Role
 * @typedef {import('../types.js').Route} Route
 * @typedef {import('../types.js').RoutesByRole} RoutesByRole
 * @typedef {import('../types.js').ProviderConfig} ProviderConfig
 * @typedef {import('../types.js').LlmRequest} LlmRequest
 * @typedef {import('../types.js').LlmResult} LlmResult
 * @typedef {import('../types.js').LlmRouter} LlmRouter
 * @typedef {import('../types.js').RouterStatus} RouterStatus
 * @typedef {import('../types.js').RouteStatus} RouteStatus
 * @typedef {import('../types.js').JsonSchema} JsonSchema
 * @typedef {import('../types.js').ChatMessage} ChatMessage
 * @typedef {import('./client.js').AttemptRequest} AttemptRequest
 * @typedef {import('./client.js').AttemptResult} AttemptResult
 */

/** @type {readonly Role[]} */
const ROLES = ['plan', 'code', 'review', 'fast', 'chat'];

/** @type {RoutesByRole} */
const EMPTY_ROUTES = { plan: [], code: [], review: [], fast: [], chat: [] };

const DEFAULTS = {
  temperature: { plan: 0.2, code: 0.1, review: 0.1, fast: 0.2, chat: 0.5 },
  maxTokens: { plan: 8000, code: 12000, review: 6000, fast: 2000, chat: 1500 },
  cacheEnabled: true,
  /** @type {number | null} */
  dailyCallCap: null,
  /** @type {number | null} */
  dailyTokenCap: null,
};

const CACHE_MAX_BYTES = 200 * 1024 * 1024;
/**
 * Work never stops because of a rest alone. When every route of a role rests, one of them, the one that has rested
 * longest, is asked anyway: at the start of a run, and each time a waiting run wakes up. A run that waits for models
 * their provider does not offer wakes up every 20 minutes.
 *
 * What a provider that really retired everything gets at most: two requests per model in the first ten minutes (the
 * answer and its confirmation), then 3 an hour from one waiting run, and 12 an hour from any number of runs together,
 * because there are at least 5 minutes between two such requests to one provider (counted per process). What an honest owner gets at least: a
 * provider that is back is noticed at the next wake-up. When only one of several models is back, the others are asked
 * before it, one per wake-up.
 *
 * A wrong key gets two requests per model within ten minutes, then one per model and hour, however many runs wait. Until
 * a second, different request has confirmed it, other runs may ask as above, at least 5 minutes apart. The request that
 * was refused is not among them: whether it is about the key shows only with another one.
 */
const RESTING_WAKE_MS = 20 * 60_000;
const RESTING_GAP_MS = 5 * 60_000;
const CONTINUE_PROMPT =
  'Your previous message was cut off by the output limit. Continue EXACTLY where it stopped: start with the next ' +
  'character, do not repeat anything already written, and do not add any commentary.';

/** @param {unknown} err @returns {string} ledger status */
function ledgerStatus(err) {
  if (isCancelled(err)) return 'cancelled';
  if (err instanceof LlmQuotaError) return 'quota';
  if (err instanceof LlmRateLimitError) return 'rate_limited';
  if (err instanceof LlmAuthError) return 'auth';
  if (err instanceof LlmModelGoneError) return 'model_gone';
  if (err instanceof LlmContextError) return 'context';
  if (err instanceof LlmBadRequestError) return 'bad_request';
  if (err instanceof LlmTimeoutError) return 'timeout';
  if (err instanceof LlmNetworkError) return 'network';
  if (err instanceof LlmEmptyResponseError) return 'empty';
  if (err instanceof LlmInvalidOutputError) return 'invalid_output';
  return 'server_error';
}

/**
 * Join a truncated answer and its continuation, dropping a repeated overlap at the seam. Line breaks between the two
 * are part of the answer (a new paragraph, the next line of code) and are kept.
 * @param {string} head
 * @param {string} tail
 * @returns {string}
 */
export function stitchText(head, tail) {
  // A repetition is often put on a new line, so it is also looked for behind leading blank lines.
  for (const text of new Set([tail, tail.replace(/^(?:[ \t]*\r?\n)+/, '')])) {
    for (let k = Math.min(600, head.length, text.length); k >= 12; k--) {
      if (head.endsWith(text.slice(0, k))) return head + text.slice(k);
    }
  }
  return head + tail;
}

/**
 * @param {{ db: Db, settings: SettingsStore, secrets: SecretStore, clock: Clock, logger: Logger,
 *   attempt?: typeof chatCompletion, sleepFn?: typeof sleep, maxInlineWaitMs?: number }} deps
 * @returns {LlmRouter & { providers: import('./providers.js').ProviderStore }}
 */
export function createLlmRouter(deps) {
  const { db, settings, secrets, clock, logger } = deps;
  const attempt = deps.attempt ?? chatCompletion;
  const sleepFn = deps.sleepFn ?? sleep;
  const maxInlineWaitMs = deps.maxInlineWaitMs ?? 15_000;
  const providers = createProviderStore({ db, secrets, clock });

  /** @type {Map<string, ProviderConfig>} */
  let providerMap = new Map();
  /** @type {RoutesByRole} */
  let routes = EMPTY_ROUTES;
  let defaults = DEFAULTS;
  /** Per-provider pacing state. @type {Map<string, { active: number, lastStart: number }>} */
  const pacing = new Map();
  const states = createRouteStates({ db, clock });
  /** When a resting route of a provider was last asked anyway. @type {Map<string, number>} */
  const askedAnyway = new Map();
  /** Routes that rejected sampling parameters. @type {Set<string>} */
  const noTemperature = new Set();

  function reload() {
    providerMap = new Map(providers.list().map((p) => [p.id, p]));
    const stored = settings.get('llm.routes', EMPTY_ROUTES);
    /** @type {RoutesByRole} */
    const next = { plan: [], code: [], review: [], fast: [], chat: [] };
    for (const role of ROLES) {
      const list = Array.isArray(stored?.[role]) ? stored[role] : [];
      next[role] = list.filter((r) => r && typeof r.provider === 'string' && typeof r.model === 'string' && r.model !== '');
    }
    routes = next;
    const d = settings.get('llm.defaults', DEFAULTS);
    defaults = {
      ...DEFAULTS,
      ...d,
      temperature: { ...DEFAULTS.temperature, ...(d?.temperature ?? {}) },
      maxTokens: { ...DEFAULTS.maxTokens, ...(d?.maxTokens ?? {}) },
    };
  }
  reload();

  /** @param {Route} route */
  const keyOf = (route) => `${route.provider}|${route.model}`;

  /**
   * Routes for a role; a role without its own routes borrows the first configured role so that a single
   * provider set up for one role still works for all.
   * @param {Role} role
   * @returns {Route[]}
   */
  function routesFor(role) {
    if (routes[role].length > 0) return routes[role];
    for (const other of ROLES) if (routes[other].length > 0) return routes[other];
    return [];
  }

  function startOfToday() {
    const d = new Date(clock.now());
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function startOfTomorrow() {
    const d = new Date(clock.now());
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }

  /**
   * @param {string | null} providerId null = all providers
   * @returns {{ calls: number, tokens: number }}
   */
  function usageToday(providerId) {
    const since = startOfToday();
    const row = providerId
      ? db.get(
          `SELECT COUNT(*) AS c, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS t FROM llm_calls
           WHERE ts >= ? AND provider_id = ? AND cached = 0 AND status IN ('ok', 'empty')`,
          [since, providerId],
        )
      : db.get(
          `SELECT COUNT(*) AS c, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS t FROM llm_calls
           WHERE ts >= ? AND cached = 0 AND status IN ('ok', 'empty')`,
          [since],
        );
    return { calls: Number(row?.c ?? 0), tokens: Number(row?.t ?? 0) };
  }

  /**
   * When can this route be used? 0 = now.
   * @param {Route} route @param {{ ignoreRest?: boolean }} [options] `ignoreRest`: only what no request may break
   * @returns {{ at: number, reason: string | null, disabled: boolean }}
   */
  function availability(route, { ignoreRest = false } = {}) {
    const provider = providerMap.get(route.provider);
    if (!provider) return { at: Infinity, reason: `provider "${route.provider}" is not configured`, disabled: true };
    if (!provider.enabled) return { at: Infinity, reason: `provider "${provider.label}" is disabled`, disabled: true };
    const state = states.read(keyOf(route));
    // A refused route is asked again once an hour.
    if (state.disabledReason && state.cooldownUntil > clock.now()) return { at: Infinity, reason: state.disabledReason, disabled: true };
    const now = clock.now();
    if (!ignoreRest && state.cooldownUntil > now) return { at: state.cooldownUntil, reason: state.lastError ?? 'cooling down', disabled: false };
    const limits = provider.options.limits ?? {};
    if (limits.rpd || limits.tpd) {
      const used = usageToday(provider.id);
      if ((limits.rpd && used.calls >= limits.rpd) || (limits.tpd && used.tokens >= limits.tpd)) {
        return { at: startOfTomorrow(), reason: `daily budget for ${provider.label} is used up`, disabled: false };
      }
    }
    if (defaults.dailyCallCap || defaults.dailyTokenCap) {
      const used = usageToday(null);
      if ((defaults.dailyCallCap && used.calls >= defaults.dailyCallCap) || (defaults.dailyTokenCap && used.tokens >= defaults.dailyTokenCap)) {
        return { at: startOfTomorrow(), reason: 'the global daily LLM budget is used up', disabled: false };
      }
    }
    return { at: 0, reason: null, disabled: false };
  }

  /**
   * When every route rests: the one to ask all the same, or when it is this provider's turn again. Limits that a person
   * has set, and short pauses that the router waits for in place, are kept.
   * @param {Route[]} list
   * @param {string} request which request it is for
   * @returns {{ route: Route | null, turnAt: number }}
   */
  function pickResting(list, request) {
    const nobody = { route: null, turnAt: Infinity };
    const now = clock.now();
    let earliest = Infinity;
    /** @type {Array<{ route: Route, since: number, turnAt: number }>} */
    const resting = [];
    for (const route of list) {
      const { at, disabled } = availability(route);
      if (disabled) continue;
      if (at <= now) return nobody;
      earliest = Math.min(earliest, at);
      if (availability(route, { ignoreRest: true }).at > now) continue; // a used-up daily limit
      const state = states.read(keyOf(route));
      if (state.model === 'refused' && state.request === request) continue;
      const last = askedAnyway.get(route.provider);
      const turnAt = last === undefined || last > now ? now : last + RESTING_GAP_MS; // the clock may be set back
      resting.push({ route, since: state.changedAt, turnAt });
    }
    if (resting.length === 0 || earliest - now <= maxInlineWaitMs) return nobody;
    resting.sort((a, b) => a.since - b.since);
    const next = resting.find((r) => r.turnAt <= now);
    if (!next) return { route: null, turnAt: Math.min(...resting.map((r) => r.turnAt)) };
    askedAnyway.set(next.route.provider, now);
    return { route: next.route, turnAt: Infinity };
  }

  /**
   * Wait until the provider may be asked again: a free concurrency slot, which is then taken (unless the caller already
   * holds one), and the minimum spacing between requests.
   * @param {ProviderConfig} provider
   * @param {AbortSignal | undefined} signal
   * @param {{ holdsSlot?: boolean }} [options]
   */
  async function waitForTurn(provider, signal, options = {}) {
    let p = pacing.get(provider.id);
    if (!p) {
      p = { active: 0, lastStart: 0 };
      pacing.set(provider.id, p);
    }
    const limits = provider.options.limits ?? {};
    const concurrency = options.holdsSlot ? Infinity : Math.max(1, limits.concurrency ?? 2);
    const spacing = limits.rpm && limits.rpm > 0 ? Math.ceil(60_000 / limits.rpm) : 0;
    for (;;) {
      if (signal?.aborted) throw new CancelledError('LLM request cancelled');
      const now = clock.now();
      const waitSpacing = p.lastStart + spacing - now;
      if (p.active < concurrency && waitSpacing <= 0) break;
      await sleepFn(Math.min(1000, Math.max(50, waitSpacing > 0 ? waitSpacing : 100)), signal);
    }
    // Taken without an await in between, or two waiting requests could both get the last slot.
    if (!options.holdsSlot) p.active++;
    p.lastStart = clock.now();
    return p;
  }

  /**
   * Take a concurrency slot. Returns a release function.
   * @param {ProviderConfig} provider
   * @param {AbortSignal | undefined} signal
   */
  async function acquire(provider, signal) {
    const state = await waitForTurn(provider, signal);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        state.active--;
      }
    };
  }

  /**
   * @param {LlmRequest} request
   * @param {Route} route
   * @param {string} status
   * @param {{ result?: AttemptResult | LlmResult, error?: unknown, latencyMs: number, cached?: boolean }} info
   */
  function record(request, route, status, info) {
    const err = info.error;
    const usage = info.result?.usage;
    try {
      db.run(
        `INSERT INTO llm_calls (ts, run_id, role, purpose, provider_id, model, routed_via, status, http_status,
           prompt_tokens, completion_tokens, latency_ms, cached, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          clock.now(),
          request.runId ?? null,
          request.role,
          request.purpose ?? null,
          route.provider,
          route.model,
          info.result?.routedVia ?? null,
          status,
          err instanceof LlmError && err.status ? err.status : info.result ? 200 : null,
          usage?.promptTokens ?? 0,
          usage?.completionTokens ?? 0,
          Math.round(info.latencyMs),
          info.cached ? 1 : 0,
          err ? truncateMiddle(err instanceof Error ? err.message : String(err), 500, 'error') : null,
        ],
      );
    } catch (dbErr) {
      logger.warn('could not write the LLM ledger', { error: dbErr instanceof Error ? dbErr.message : String(dbErr) });
    }
  }

  /** @param {LlmRequest} request @returns {string} */
  function cacheKey(request) {
    return sha256(
      stableStringify({
        role: request.role,
        messages: request.messages,
        temperature: request.temperature ?? null,
        maxTokens: request.maxTokens ?? null,
        jsonMode: request.jsonMode ?? false,
        stop: request.stop ?? null,
        salt: request.cacheSalt ?? '',
        cont: request.continueOnLength !== false,
      }),
    );
  }

  /** @param {string} key @returns {LlmResult | null} */
  function cacheGet(key) {
    const row = db.get('SELECT response FROM llm_cache WHERE key = ?', [key]);
    if (!row) return null;
    const value = safeJsonParse(/** @type {string} */ (row.response), null);
    if (!value || typeof value !== 'object' || typeof (/** @type {any} */ (value).text) !== 'string') return null;
    db.run('UPDATE llm_cache SET last_used_at = ? WHERE key = ?', [clock.now(), key]);
    return /** @type {LlmResult} */ (value);
  }

  /** @param {string} key @param {LlmResult} result */
  function cachePut(key, result) {
    const json = JSON.stringify(result);
    const now = clock.now();
    db.run(
      `INSERT INTO llm_cache (key, response, bytes, created_at, last_used_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET response = excluded.response, bytes = excluded.bytes, last_used_at = excluded.last_used_at`,
      [key, json, Buffer.byteLength(json), now, now],
    );
    if (now % 50 === 0) {
      const total = Number(db.get('SELECT COALESCE(SUM(bytes), 0) AS b FROM llm_cache')?.b ?? 0);
      if (total > CACHE_MAX_BYTES) {
        db.run(
          `DELETE FROM llm_cache WHERE key IN (SELECT key FROM llm_cache ORDER BY last_used_at LIMIT
             (SELECT MAX(1, COUNT(*) / 4) FROM llm_cache))`,
        );
      }
    }
  }

  /** @param {LlmResult} result */
  function forget(result) {
    if (result.cacheKey) db.run('DELETE FROM llm_cache WHERE key = ?', [result.cacheKey]);
  }

  /**
   * One route: attempt plus automatic continuation of answers cut off by the output limit. Every answered request is
   * recorded on its own, because every one of them counts against the daily limits of the provider.
   * @param {LlmRequest} request
   * @param {Route} route
   * @param {ProviderConfig} provider
   * @returns {Promise<LlmResult>}
   */
  async function runRoute(request, route, provider) {
    const secret = providers.secretOf(provider);
    const routeKey = keyOf(route);
    const useTemperature = !noTemperature.has(routeKey);
    const temperature = request.temperature ?? route.temperature ?? defaults.temperature[request.role];
    /** @type {AttemptRequest} */
    const base = {
      model: route.model,
      messages: request.messages,
      temperature: useTemperature ? temperature : undefined,
      maxTokens: request.maxTokens ?? route.maxTokens ?? defaults.maxTokens[request.role],
      jsonMode: request.jsonMode,
      stop: request.stop,
      taskType: request.taskType ?? (request.role === 'chat' || request.role === 'fast' ? 'chat' : 'code'),
      sessionId: request.runId ? `${request.runId}-${request.role}` : undefined,
      signal: request.signal,
    };
    const first = await attempt(provider, secret, base);
    record(request, route, 'ok', { result: first, latencyMs: first.latencyMs });
    let text = first.text;
    let finishReason = first.finishReason;
    let usage = { ...first.usage };
    let latencyMs = first.latencyMs;
    let continuations = 0;
    while (finishReason === 'length' && request.continueOnLength !== false && continuations < 3) {
      if (availability(route).at > clock.now()) break; // the daily budget is used up: keep what we have
      const follow = { ...request, purpose: request.purpose ? `${request.purpose}.continue` : undefined };
      /** @type {ChatMessage[]} */
      const messages = [...request.messages, { role: 'assistant', content: text }, { role: 'user', content: CONTINUE_PROMPT }];
      /** @type {AttemptResult & { leading?: string }} `leading`: blank lines that the client took off the text */
      let more;
      await waitForTurn(provider, request.signal, { holdsSlot: true });
      const started = clock.now();
      try {
        more = await attempt(provider, secret, { ...base, messages });
        record(follow, route, 'ok', { result: more, latencyMs: more.latencyMs });
      } catch (err) {
        if (isCancelled(err)) throw err;
        record(follow, route, ledgerStatus(err), { error: err, latencyMs: clock.now() - started });
        break; // keep what we have; the caller sees finishReason 'length'
      }
      continuations++;
      text = stitchText(text, `${more.leading ?? ''}${more.text}`);
      finishReason = more.finishReason;
      latencyMs += more.latencyMs;
      usage = {
        promptTokens: usage.promptTokens + more.usage.promptTokens,
        completionTokens: usage.completionTokens + more.usage.completionTokens,
        totalTokens: usage.totalTokens + more.usage.totalTokens,
        estimated: usage.estimated || more.usage.estimated,
      };
    }
    return {
      text,
      finishReason,
      usage,
      providerId: provider.id,
      model: route.model,
      routedVia: first.routedVia,
      cached: false,
      latencyMs,
      continuations,
    };
  }

  /** @param {number} failures @param {unknown} err @returns {number} cool-down in ms */
  function cooldownFor(failures, err) {
    const stated = err instanceof LlmError && err.retryAfterMs !== undefined ? Math.max(1000, err.retryAfterMs) : undefined;
    if (err instanceof LlmQuotaError) return stated ?? 3600_000;
    if (stated !== undefined && isModelMissing(err)) return stated;
    if (err instanceof LlmEmptyResponseError) return 2000;
    // A timeout is the most expensive failure (minutes of waiting), so a route that timed out rests longer.
    const base = err instanceof LlmTimeoutError ? 120_000 : err instanceof LlmRateLimitError ? 20_000 : 5000;
    const grown = Math.min(15 * 60_000, (stated ?? base) * 3 ** Math.max(0, failures - 1));
    return Math.max(stated ?? 0, grown); // providers repeat a stated time for hours, so it is only the minimum
  }

  /** @type {LlmRouter['complete']} */
  async function complete(request) {
    // Providers and routes may have been changed by another process (the CLI while the daemon runs): re-reading
    // them costs three small queries, nothing next to a model call.
    reload();
    const role = request.role;
    const list = routesFor(role);
    if (list.length === 0) {
      throw new ConfigError(
        'No LLM provider is configured. Run "forge setup" (or open the dashboard → Setup) and add your FreeLLMAPI key or another provider.',
      );
    }
    const useCache = request.cache ?? defaults.cacheEnabled;
    const key = useCache ? cacheKey(request) : '';
    if (useCache) {
      const hit = cacheGet(key);
      if (hit) {
        const cached = { ...hit, cached: true, latencyMs: 0, cacheKey: key };
        record(request, { provider: hit.providerId, model: hit.model }, 'ok', { result: cached, latencyMs: 0, cached: true });
        return cached;
      }
    }

    /** @type {unknown} */
    let lastBadRequest = null;
    /** @type {LlmContextError | null} */
    let lastTooLarge = null;
    /** Routes whose limit this prompt exceeds: waiting does not help, so they are not asked again. @type {Set<string>} */
    const tooSmall = new Set();
    /** @type {string[]} */
    const reasons = [];
    const asked = sha256(stableStringify(request.messages)).slice(0, 16);
    const { route: anyway, turnAt } = pickResting(list, asked);
    for (let round = 0; round < 3; round++) {
      let earliest = Infinity;
      for (const route of list) {
        if (request.signal?.aborted) throw new CancelledError('LLM request cancelled');
        if (tooSmall.has(keyOf(route))) continue;
        const avail = availability(route);
        if (avail.at > clock.now() && !(route === anyway && round === 0)) {
          if (!avail.disabled) earliest = Math.min(earliest, avail.at);
          if (avail.reason) reasons.push(`${route.provider}/${route.model}: ${avail.reason}`);
          continue;
        }
        const provider = /** @type {ProviderConfig} */ (providerMap.get(route.provider));
        const routeKey = keyOf(route);
        const release = await acquire(provider, request.signal);
        const started = clock.now();
        try {
          let result;
          try {
            result = await runRoute(request, route, provider);
          } catch (err) {
            const samplingRejected =
              err instanceof LlmBadRequestError && !noTemperature.has(routeKey) && /temperature|top_p|sampling|unsupported (parameter|value)/i.test(err.message);
            if (!samplingRejected) throw err;
            record(request, route, ledgerStatus(err), { error: err, latencyMs: clock.now() - started });
            noTemperature.add(routeKey);
            result = await runRoute(request, route, provider);
          }
          states.succeeded(routeKey);
          if (!useCache || result.finishReason === 'length') return result;
          cachePut(key, result);
          return { ...result, cacheKey: key };
        } catch (err) {
          record(request, route, ledgerStatus(err), { error: err, latencyMs: clock.now() - started });
          if (isCancelled(err)) throw err;
          const message = err instanceof Error ? err.message : String(err);
          reasons.push(message);
          if (err instanceof LlmContextError) {
            // Says nothing about the route's health, and a model with a larger limit may take the same prompt.
            lastTooLarge = err;
            tooSmall.add(routeKey);
            if (states.read(routeKey).disabledReason) states.succeeded(routeKey); // the key was accepted
            continue;
          }
          if (err instanceof LlmBadRequestError) {
            lastBadRequest = err;
            // The rest of a refused route goes on when this says nothing about the key, and ends when it was accepted.
            if (states.read(routeKey).disabledReason) {
              if (err.status === 403) states.refused(routeKey, err, asked);
              else states.succeeded(routeKey);
            }
            continue;
          }
          if (err instanceof LlmAuthError) {
            const refused = states.refused(routeKey, err, asked);
            if (!refused.isConfirmed) earliest = Math.min(earliest, refused.until);
            logger.warn(refused.isConfirmed ? 'LLM route refused by the provider' : 'LLM route refused once, asking again', {
              route: routeKey, forMs: refused.until - clock.now(), reason: message,
            });
            continue;
          }
          const until = states.failed(routeKey, err, (failures) => cooldownFor(failures, err));
          earliest = Math.min(earliest, until);
          logger.info('LLM route cooling down', { route: routeKey, forMs: until - clock.now(), reason: message });
        } finally {
          release();
        }
      }
      // Every route was tried or skipped. Wait briefly in place when that is enough, otherwise hand back.
      const wait = earliest - clock.now();
      if (earliest !== Infinity && wait <= maxInlineWaitMs && round < 2) {
        await sleepFn(Math.max(50, wait), request.signal);
        continue;
      }
      if (earliest === Infinity) {
        // Nothing is worth waiting for. "Too large" comes first: the caller may be able to shorten the prompt.
        if (lastTooLarge) throw lastTooLarge;
        if (lastBadRequest) throw lastBadRequest;
      }
      let retryAt = earliest === Infinity ? clock.now() + 5 * 60_000 : earliest;
      retryAt = Math.min(retryAt, turnAt);
      // A day is long for a run that waits: look again soon, for another model or key as well. Reading that is free.
      if (list.some(isLookedAt)) retryAt = Math.min(retryAt, clock.now() + RESTING_WAKE_MS);
      if (list.some(isGone)) {
        if (list.every((route) => isGone(route) || availability(route).disabled)) {
          reasons.push(`No configured model is offered by its provider right now. AutoForge asks again at ${clockText(retryAt, clock.now())} `
            + 'by itself. "Test" next to the provider (Settings, Models) or "forge providers test" asks now; you can also choose other models');
        }
      }
      const unique = [...new Set(reasons)].slice(-3).join(' | ');
      throw new LlmUnavailableError(`No model is available for "${role}" right now. ${usedUpText(list)}${unique}`.trim(), {
        retryAt,
        details: { role, reasons: [...new Set(reasons)].slice(-5) },
      });
    }
    throw new LlmUnavailableError(`No model is available for "${role}" right now.`, { retryAt: clock.now() + 60_000 });
  }

  /** @type {LlmRouter['completeJson']} */
  async function completeJson(request) {
    const { schema, schemaName, example, maxRepairs = 2, keepRejected = false, ...rest } = request;
    const instruction = [
      `Reply with ONE JSON value${schemaName ? ` (${schemaName})` : ''} and nothing else: no prose, no markdown fences.`,
      'It must validate against this JSON Schema:',
      JSON.stringify(schema),
      example !== undefined ? `Example of the shape (values are illustrative):\n${JSON.stringify(example, null, 2)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    /** @type {ChatMessage[]} */
    const baseMessages = [...rest.messages, { role: 'user', content: instruction }];
    let messages = baseMessages;
    let problems = '';
    /** @type {LlmResult[]} */
    const rejected = [];
    for (let attemptNo = 0; attemptNo <= maxRepairs; attemptNo++) {
      const result = await complete({
        ...rest,
        messages,
        cacheSalt: `${rest.cacheSalt ?? ''}#json${attemptNo}`,
      });
      const value = extractJson(result.text);
      if (value === undefined) {
        problems = result.finishReason === 'length' ? 'the answer was cut off before the JSON was complete' : 'the answer is not parseable JSON';
      } else {
        const check = validate(schema, value);
        if (check.ok) return { value: /** @type {any} */ (value), result };
        problems = check.errors
          .slice(0, 12)
          .map((e) => `- ${e.path || '(root)'}: ${e.message}`)
          .join('\n');
      }
      rejected.push(result);
      messages = [
        ...baseMessages,
        { role: 'assistant', content: truncateMiddle(result.text, 6000, 'previous answer') },
        {
          role: 'user',
          content: `That answer (attempt ${attemptNo + 1}) was rejected:\n${problems}\nReply again with ONLY the corrected, complete JSON value.`,
        },
      ];
    }
    // Otherwise the same request would fail for ever without a model being asked. Only now: when the attempts were
    // interrupted (used-up quota), the next try must not pay for the same rejected answers again.
    if (!keepRejected) rejected.forEach(forget);
    throw new LlmInvalidOutputError(
      `The model did not produce valid JSON${schemaName ? ` for ${schemaName}` : ''} after ${maxRepairs + 1} attempts: ${problems}`,
      { details: { schemaName: schemaName ?? null, problems } },
    );
  }

  /** @type {LlmRouter['nextAvailableAt']} */
  function nextAvailableAt(role) {
    const list = routesFor(role);
    let earliest = Infinity;
    for (const route of list) {
      const a = availability(route);
      if (a.at <= clock.now()) return null;
      // A waiting run looks again long before a retired model has rested for its day.
      if (!a.disabled) earliest = Math.min(earliest, isLookedAt(route) ? clock.now() + RESTING_WAKE_MS : a.at, a.at);
    }
    return earliest === Infinity ? clock.now() + 5 * 60_000 : earliest;
  }

  /** Whether the provider has said, and confirmed, that it does not offer the model. @param {Route} route */
  function isGone(route) {
    const state = states.read(keyOf(route));
    return state.model === 'gone' && state.cooldownUntil > clock.now();
  }

  /** Routes for which a waiting run looks again long before they have rested. @param {Route} route */
  function isLookedAt(route) {
    return isGone(route) || states.read(keyOf(route)).model === 'refused';
  }

  /**
   * What a waiting run says about daily allowances: whose is used up, until when, and who does the work meanwhile.
   * @param {Route[]} list @returns {string} '' or sentences with a space behind them
   */
  function usedUpText(list) {
    const now = clock.now();
    /** @type {string[]} */
    const sentences = [];
    /** @type {{ model: string, at: number } | null} */
    let next = null;
    for (const route of list) {
      const { at, disabled } = availability(route);
      const { model } = states.read(keyOf(route));
      const why = at > now && at !== Infinity ? allowanceText(model, route.model) : '';
      if (why) sentences.push(`${why[0].toUpperCase()}${why.slice(1)}; it is asked again at ${clockText(at, now)}.`);
      else if (at > now && !disabled && !isGone(route) && (!next || at < next.at)) next = { model: route.model, at };
    }
    if (sentences.length === 0) return '';
    sentences.push(next
      ? `Meanwhile ${next.model} does the work as soon as it answers; it is asked at ${clockText(next.at, now)}.`
      : 'No other model of the list can do the work meanwhile.');
    return `${sentences.join(' ')} `;
  }

  /** The models that answer in place of a resting one, in any kind of work. @param {Route} route @returns {string} */
  function takeover(route) {
    const others = ROLES.filter((role) => routes[role].some((r) => keyOf(r) === keyOf(route)))
      .map((role) => routes[role].find((r) => availability(r).at <= clock.now() && !states.read(keyOf(r)).disabledReason)?.model);
    return [...new Set(others.filter((model) => model !== undefined))].join(', ');
  }

  /** @returns {RouterStatus} */
  function status() {
    /** @type {RouteStatus[]} */
    const out = [];
    for (const role of ROLES) {
      for (const route of routes[role]) {
        const a = availability(route);
        const s = states.read(keyOf(route));
        const isResting = a.reason !== null && !a.disabled;
        const note = isResting || s.disabledReason ? noteOf(s, clock.now(), takeover(route)) : null;
        out.push({
          role,
          provider: route.provider,
          model: route.model,
          available: a.at <= clock.now() && !s.disabledReason,
          cooldownUntil: a.at === Infinity || a.at <= clock.now() ? 0 : a.at,
          consecutiveFailures: s.failures,
          lastError: a.reason ?? s.lastError,
          disabledReason: a.disabled ? a.reason : s.disabledReason,
          ...(isGone(route) ? { modelGone: true } : {}),
          ...(note ? { note } : {}),
        });
      }
    }
    const since = startOfToday();
    const row = db.get(
      `SELECT COUNT(*) AS calls, COALESCE(SUM(status = 'ok'), 0) AS ok, COALESCE(SUM(prompt_tokens), 0) AS p,
              COALESCE(SUM(completion_tokens), 0) AS c FROM llm_calls WHERE ts >= ? AND cached = 0`,
      [since],
    );
    /** @type {Record<Role, number | null>} */
    const next = { plan: null, code: null, review: null, fast: null, chat: null };
    const configured = ROLES.some((r) => routes[r].length > 0);
    if (configured) for (const role of ROLES) next[role] = nextAvailableAt(role);
    return {
      routes: out,
      today: {
        calls: Number(row?.calls ?? 0),
        okCalls: Number(row?.ok ?? 0),
        promptTokens: Number(row?.p ?? 0),
        completionTokens: Number(row?.c ?? 0),
      },
      nextAvailableAt: next,
      configured,
    };
  }

  return { complete, completeJson, forget, status, nextAvailableAt, reload, providers };
}

/**
 * Merge a provider's default routes into the stored routes: roles that have no route yet get the provider's
 * default; existing choices are kept and the provider is appended as a fallback when it is not listed.
 * @param {SettingsStore} settings
 * @param {Partial<Record<Role, Route[]>>} additions
 * @returns {RoutesByRole}
 */
export function mergeRoutes(settings, additions) {
  const current = settings.get('llm.routes', EMPTY_ROUTES);
  /** @type {RoutesByRole} */
  const next = { plan: [], code: [], review: [], fast: [], chat: [] };
  for (const role of ROLES) {
    const existing = Array.isArray(current?.[role]) ? current[role] : [];
    const extra = additions[role] ?? [];
    const merged = [...existing];
    for (const r of extra) if (!merged.some((m) => m.provider === r.provider && m.model === r.model)) merged.push(r);
    next[role] = merged;
  }
  settings.set('llm.routes', next);
  return next;
}

/**
 * Remove every route that points at a provider (used when the provider is deleted).
 * @param {SettingsStore} settings
 * @param {string} providerId
 */
export function removeProviderRoutes(settings, providerId) {
  const current = settings.get('llm.routes', EMPTY_ROUTES);
  /** @type {RoutesByRole} */
  const next = { plan: [], code: [], review: [], fast: [], chat: [] };
  for (const role of ROLES) next[role] = (current?.[role] ?? []).filter((r) => r.provider !== providerId);
  settings.set('llm.routes', next);
}
