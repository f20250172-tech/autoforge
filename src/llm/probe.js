// @ts-check
/**
 * Finds out which models of a provider really answer, and puts those first.
 *
 * The list of models that a provider publishes says nothing about models that were retired or that a free account may
 * not use, so a chain chosen from the list alone can begin with models that never answer. The models that would be
 * used get one tiny request each, one after another, which goes into the usage ledger like any other.
 */
import {
  LlmAuthError, LlmEmptyResponseError, LlmModelGoneError, LlmNetworkError, LlmQuotaError, LlmRateLimitError,
  LlmServerError, LlmTimeoutError, errorMessage, rethrowIfControl,
} from '../core/errors.js';
import { LLM_ROLES } from '../core/schema.js';
import { getSetting } from '../core/settings.js';
import { truncateMiddle } from '../core/util.js';
import { chatCompletion } from './client.js';
import { isLocalProvider } from './model-gone.js';
import { defaultRoutesFor, testProvider } from './providers.js';
import { createRouteStates, isModelMissing, noteOf } from './route-state.js';

/**
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').SettingsStore} SettingsStore
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Role} Role
 * @typedef {import('../types.js').Route} Route
 * @typedef {import('../types.js').RoutesByRole} RoutesByRole
 * @typedef {import('../types.js').ProviderConfig} ProviderConfig
 */

/**
 * `answers`; `gone`: the provider says that it does not offer it; `missing`: not installed on a local server;
 * `no_allowance`: the account may not use it, or not today; `busy`: overloaded or too many requests; `slow`: no answer
 * in time; `failed`: anything else.
 * @typedef {'answers' | 'gone' | 'missing' | 'no_allowance' | 'busy' | 'slow' | 'failed'} ProbeState
 */
/**
 * What a test of a provider found. `text` is one line for a person.
 * @typedef {{ model: string, state: ProbeState, text: string }} ProbeResult
 */
/**
 * `keyProblem`: the provider refused the key; some show their list of models to everybody.
 * @typedef {{ answered: boolean, summary: string, models: ProbeResult[], keyProblem: string | null }} Probe
 */
/** @typedef {Awaited<ReturnType<typeof testProvider>> & { probe: Probe | null }} ProviderTest */
/** @typedef {{ db: Db, settings: SettingsStore, clock: Clock, attempt?: typeof chatCompletion }} ProbeDeps */

export const MAX_PROBES = 6;
export const PROBE_TIMEOUT_MS = 20_000;
/** Reasoning models use a few for thinking; an answer without text also shows that they work. */
const PROBE_TOKENS = 16;
const MAX_REASON_CHARS = 200;
/** Setting with the chains that were chosen here, to tell them from what a person has chosen. */
const AUTO_ROUTES = 'llm.autoRoutes';

/**
 * Test the connection to a provider, and then its models. Nothing is changed besides the usage ledger and how long the
 * models that were tried rest; `applyProbe` uses the result.
 * @param {ProbeDeps} deps @param {ProviderConfig} provider @param {string | undefined} secret
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<ProviderTest>}
 */
export async function testWithModels(deps, provider, secret, { signal } = {}) {
  const test = await testProvider(provider, secret, { signal });
  if (!test.ok || !provider.enabled || provider.kind === 'mock') return { ...test, probe: null };
  const probe = await probeModels(deps, withModels(provider, test.models), secret, signal);
  // The list of models can be public, so only now the key was really checked.
  if (probe.keyProblem) return { ...test, ok: false, detail: probe.keyProblem, probe };
  return { ...test, probe };
}

/** @param {ProviderConfig} provider @param {string[]} models @returns {ProviderConfig} */
function withModels(provider, models) {
  return { ...provider, options: { ...provider.options, models } };
}

/**
 * @param {ProbeDeps} deps @param {ProviderConfig} provider with the models it lists now
 * @param {string | undefined} secret @param {AbortSignal} [signal]
 * @returns {Promise<Probe>}
 */
