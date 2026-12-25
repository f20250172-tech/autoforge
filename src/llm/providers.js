// @ts-check
/**
 * LLM providers: presets, persistence (table `llm_providers`), model discovery and connection tests.
 *
 * Model ids of free tiers change constantly, so nothing here hard-codes them except FreeLLMAPI's stable routing
 * aliases (`auto`, `auto:smart`, `auto:fast`). For every other provider the models are discovered through
 * `GET /models` and the person (or the suggestion heuristic) picks which to use per role.
 */
import { ConfigError, NotFoundError, ValidationError } from '../core/errors.js';
import { safeJsonParse, slugify } from '../core/util.js';
import { authHeaders, endpointUrl, requestJson } from './client.js';

/**
 * @typedef {import('../types.js').ProviderConfig} ProviderConfig
 * @typedef {import('../types.js').ProviderOptions} ProviderOptions
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').SecretStore} SecretStore
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Role} Role
 * @typedef {import('../types.js').Route} Route
 */

/**
 * @typedef {object} ProviderPreset
 * @property {string} id
 * @property {ProviderConfig['kind']} kind
 * @property {string} label
 * @property {string} baseUrl
 * @property {boolean} needsKey
 * @property {string} keyUrl where the person gets a key
 * @property {string} note one-line guidance shown in setup
 * @property {ProviderOptions} options
 */

/** @type {readonly ProviderPreset[]} */
export const PROVIDER_PRESETS = Object.freeze([
  {
    id: 'freellmapi',
    kind: 'freellmapi',
    label: 'FreeLLMAPI (local proxy)',
    baseUrl: 'http://localhost:3001/v1',
    needsKey: true,
    keyUrl: 'http://localhost:3001',
    note: 'Recommended. Paste the unified key from the FreeLLMAPI dashboard (Keys page). It pools every free provider you added there.',
    options: { auth: 'bearer', limits: { concurrency: 2, rpm: 60 }, stream: true },
  },
  {
    id: 'ollama',
    kind: 'ollama',
    label: 'Ollama (local models)',
    baseUrl: 'http://localhost:11434/v1',
    needsKey: false,
    keyUrl: 'https://ollama.com/download',
    note: 'Runs models on this computer. Slower and weaker than hosted models but unlimited and private.',
    options: { auth: 'none', limits: { concurrency: 1 }, stream: true, timeoutMs: 1_800_000, idleTimeoutMs: 300_000 },
  },
  {
    id: 'lmstudio',
    kind: 'openai',
    label: 'LM Studio (local models)',
    baseUrl: 'http://localhost:1234/v1',
    needsKey: false,
    keyUrl: 'https://lmstudio.ai',
    note: 'Local server of LM Studio (start it from the Developer tab).',
    options: { auth: 'none', limits: { concurrency: 1 }, stream: true, timeoutMs: 1_800_000, idleTimeoutMs: 300_000 },
  },
  {
    id: 'gemini',
    kind: 'openai',
    label: 'Google Gemini (AI Studio free tier)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    needsKey: true,
    keyUrl: 'https://aistudio.google.com/apikey',
    note: 'Free tier with daily request limits per model.',
    options: { auth: 'bearer', limits: { concurrency: 1, rpm: 10 }, stream: true },
  },
  {
    id: 'groq',
    kind: 'openai',
    label: 'Groq (free tier)',
    baseUrl: 'https://api.groq.com/openai/v1',
    needsKey: true,
    keyUrl: 'https://console.groq.com/keys',
    note: 'Very fast open models; tight per-minute token limits.',
    options: { auth: 'bearer', limits: { concurrency: 1, rpm: 20 }, stream: true },
  },
  {
    id: 'cerebras',
    kind: 'openai',
    label: 'Cerebras (free tier)',
    baseUrl: 'https://api.cerebras.ai/v1',
    needsKey: true,
    keyUrl: 'https://cloud.cerebras.ai',
    note: 'Very fast open models with a daily token allowance.',
    options: { auth: 'bearer', limits: { concurrency: 1, rpm: 20 }, stream: true },
  },
  {
    id: 'openrouter',
    kind: 'openai',
    label: 'OpenRouter (":free" models)',
    baseUrl: 'https://openrouter.ai/api/v1',
    needsKey: true,
    keyUrl: 'https://openrouter.ai/keys',
    note: 'Pick models whose id ends in ":free"; a small daily request allowance applies.',
    options: { auth: 'bearer', limits: { concurrency: 1, rpm: 15 }, stream: true },
  },
  {
    id: 'mistral',
    kind: 'openai',
    label: 'Mistral (free experiment tier)',
    baseUrl: 'https://api.mistral.ai/v1',
    needsKey: true,
    keyUrl: 'https://console.mistral.ai/api-keys',
    note: 'Free tier with low requests-per-second limits.',
    options: { auth: 'bearer', limits: { concurrency: 1, rpm: 30 }, stream: true },
  },
  {
    id: 'nvidia',
    kind: 'openai',
    label: 'NVIDIA NIM (free evaluation)',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    needsKey: true,
    keyUrl: 'https://build.nvidia.com',
    note: 'Many open models behind one key; evaluation-use terms.',
    options: { auth: 'bearer', limits: { concurrency: 1, rpm: 30 }, stream: true },
  },
  {
    id: 'custom',
    kind: 'openai',
    label: 'Custom OpenAI-compatible endpoint',
    baseUrl: '',
    needsKey: false,
    keyUrl: '',
    note: 'Any server that implements POST /chat/completions (llama.cpp, vLLM, another gateway…).',
    options: { auth: 'bearer', limits: { concurrency: 1 }, stream: true },
  },
]);

