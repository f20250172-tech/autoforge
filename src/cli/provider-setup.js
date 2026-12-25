// @ts-check
/** Adding and testing model providers; shared by `forge setup` and `forge providers`. */
import { ConfigError } from '../core/errors.js';
import { LLM_ROLES } from '../core/schema.js';
import { maskSecret } from '../core/util.js';
import { PROVIDER_PRESETS, defaultRoutesFor, getPreset, normalizeBaseUrl, testProvider } from '../llm/providers.js';
import { mergeRoutes } from '../llm/router.js';
import { UsageError } from './args.js';
import { oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').ProviderConfig} ProviderConfig */
/** @typedef {import('../types.js').RoutesByRole} RoutesByRole */
/** @typedef {import('./context.js').CommandContext} CommandContext */
/** @typedef {Awaited<ReturnType<typeof testProvider>>} TestResult */

/** What the roles in the routes are used for. @type {Record<import('../types.js').Role, string>} */
export const ROLE_TEXT = {
  plan: 'specifications and plans',
  code: 'writing code',
  review: 'checking code',
  fast: 'small, quick tasks',
  chat: 'answers',
};

/** @type {import('./args.js').FlagSpecs} */
export const PROVIDER_FLAGS = {
  preset: {
    type: 'string',
    choices: PROVIDER_PRESETS.map((p) => p.id),
    value: 'name',
    help: 'which provider; without it you are asked',
  },
  url: { type: 'string', value: 'url', help: 'address of the provider, if it is not the usual one' },
  'key-env': { type: 'string', value: 'NAME', help: 'name of the environment variable that holds the key' },
  id: { type: 'string', value: 'id', help: 'own short name, to use the same kind of provider twice' },
  label: { type: 'string', value: 'text', help: 'name shown in lists' },
};

/**
 * @param {CommandContext} ctx @param {import('../llm/providers.js').ProviderPreset} preset
 * @returns {string | undefined}
 */
function keyFromEnvironment(ctx, preset) {
  const name = ctx.flags['key-env'];
  if (name === undefined) {
    if (!preset.needsKey) return undefined;
    throw new UsageError(
      `${preset.label} needs a key (get one at ${preset.keyUrl}). Put it into an environment variable, such as `
        + 'FORGE_KEY, '
        + 'and add: --key-env FORGE_KEY. Or run the setup without options and type the key there.',
    );
  }
  const value = Object.hasOwn(ctx.env, name) ? ctx.env[name]?.trim() : undefined;
  if (value) return value;
  // Somebody may have passed the key itself, so the text is only repeated when it is clearly a variable name.
  const shown = /^[A-Z][A-Z0-9_]{0,40}$/.test(name)
    ? `The environment variable ${name}`
    : 'The environment variable named with --key-env';
  throw new UsageError(`${shown} is not set or empty. --key-env takes the NAME of a variable, not the key itself.`);
}

/**
 * People copy the address of a local server from the browser, where the `/v1` of its API is missing.
 * @param {import('../llm/providers.js').ProviderPreset} preset @param {string} text
 * @returns {string}
 */
export function completeUrl(preset, text) {
  const url = normalizeBaseUrl(text);
  return preset.baseUrl.endsWith('/v1') && new URL(url).pathname === '/' ? `${url}/v1` : url;
}

/**
 * Test a provider; the key is removed from the result, whatever the server answered.
 * @param {CommandContext} ctx @param {App} app @param {ProviderConfig} provider
 * @returns {Promise<TestResult>}
 */
export async function checkProvider(ctx, app, provider) {
  const secret = app.providers.secretOf(provider);
  const result = await testProvider(provider, secret, { signal: ctx.interruptible() });
  ctx.interruptible().throwIfAborted();
  if (!secret) return result;
  const detail = result.detail.replaceAll(secret, maskSecret(secret)).replaceAll(
    encodeURIComponent(secret),
    maskSecret(secret),
  );
  return { ...result, detail };
}

/**
 * Store what a test found, and use the provider for every kind of work.
 * @param {App} app @param {string} id @param {string[]} models
 */
export function activateProvider(app, id, models) {
  if (models.length > 0) app.providers.setModels(id, models);
  const provider = app.providers.get(id);
  if (provider) mergeRoutes(app.services.settings, defaultRoutesFor(provider));
  app.services.llm.reload();
}

/**
 * Add a provider as given by the flags, without asking anything.
 * @param {CommandContext} ctx @param {App} app
 * @returns {Promise<{ provider: ProviderConfig, test: TestResult }>}
 */
export async function addFromFlags(ctx, app) {
  const { flags } = ctx;
  const preset = getPreset(flags.preset);
  if (!preset) {
    throw new UsageError(`--preset is missing. Use one of: ${PROVIDER_PRESETS.map((p) => p.id).join(', ')}.`);
  }
  if (!preset.baseUrl && !flags.url && !app.providers.get(flags.id ?? preset.id)) {
    throw new UsageError(`"${preset.id}" needs the address of the server: --url http://...`);
  }
  const apiKey = keyFromEnvironment(ctx, preset);
  const saved = app.providers.save({
    preset: preset.id,
    ...(flags.id ? { id: flags.id } : {}),
    ...(flags.label ? { label: flags.label } : {}),
    ...(flags.url ? { baseUrl: completeUrl(preset, flags.url) } : {}),
    ...(apiKey ? { apiKey } : {}),
    enabled: true,
  });
  const test = await checkProvider(ctx, app, saved);
  activateProvider(app, saved.id, test.models);
  return { provider: app.providers.get(saved.id) ?? saved, test };
}

/** A provider without anything secret, for JSON output. @param {App} app @param {ProviderConfig} provider */
export function publicProvider(app, provider) {
  const { secretName, ...rest } = provider;
  const keyHint = secretName ? app.services.secrets.hint(secretName) ?? '' : '';
  return { ...rest, hasKey: keyHint !== '', keyHint };
}

/**
 * @param {CommandContext} ctx @param {{ provider: ProviderConfig, test: TestResult }} added @returns {number} exit code
 */
export function printAdded(ctx, { provider, test }) {
  const { out } = ctx;
  out.print(`Saved ${provider.label} (${provider.baseUrl}).`);
  out.print(test.ok ? test.detail : `The test did not succeed: ${test.detail}`, test.ok ? 'green' : 'yellow');
  if (!test.ok) out.info(`Test it again with: ${ctx.cmd(`providers test ${provider.id}`)}`);
  return test.ok ? 0 : 1;
}

/** @param {CommandContext} ctx @param {RoutesByRole} routes */
export function printRoutes(ctx, routes) {
  ctx.out.table(
    [
      { title: 'ROLE', value: (r) => r.role, fixed: true },
      { title: 'USED FOR', value: (r) => r.purpose },
      { title: 'MODELS, FIRST CHOICE FIRST', value: (r) => r.models, fixed: true },
    ],
    LLM_ROLES.map((role) => ({
      role,
      purpose: ROLE_TEXT[role],
      models: (routes[role] ?? [])
        .map((r, i) => `${i + 1}. ${oneLine(r.provider)} / ${oneLine(r.model)}`)
        .join(', ') || 'none',
    })),
  );
}

/**
 * Put a provider back the way it was before a failed attempt to change it.
 * @param {App} app @param {string} id @param {ProviderConfig | undefined} previous @param {string | undefined} secret
 */
export function restoreProvider(app, id, previous, secret) {
  if (!previous) {
    if (app.providers.get(id)) app.providers.remove(id);
    return;
  }
  app.providers.save({
    id, kind: previous.kind, label: previous.label, baseUrl: previous.baseUrl, options: previous.options,
    enabled: previous.enabled, apiKey: secret ?? '',
  });
}

/** @param {App} app @param {string} id @returns {ProviderConfig} */
export function requireProvider(app, id) {
  const provider = app.providers.get(id);
  if (provider) return provider;
  const ids = app.providers.list().map((p) => p.id);
  throw new ConfigError(
    `There is no provider "${oneLine(id).slice(0, 40)}". `
      + `${ids.length > 0 ? `Known: ${ids.join(', ')}.` : 'None is set up yet.'}`,
  );
}