async function probeModels(deps, provider, secret, signal) {
  /** @type {ProbeResult[]} */
  const results = [];
  const limit = Math.min(MAX_PROBES, remainingCalls(deps, provider));
  /** Models for which the key was refused. One of them says nothing yet about the others. @type {ProbeResult[]} */
  const refused = [];
  let refusal = '';
  while (results.length < limit) {
    const model = nextModel(deps.settings, provider, results);
    if (model === undefined) break;
    const { result, err } = await askOnce(deps, provider, secret, model, signal);
    results.push(result);
    if (err instanceof LlmAuthError && err.status === 401) {
      refused.push(result);
      refusal = reasonOf(provider, err);
      if (refused.length === 2 && !results.some((r) => r.state === 'answers')) break;
    }
    if (err instanceof LlmNetworkError) break; // the same for every model
  }
  const answered = results.some((r) => r.state === 'answers');
  const keyProblem = refused.length > 0 && !answered ? `${provider.label} rejected the key: ${refusal}` : null;
  if (answered) {
    for (const result of refused) {
      result.state = 'no_allowance';
      result.text = `${result.model}: this key may not use it, although it works for other models; kept as a fallback.`;
    }
  }
  return { answered, summary: summaryOf(provider, results, answered, limit), models: results, keyProblem };
}

/** @param {ProviderConfig} provider @param {ProbeResult[]} results @param {boolean} answered @param {number} limit */
function summaryOf(provider, results, answered, limit) {
  if (answered) return '';
  if (results.length > 0) {
    return `No model of ${provider.label} answered just now. It is saved and will be tried again when there is work, `
      + 'but until a model answers nothing can be built with it.';
  }
  return limit <= 0
    ? 'The models were not tried, because your own daily limit is used up.'
    : 'No model was tried, because none is known.';
}

/**
 * The next model worth a request: those in use, then those that would be used without the ones that are gone; when
 * none of them answers, whatever else the provider has.
 * @param {SettingsStore} settings @param {ProviderConfig} provider @param {ProbeResult[]} results
 */
function nextModel(settings, provider, results) {
  if (provider.kind === 'freellmapi') return results.length === 0 ? 'auto' : undefined; // it chooses by itself
  const tried = new Set(results.map((r) => r.model));
  const gone = new Set(results.filter(isNotThere).map((r) => r.model));
  const routes = getSetting(settings, 'llm.routes');
  const inUse = LLM_ROLES.flatMap((role) => ownRoutes(routes[role], provider)).map((r) => r.model);
  const next = [...inUse, ...defaultModels(provider, gone)].find((model) => !tried.has(model));
  if (next !== undefined || results.some((r) => r.state === 'answers')) return next;
  return defaultModels(provider, tried)[0];
}

/** @param {{ state: ProbeState }} result */
const isNotThere = ({ state }) => state === 'gone' || state === 'missing';

/** @param {ProviderConfig} provider @param {Set<string>} without @returns {string[]} */
function defaultModels(provider, without) {
  const models = (provider.options.models ?? []).filter((model) => !without.has(model));
  return LLM_ROLES.flatMap((role) => defaultRoutesFor(withModels(provider, models))[role] ?? []).map((r) => r.model);
}

/** @param {readonly Route[] | undefined} routes @param {ProviderConfig} provider */
function ownRoutes(routes, provider) {
  return (Array.isArray(routes) ? routes : []).filter((r) => r.provider === provider.id);
}

/**
 * @param {ProbeDeps} deps @param {ProviderConfig} provider @param {string | undefined} secret @param {string} model
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ result: ProbeResult, err?: unknown }>}
 */
