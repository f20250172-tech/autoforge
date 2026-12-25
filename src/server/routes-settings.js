// @ts-check
/**
 * Settings: the keys people may change from the dashboard, and what their values must look like. Also the secrets that
 * workflows refer to by name; their values go in but never come out.
 */
import { NotFoundError, ValidationError } from '../core/errors.js';
import { assertValid } from '../core/schema-validate.js';
import { LLM_ROLES } from '../core/schema.js';
import { assertPersonalSecretName, isPersonalSecret } from '../core/secrets.js';
import { DEFAULT_SETTINGS, getSetting } from '../core/settings.js';
import { strictObject } from './http.js';

/** @typedef {import('./server.js').RouteDeps} RouteDeps */
/** @typedef {import('./http.js').Router} Router */
/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {'server' | 'production' | 'builder.defaults' | 'safety' | 'research' | 'llm.defaults'} SettingKey */

/** @type {JsonSchema} */
const BOOLEAN = { type: 'boolean' };
/** @type {JsonSchema} */
const TIME = { type: 'string' }; // its form is checked below, with a message that does not show a pattern
/** @type {JsonSchema} */
const CAP = { type: ['integer', 'null'], minimum: 1 };

/** @param {number} minimum @param {number} [maximum] @returns {JsonSchema} */
const whole = (minimum, maximum) => ({ type: 'integer', minimum, ...(maximum === undefined ? {} : { maximum }) });
/** @param {JsonSchema} schema */
const perRole = (schema) => strictObject(Object.fromEntries(LLM_ROLES.map((role) => [role, schema])));

/**
 * Every property is optional: the value is merged over the defaults.
 * @type {Record<SettingKey, JsonSchema>}
 */
const SCHEMAS = {
  'server': strictObject({
    host: { type: 'string', minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9.:_-]+$' },
    port: whole(1, 65_535),
    allowedHosts: {
      type: 'array', maxItems: 50, items: { type: 'string', maxLength: 260, pattern: '^[A-Za-z0-9.:_\\[\\]-]+$' },
    },
  }),
  'production': strictObject({
    enabled: BOOLEAN,
    windows: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: strictObject({
        days: { type: 'array', minItems: 1, maxItems: 7, items: whole(0, 6) },
        start: TIME,
        end: TIME,
      }, ['days', 'start', 'end']),
    },
    concurrency: whole(1, 4),
  }),
  'builder.defaults': strictObject({
    gates: strictObject({ spec: BOOLEAN, plan: BOOLEAN, release: BOOLEAN }),
    maxRepairRounds: whole(0, 50),
    maxReviewRounds: whole(0, 20),
    maxFiles: whole(1, 500),
    research: { type: 'string', enum: ['auto', 'on', 'off'] },
  }),
  'safety': strictObject({
    // Commands are compared by base name, so a path would never match anything.
    allowedCommands: {
      type: 'array', maxItems: 200, items: { type: 'string', maxLength: 100, pattern: '^[^\\s/\\\\]+$' },
    },
    deniedPatterns: { type: 'array', maxItems: 200, items: { type: 'string', minLength: 1, maxLength: 500 } },
    allowNetworkInstall: BOOLEAN,
    commandTimeoutMs: whole(1_000, 24 * 3_600_000),
    maxOutputBytes: whole(1_000, 100_000_000),
  }),
  'research': strictObject({
    webEnabled: BOOLEAN,
    engines: {
      type: 'array',
      maxItems: 10,
      items: { type: 'string', enum: ['freellmapi', 'duckduckgo', 'searxng', 'brave', 'tavily'] },
    },
    searxngUrl: { type: ['string', 'null'], maxLength: 2_000 },
    allowLocal: BOOLEAN,
    maxPagesPerQuestion: whole(1, 50),
  }),
  'llm.defaults': strictObject({
    temperature: perRole({ type: 'number', minimum: 0, maximum: 2 }),
    maxTokens: perRole(whole(1, 1_000_000)),
    cacheEnabled: BOOLEAN,
    dailyCallCap: CAP,
    dailyTokenCap: CAP,
  }),
};
const KEYS = /** @type {SettingKey[]} */ (Object.keys(SCHEMAS));

const SECRET_SCHEMA = strictObject({ value: { type: 'string', minLength: 1, maxLength: 10_000 } }, ['value']);
const BODY_SCHEMA = strictObject({ value: { type: 'object' } }, ['value']);

/** @param {Router} router @param {RouteDeps} deps */
export function registerSettingsRoutes(router, { app }) {
  const { settings, secrets, llm } = app.services;

  router.add('GET', '/api/settings', () => ({
    settings: Object.fromEntries(KEYS.map((key) => [key, getSetting(settings, key)])),
    defaults: Object.fromEntries(KEYS.map((key) => [key, DEFAULT_SETTINGS[key]])),
  }));

  router.add('PUT', '/api/settings/:key', async ({ params, json }) => {
    const key = KEYS.find((candidate) => candidate === params.key);
    if (!key) throw new NotFoundError(`setting ${params.key}. The settings are ${KEYS.join(', ')}`);
    const { value } = await json(BODY_SCHEMA, 'setting');
    assertValid(SCHEMAS[key], value, `value for the setting "${key}"`);
    checkDetails(key, value);
    settings.set(key, value);
    if (key === 'llm.defaults') llm.reload();
    return { key, value: getSetting(settings, key) };
  });

  const listSecrets = () => ({ secrets: secrets.list().filter((secret) => isPersonalSecret(secret.name)) });
  router.add('GET', '/api/secrets', listSecrets);

  router.add('PUT', '/api/secrets/:name', async ({ params, json }) => {
    assertPersonalSecretName(params.name);
    const { value } = await json(SECRET_SCHEMA, 'secret');
    secrets.set(params.name, value);
    return listSecrets();
  });

  router.add('DELETE', '/api/secrets/:name', ({ params }) => {
    assertPersonalSecretName(params.name);
    if (!secrets.has(params.name)) throw new NotFoundError(`secret ${params.name}`);
    secrets.delete(params.name);
    return listSecrets();
  });
}

/** Checks a schema cannot express. @param {SettingKey} key @param {any} value */
function checkDetails(key, value) {
  if (key === 'production') {
    for (const [i, window] of (value.windows ?? []).entries()) {
      for (const field of ['start', 'end']) {
        if (/^([01]\d|2[0-3]):[0-5]\d$/.test(window[field])) continue;
        throw new ValidationError('Write the times of a production window as HH:MM, from 00:00 to 23:59.', [
          { path: `windows.${i}.${field}`, message: 'must be a time such as 09:30' },
        ]);
      }
    }
  }
  if (key === 'safety') {
    for (const [i, pattern] of (value.deniedPatterns ?? []).entries()) {
      try {
        new RegExp(pattern);
      } catch {
        throw new ValidationError(`"${pattern}" is not a valid pattern (regular expression).`, [
          { path: `deniedPatterns.${i}`, message: 'is not a valid regular expression' },
        ]);
      }
    }
  }
  if (key === 'research' && typeof value.searxngUrl === 'string') {
    const url = URL.canParse(value.searxngUrl) ? new URL(value.searxngUrl) : null;
    if (url?.protocol !== 'http:' && url?.protocol !== 'https:') {
      throw new ValidationError('The SearXNG address must start with http:// or https://.', [
        { path: 'searxngUrl', message: 'must be a web address' },
      ]);
    }
  }
}
