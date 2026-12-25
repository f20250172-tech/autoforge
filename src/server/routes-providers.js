// @ts-check
/**
 * LLM providers and the routes that say which model serves which role. API keys go in but never come out.
 */
import { NotFoundError, ValidationError } from '../core/errors.js';
import { LLM_ROLES } from '../core/schema.js';
import { getSetting } from '../core/settings.js';
import { slugify } from '../core/util.js';
import { applyProbe, testWithModels } from '../llm/probe.js';
import { PROVIDER_PRESETS } from '../llm/providers.js';
import { removeProviderRoutes } from '../llm/router.js';
import { strictObject } from './http.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').ProviderConfig} ProviderConfig */
/** @typedef {import('../types.js').ProviderOptions} ProviderOptions */

/** @type {JsonSchema} */
const TEXT = { type: 'string', minLength: 1, maxLength: 300 };
/** @type {JsonSchema} */
const LIMIT = { type: 'integer', minimum: 1 };
/** @type {JsonSchema} */
const TIMEOUT = { type: 'integer', minimum: 1_000, maximum: 24 * 3_600_000 };

const PROVIDER_SCHEMA = strictObject({
  preset: TEXT,
  id: TEXT,
  label: TEXT,
  baseUrl: { type: 'string', maxLength: 2_000 },
  apiKey: { type: 'string', maxLength: 10_000 },
  enabled: { type: 'boolean' },
  options: strictObject({
    headers: { type: 'object', additionalProperties: { type: 'string' } },
    auth: { type: 'string', enum: ['bearer', 'url-token', 'none'] },
    limits: strictObject({ rpm: LIMIT, rpd: LIMIT, tpm: LIMIT, tpd: LIMIT, concurrency: LIMIT }),
    stream: { type: 'boolean' },
    timeoutMs: TIMEOUT,
    idleTimeoutMs: TIMEOUT,
    jsonMode: { type: 'boolean' },
    extraBody: { type: 'object' },
    models: { type: 'array', items: TEXT },
    modelsFetchedAt: { type: 'integer' },
  }),
});

const ROUTES_SCHEMA = strictObject({
  routes: strictObject(
    Object.fromEntries(LLM_ROLES.map((role) => [role, {
      type: 'array',
      maxItems: 50,
      items: strictObject({
        provider: TEXT,
        model: TEXT,
        temperature: { type: 'number', minimum: 0, maximum: 2 },
        maxTokens: { type: 'integer', minimum: 1 },
      }, ['provider', 'model']),
    }])),
    [...LLM_ROLES],
  ),
}, ['routes']);

/** @param {Router} router @param {RouteDeps} deps */
export function registerProviderRoutes(router, { app }) {
  const { providers, services } = app;
  const { secrets, settings, llm } = services;

  router.add('GET', '/api/providers', () => ({
    providers: providers.list().map(toView),
    presets: PROVIDER_PRESETS,
    routes: getSetting(settings, 'llm.routes'),
  }));

  router.add('POST', '/api/providers', async ({ json, stopSignal }) => {
    const input = await json(PROVIDER_SCHEMA, 'provider');
    if (input.apiKey !== undefined) input.apiKey = checkKey(input.apiKey);
    if (input.baseUrl !== undefined) checkBaseUrl(input.baseUrl);
    // Every custom server would otherwise get the id "custom", and the second one would replace the first.
    if (input.preset === 'custom' && !input.id && input.label) input.id = slugify(input.label, { fallback: 'custom' });
    const saved = providers.save(input);
    llm.reload(); // even when the test below fails, the new address and key apply
    const test = await runTest(saved, stopSignal);
    const provider = providers.get(saved.id);
    if (!provider) throw new NotFoundError(`provider ${saved.id}`); // deleted during the test
    return { provider: toView(provider), test };
  });

  router.add('POST', '/api/providers/:id/test', async ({ params, stopSignal }) => {
    return runTest(need(params.id), stopSignal);
  });

  router.add('DELETE', '/api/providers/:id', ({ params }) => {
    providers.remove(params.id);
    removeProviderRoutes(settings, params.id);
    llm.reload();
    return { ok: true };
  });

  router.add('PUT', '/api/routes', async ({ json }) => {
    const { routes } = await json(ROUTES_SCHEMA, 'list of models');
    const known = new Set(providers.list().map((provider) => provider.id));
    const errors = LLM_ROLES.flatMap((role) => routes[role].flatMap(
      (/** @type {{ provider: string }} */ { provider }, /** @type {number} */ i) => (known.has(provider)
        ? [] : [{ path: `routes.${role}.${i}.provider`, message: `there is no provider "${provider}"` }]),
    ));
    if (errors.length > 0) {
      throw new ValidationError(`Add the provider before using it: ${errors[0].message} (${errors[0].path}).`, errors);
    }
    settings.set('llm.routes', routes);
    llm.reload();
    return { routes: getSetting(settings, 'llm.routes') };
  });

  /** @param {string} id @returns {ProviderConfig} */
  function need(id) {
    const provider = providers.get(id);
    if (!provider) throw new NotFoundError(`provider ${id}`);
    return provider;
  }

  /**
   * Test the connection and the models that would be used, remember what was found, and use the provider for roles
   * that have no model yet. Roles for which the person has chosen models keep them, apart from models that are gone.
   * @param {ProviderConfig} tested @param {AbortSignal} signal
   */
  async function runTest(tested, signal) {
    const secret = providers.secretOf(tested);
    const { ok, detail, models, latencyMs, probe } = await testWithModels(services, tested, secret, { signal });
    const before = providers.get(tested.id);
    if (before && models.length > 0) providers.setModels(tested.id, models);
    const provider = providers.get(tested.id);
    if (provider?.enabled) applyProbe(settings, before, provider, probe, { fill: 'empty roles' });
    llm.reload();
    return { ok, detail, models, latencyMs, probe };
  }

  /** @param {ProviderConfig} provider */
  function toView(provider) {
    const { secretName } = provider;
    return {
      ...provider, // the values of custom headers are hidden already
      hasKey: secretName !== null && secrets.has(secretName),
      keyHint: (secretName && secrets.hint(secretName)) || '',
    };
  }
}

/**
 * Such a key could not even be sent. The message must not repeat it.
 * @param {string} apiKey @returns {string} '' removes the stored key
 */
function checkKey(apiKey) {
  const key = apiKey.trim();
  if (/^[\x21-\x7e]*$/.test(key)) return key;
  throw new ValidationError(
    'The API key contains spaces, line breaks or special characters. Copy it again, without any text around it.',
    [{ path: 'apiKey', message: 'contains characters that no key has' }],
  );
}

/** Keys inside the address would be shown in the dashboard and in messages. @param {string} baseUrl */
function checkBaseUrl(baseUrl) {
  if (!URL.canParse(baseUrl.trim())) return; // providers.save explains what is wrong
  const { username, password, search, hash } = new URL(baseUrl.trim());
  if (username || password || search || hash) {
    throw new ValidationError(
      'The provider address must not contain a user name, a password or anything after "?" or "#". '
        + 'Enter the key in the API key field.',
      [{ path: 'baseUrl', message: 'must be a plain address' }],
    );
  }
}