async function askOnce({ db, clock, attempt = chatCompletion }, provider, secret, model, signal) {
  const started = clock.now();
  /** @type {import('./client.js').AttemptResult | undefined} */
  let answer;
  /** @type {unknown} */
  let err;
  try {
    answer = await attempt({ ...provider, options: { ...provider.options, stream: false } }, secret, {
      model, messages: [{ role: 'user', content: 'Reply with OK' }], maxTokens: PROBE_TOKENS, taskType: 'chat', signal,
    }, { totalTimeoutMs: PROBE_TIMEOUT_MS, idleTimeoutMs: PROBE_TIMEOUT_MS });
  } catch (thrown) {
    rethrowIfControl(thrown);
    err = thrown;
  }
  const { state, ledger } = err === undefined
    ? /** @type {const} */ ({ state: 'answers', ledger: 'ok' }) : stateOf(err);
  db.run(
    `INSERT INTO llm_calls (ts, role, purpose, provider_id, model, routed_via, status, http_status, prompt_tokens,
       completion_tokens, latency_ms, cached, error) VALUES (?, 'fast', 'provider.test', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      clock.now(), provider.id, model, answer?.routedVia ?? null, ledger,
      answer?.status ?? /** @type {any} */ (err)?.status ?? null,
      answer?.usage.promptTokens ?? 0, answer?.usage.completionTokens ?? 0, Math.max(0, clock.now() - started),
      err === undefined ? null : truncateMiddle(errorMessage(err), 500, 'error'),
    ],
  );
  const states = createRouteStates({ db, clock });
  const key = `${provider.id}|${model}`;
  if (state === 'answers') {
    // It need not wait for the end of a pause that an earlier failure has caused. What FreeLLMAPI's "auto" can do, its
    // other choices can do as well.
    states.clear(provider.id, provider.kind === 'freellmapi' ? undefined : model);
  } else if (isNotThere({ state })) {
    states.failed(key, err, () => /** @type {any} */ (err).retryAfterMs ?? 60_000);
  }
  const note = isNotThere({ state }) ? noteOf(states.read(key), clock.now())?.text ?? '' : '';
  return { result: { model, state, text: textOf(provider, model, state, err, note) }, err };
}

/** @param {unknown} err @returns {{ state: ProbeState, ledger: string }} */
function stateOf(err) {
  if (err instanceof LlmModelGoneError) return { state: 'gone', ledger: 'model_gone' };
  if (isModelMissing(err)) return { state: 'missing', ledger: 'server_error' };
  if (err instanceof LlmEmptyResponseError) return { state: 'answers', ledger: 'empty' }; // thought until the limit
  if (err instanceof LlmQuotaError) return { state: 'no_allowance', ledger: 'quota' };
  if (err instanceof LlmRateLimitError) {
    const isQuota = /\bquota|\blimit: ?0\b|\bbilling|\bcredits?\b/i.test(err.message);
    return { state: isQuota ? 'no_allowance' : 'busy', ledger: 'rate_limited' };
  }
  if (err instanceof LlmServerError) return { state: 'busy', ledger: 'server_error' };
  if (err instanceof LlmTimeoutError) return { state: 'slow', ledger: 'timeout' };
  if (err instanceof LlmNetworkError) return { state: 'failed', ledger: 'network' };
  if (err instanceof LlmAuthError) return { state: 'failed', ledger: 'auth' };
  const needsPayment = /** @type {any} */ (err)?.status === 402;
  return { state: needsPayment ? 'no_allowance' : 'failed', ledger: 'bad_request' };
}

/** @param {ProviderConfig} provider @param {string} model @param {ProbeState} state @param {unknown} err
 * @param {string} note how a model that is not there is treated from now on */
function textOf(provider, model, state, err, note) {
  const reason = err === undefined ? '' : reasonOf(provider, err);
  if (state === 'answers') return `${model}: answers.`;
  if (provider.kind === 'freellmapi') return `${model}: did not answer (${reason}).`;
  if (note) return `${model}: ${note} (${reason}).`;
  const what = {
    gone: '', missing: '', // said by the note
    no_allowance: 'no allowance for this account right now',
    busy: 'overloaded right now',
    slow: `no answer within ${PROBE_TIMEOUT_MS / 1000} seconds`,
    failed: 'did not answer',
  }[state];
  return `${model}: ${what}; kept as a fallback (${reason}).`;
}

/** What the provider said, without its name in front. @param {ProviderConfig} provider @param {unknown} err */
function reasonOf(provider, err) {
  const text = errorMessage(err).replace(/\s+/g, ' ').trim();
  const start = `${provider.label}: `;
  const reason = (text.startsWith(start) ? text.slice(start.length) : text).replace(/\.$/, '');
  return reason.length > MAX_REASON_CHARS ? `${reason.slice(0, MAX_REASON_CHARS)}…` : reason;
}

/**
 * How many requests the limits of the provider, and those of the person, leave for now.
 * @param {ProbeDeps} deps @param {ProviderConfig} provider
 */
function remainingCalls({ db, settings, clock }, provider) {
  const today = new Date(clock.now()).setHours(0, 0, 0, 0);
  const used = (/** @type {string | null} */ id) => /** @type {{ calls: number, tokens: number }} */ (db.get(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens FROM llm_calls
     WHERE ts >= ? AND cached = 0 AND status IN ('ok', 'empty') AND (? IS NULL OR provider_id = ?)`,
    [today, id, id],
  ));
  const { rpm, rpd, tpd } = provider.options.limits ?? {};
  const { dailyCallCap, dailyTokenCap } = getSetting(settings, 'llm.defaults');
  const [own, all] = [used(provider.id), used(null)];
  if ((tpd && own.tokens >= tpd) || (dailyTokenCap && all.tokens >= dailyTokenCap)) return 0;
  return Math.min(
    rpm || Infinity, rpd ? rpd - own.calls : Infinity, dailyCallCap ? dailyCallCap - all.calls : Infinity,
  );
}