/** @param {string} id @returns {ProviderPreset | undefined} */
export function getPreset(id) {
  return PROVIDER_PRESETS.find((p) => p.id === id);
}

/** Name of the secret that holds a provider's key. @param {string} providerId */
export function secretNameFor(providerId) {
  return `llm.${providerId}.key`;
}

/**
 * Normalise a base URL: trims, removes trailing slashes and a trailing `/chat/completions`.
 * @param {string} url
 * @returns {string}
 * @throws {ValidationError}
 */
export function normalizeBaseUrl(url) {
  const trimmed = String(url ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError(`"${url}" is not a valid URL. Example: http://localhost:3001/v1`, [
      { path: 'baseUrl', message: 'must be an http(s) URL' },
    ]);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ValidationError('The provider URL must start with http:// or https://', [
      { path: 'baseUrl', message: 'must be an http(s) URL' },
    ]);
  }
  return trimmed;
}

/**
 * Rank discovered model ids for a role. Purely a heuristic to pre-fill choices; people can override it.
 * @param {string[]} models
 * @param {'smart' | 'fast'} kind
 * @returns {string[]} best first
 */
export function suggestModels(models, kind) {
  const smart = [
    /coder|codestral|devstral/i,
    /deepseek.*(v\d|r\d|reason|chat)/i,
    /kimi|moonshot/i,
    /qwen.?\d/i,
    /gemini.*pro/i,
    /gpt-?5|gpt-?4/i,
    /glm-?\d/i,
    /gemini/i,
    /llama.?(4|3\.3)|llama.*70b/i,
    /mistral-large|magistral/i,
  ];
  const fast = [/flash-lite|flash|instant|mini|small|nano|haiku|8b|lite/i, /gemini/i, /llama/i, /qwen/i];
  const skip = /embed|whisper|tts|guard|rerank|moderation|vision-preview|image|audio|speech|ocr/i;
  const patterns = kind === 'smart' ? smart : fast;
  /** @param {string} id */
  const score = (id) => {
    if (skip.test(id)) return -1;
    let s = 0;
    patterns.forEach((re, i) => {
      if (re.test(id)) s = Math.max(s, patterns.length - i);
    });
    if (kind === 'smart' && /mini|small|nano|lite|8b|1b|3b|instant/i.test(id)) s -= 2;
    if (/:free$/.test(id)) s += 0.5;
    return s;
  };
  return models
    .map((id) => ({ id, s: score(id) }))
    .filter((m) => m.s >= 0)
    .sort((a, b) => b.s - a.s || a.id.localeCompare(b.id))
    .map((m) => m.id);
}

/**
 * Default routes contributed by one provider.
 * @param {ProviderConfig} provider
 * @returns {Partial<Record<Role, Route[]>>}
 */