/* ───────────── using the result ───────────── */

/**
 * Bring the routes in line with what a test found. Only a chain that was chosen automatically is chosen again, without
 * the models that are not there. A chain of a person keeps every model and its order: one that does not answer today is
 * skipped by the router while it rests, and used again as soon as it answers.
 * @param {SettingsStore} settings
 * @param {ProviderConfig | undefined} before the provider as it was stored before the test
 * @param {ProviderConfig} provider the provider with the models it lists now
 * @param {Probe | null} probe
 * @param {{ fill: 'every role' | 'empty roles' }} options where to add the provider when a role does not use it yet
 */
export function applyProbe(settings, before, provider, probe, { fill }) {
  const routes = getSetting(settings, 'llm.routes');
  /** @type {Record<string, Partial<Record<Role, string[]>>>} */
  const automatic = settings.get(AUTO_ROUTES, {});
  const earlier = automatic[provider.id] ?? modelsByRole(before ? defaultRoutesFor(before) : {});
  const wanted = chooseRoutes(provider, probe);
  /** @type {Partial<Record<Role, string[]>>} */
  const chosen = {};
  /** @type {RoutesByRole} */
  const next = { ...routes };
  for (const role of LLM_ROLES) {
    const all = Array.isArray(routes[role]) ? routes[role] : [];
    const own = ownRoutes(all, provider);
    const mine = wanted[role] ?? [];
    const isAuto = own.length === 0 || isAutomatic(all, own, earlier[role]);
    if (own.length > 0 && isAuto && probe?.answered) {
      const at = all.indexOf(own[0]);
      next[role] = [...all.slice(0, at), ...mine, ...all.slice(at + own.length)];
    } else {
      const left = [...all];
      // Without a test nothing new is known, so what was left out before must not come back.
      const isExtended = fill === 'every role' && (own.length === 0 || probe !== null);
      if (left.length === 0 || isExtended) {
        left.push(...mine.filter((r) => !left.some((l) => l.provider === r.provider && l.model === r.model)));
      }
      next[role] = left;
    }
    const now = ownRoutes(next[role], provider);
    if (isAuto && now.length > 0) chosen[role] = now.map((r) => r.model);
  }
  settings.set('llm.routes', next);
  settings.set(AUTO_ROUTES, { ...automatic, [provider.id]: chosen });
}

/**
 * Whether the routes of a provider are, in one piece and without settings of their own, what was chosen automatically.
 * @param {Route[]} all @param {Route[]} own @param {string[] | undefined} earlier
 */
function isAutomatic(all, own, earlier) {
  const at = all.indexOf(own[0]);
  return own.length === earlier?.length && own.every((route, i) => route.model === earlier[i] && all[at + i] === route
    && route.temperature === undefined && route.maxTokens === undefined);
}

/** @param {Partial<Record<Role, Route[]>>} routes @returns {Partial<Record<Role, string[]>>} */
function modelsByRole(routes) {
  return Object.fromEntries(Object.entries(routes).map(([role, list]) => [role, list.map((r) => r.model)]));
}

/**
 * The default routes without models that are not there, those that answer first.
 * @param {ProviderConfig} provider @param {Probe | null} probe
 */
function chooseRoutes(provider, probe) {
  if (!probe || provider.kind === 'freellmapi') return defaultRoutesFor(provider);
  const states = new Map(probe.models.map((r) => [r.model, r.state]));
  const absent = new Set(probe.models.filter(isNotThere).map((r) => r.model));
  const models = (provider.options.models ?? []).filter((model) => !absent.has(model));
  const answering = probe.models.find((r) => r.state === 'answers' && models.includes(r.model))?.model;
  // A model on this computer may take longer than the test allows until it is loaded; that says nothing against it.
  const isLocal = isLocalProvider(provider);
  /** @param {Route} route */
  const place = ({ model }) => {
    const state = states.get(model);
    if (state === 'answers' || (state === 'slow' && isLocal)) return 0;
    return state === undefined ? 1 : 2; // not tried is better than tried in vain
  };
  const routes = defaultRoutesFor(withModels(provider, models));
  if (!answering) return routes;
  for (const role of LLM_ROLES) {
    const chain = routes[role];
    if (!chain) continue;
    if (!chain.some((r) => states.get(r.model) === 'answers')) chain.push({ provider: provider.id, model: answering });
    chain.sort((a, b) => place(a) - place(b));
  }
  return routes;
}