export function defaultRoutesFor(provider) {
  if (provider.kind === 'freellmapi') {
    /** @param {string} model @returns {Route[]} */
    const r = (model) => [{ provider: provider.id, model }];
    return { plan: r('auto:smart'), code: r('auto:smart'), review: r('auto:smart'), fast: r('auto:fast'), chat: r('auto') };
  }
  const models = provider.options.models ?? [];
  if (models.length === 0) return {};
  const smart = suggestModels(models, 'smart')[0] ?? models[0];
  const fast = suggestModels(models, 'fast')[0] ?? smart;
  /** @param {string} model @returns {Route[]} */
  const r = (model) => [{ provider: provider.id, model }];
  return { plan: r(smart), code: r(smart), review: r(smart), fast: r(fast), chat: r(fast) };
}

/**
 * @param {{ db: Db, secrets: SecretStore, clock: Clock }} deps
 */
export function createProviderStore({ db, secrets, clock }) {
  /** @param {any} row @returns {ProviderConfig} */
  const fromRow = (row) => ({
    id: row.id,
    kind: row.kind,
    label: row.label,
    baseUrl: row.base_url,
    secretName: row.secret_name ?? null,
    options: safeJsonParse(row.options, {}),
    enabled: row.enabled === 1,
  });

  return {
    /** @returns {ProviderConfig[]} */
    list() {
      return db.all('SELECT * FROM llm_providers ORDER BY created_at, id').map(fromRow);
    },
    /** @param {string} id @returns {ProviderConfig | undefined} */
    get(id) {
      const row = db.get('SELECT * FROM llm_providers WHERE id = ?', [id]);
      return row ? fromRow(row) : undefined;
    },
    /**
     * Insert or update a provider. Passing `apiKey` stores it encrypted; passing `apiKey: ''` removes it.
     * @param {{ id?: string, preset?: string, kind?: ProviderConfig['kind'], label?: string, baseUrl?: string,
     *   options?: ProviderOptions, enabled?: boolean, apiKey?: string }} input
     * @returns {ProviderConfig}
     */
    save(input) {
      const preset = input.preset ? getPreset(input.preset) : undefined;
      if (input.preset && !preset) throw new ValidationError(`Unknown provider preset "${input.preset}"`);
      const id = slugify(input.id ?? preset?.id ?? input.label ?? 'provider', { max: 32, fallback: 'provider' });
      const existing = this.get(id);
      const kind = input.kind ?? existing?.kind ?? preset?.kind ?? 'openai';
      const baseUrlRaw = input.baseUrl ?? existing?.baseUrl ?? preset?.baseUrl ?? '';
      if (!baseUrlRaw && kind !== 'mock') throw new ValidationError('A provider needs a base URL, e.g. http://localhost:3001/v1');
      const baseUrl = kind === 'mock' && !baseUrlRaw ? 'mock://local' : normalizeBaseUrl(baseUrlRaw);
      const label = input.label ?? existing?.label ?? preset?.label ?? id;
      /** @type {ProviderOptions} */
      const options = { ...(preset?.options ?? {}), ...(existing?.options ?? {}), ...(input.options ?? {}) };
      if (input.options?.limits || existing?.options.limits || preset?.options.limits) {
        options.limits = { ...(preset?.options.limits ?? {}), ...(existing?.options.limits ?? {}), ...(input.options?.limits ?? {}) };
      }
      let secretName = existing?.secretName ?? null;
      if (input.apiKey !== undefined) {
        const name = secretNameFor(id);
        if (input.apiKey === '') {
          secrets.delete(name);
          secretName = null;
        } else {
          secrets.set(name, input.apiKey.trim());
          secretName = name;
        }
      }
      if (options.auth === undefined) options.auth = secretName ? 'bearer' : 'none';
      if (options.auth === 'none' && secretName) options.auth = 'bearer';
      const enabled = input.enabled ?? existing?.enabled ?? true;
      const now = clock.now();
      db.run(
        `INSERT INTO llm_providers (id, kind, label, base_url, secret_name, options, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, label = excluded.label, base_url = excluded.base_url,
           secret_name = excluded.secret_name, options = excluded.options, enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
        [id, kind, label, baseUrl, secretName, JSON.stringify(options), enabled ? 1 : 0, now, now],
      );
      if (input.apiKey !== undefined || input.baseUrl !== undefined || input.enabled === true) {
        // The person changed how this provider is reached: forget cool-downs and "disabled until fixed" marks.
        db.run("DELETE FROM llm_route_state WHERE route_key LIKE ? ESCAPE '\\'", [`${id.replace(/[%_\\]/g, '\\$&')}|%`]);
      }
      return /** @type {ProviderConfig} */ (this.get(id));
    },
    /** @param {string} id */
    remove(id) {
      const existing = this.get(id);
      if (!existing) throw new NotFoundError(`provider ${id}`);
      if (existing.secretName) secrets.delete(existing.secretName);
      db.run('DELETE FROM llm_providers WHERE id = ?', [id]);
      db.run("DELETE FROM llm_route_state WHERE route_key LIKE ? ESCAPE '\\'", [`${id.replace(/[%_\\]/g, '\\$&')}|%`]);
    },
    /** @param {string} id @param {string[]} models */
    setModels(id, models) {
      const existing = this.get(id);
      if (!existing) throw new NotFoundError(`provider ${id}`);
      const options = { ...existing.options, models, modelsFetchedAt: clock.now() };
      db.run('UPDATE llm_providers SET options = ?, updated_at = ? WHERE id = ?', [JSON.stringify(options), clock.now(), id]);
    },
    /** @param {ProviderConfig} provider @returns {string | undefined} */
    secretOf(provider) {
      if (!provider.secretName) return undefined;
      return secrets.get(provider.secretName);
    },
  };
}

/** @typedef {ReturnType<typeof createProviderStore>} ProviderStore */

/**
 * List model ids through `GET <baseUrl>/models`. For FreeLLMAPI only models that can serve a request now are
 * returned, plus the routing aliases.
 * @param {ProviderConfig} provider
 * @param {string | undefined} secret
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<string[]>}
 */
export async function discoverModels(provider, secret, options = {}) {
  if (provider.kind === 'mock') return ['mock-model'];
  const suffix = provider.kind === 'freellmapi' ? '/models?execution_status=ready' : '/models';
  const res = await requestJson(endpointUrl(provider, secret, suffix), {
    headers: authHeaders(provider, secret),
    timeoutMs: options.timeoutMs ?? 15_000,
    signal: options.signal,
  });
  if (res.status === 401 || res.status === 403) {
    throw new ConfigError(`${provider.label} rejected the key (HTTP ${res.status}). Check that you pasted the right key.`);
  }
  if (res.status >= 400) {
    throw new ConfigError(`${provider.label} answered HTTP ${res.status} for the model list. Check the URL (${provider.baseUrl}).`);
  }
  const data = Array.isArray(res.json?.data) ? res.json.data : Array.isArray(res.json?.models) ? res.json.models : [];
  /** @type {string[]} */
  const ids = [];
  for (const item of data) {
    const id = typeof item === 'string' ? item : (item?.id ?? item?.name);
    if (typeof id === 'string' && id) ids.push(id.replace(/^models\//, ''));
  }
  return [...new Set(ids)];
}

/**
 * Check that a provider is reachable and the key is accepted, without spending model quota.
 * @param {ProviderConfig} provider
 * @param {string | undefined} secret
 * @param {{ timeoutMs?: number, signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, models: string[], detail: string, latencyMs: number }>}
 */
export async function testProvider(provider, secret, options = {}) {
  const started = Date.now();
  try {
    const models = await discoverModels(provider, secret, options);
    const usable = provider.kind === 'freellmapi' ? models.filter((m) => !/^(auto|fusion)/.test(m)).length : models.length;
    const detail =
      usable === 0
        ? provider.kind === 'freellmapi'
          ? 'Connected, but no model is ready right now. Add provider keys in the FreeLLMAPI dashboard (Keys page) or wait for rate limits to reset.'
          : 'Connected, but the server lists no models.'
        : `Connected. ${usable} model${usable === 1 ? '' : 's'} available.`;
    return { ok: usable > 0, models, detail, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, models: [], detail: err instanceof Error ? err.message : String(err), latencyMs: Date.now() - started };
  }
}
