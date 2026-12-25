// @ts-check
/** Adding and testing model providers; shared by `forge setup` and `forge providers`. */
import { ConfigError } from '../core/errors.js';
import { LLM_ROLES } from '../core/schema.js';
import { getSetting } from '../core/settings.js';
import { applyProbe, testWithModels } from '../llm/probe.js';
import { PROVIDER_PRESETS, getPreset, normalizeBaseUrl, testProvider } from '../llm/providers.js';
import { UsageError } from './args.js';
import { oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').ProviderConfig} ProviderConfig */
/** @typedef {import('../types.js').RoutesByRole} RoutesByRole */
/** @typedef {import('./context.js').CommandContext} CommandContext */
/** @typedef {import('../llm/probe.js').ProviderTest} TestResult */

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
 * Test the connection to a provider, without using up any of its allowance. The result never contains its key.
 * @param {CommandContext} ctx @param {App} app @param {ProviderConfig} provider
 */
export async function checkProvider(ctx, app, provider) {
  const result = await testProvider(provider, app.providers.secretOf(provider), { signal: ctx.interruptible() });
  ctx.interruptible().throwIfAborted();
  return result;
}

/**
 * Test a provider and try the models that would be used. The result never contains its key.
 * @param {CommandContext} ctx @param {App} app @param {ProviderConfig} provider
 * @returns {Promise<TestResult>}
 */
export async function checkModels(ctx, app, provider) {
  const secret = app.providers.secretOf(provider);
  const result = await testWithModels(app.services, provider, secret, { signal: ctx.interruptible() });
  ctx.interruptible().throwIfAborted();
  return result;
}

/** A change that a test has made to the routes. @typedef {{ role: import('../types.js').Role, before: string[], after: string[] }} RouteChange */

/**
 * Store what a test of a provider that is in use found. A test is a check: it chooses models only for kinds of work
 * that have none at all, and brings the chains that AutoForge chose itself in line with the result. A test that failed
 * says nothing about which models are good.
 * @param {App} app @param {string} id @param {TestResult} test @returns {RouteChange[]} what was changed
 */
export function storeTest(app, id, test) {
  const { settings, llm } = app.services;
  const before = getSetting(settings, 'llm.routes');
  if (test.ok && app.providers.get(id)?.enabled) activateProvider(app, id, test, 'empty roles');
  else if (test.models.length > 0) app.providers.setModels(id, test.models);
  llm.reload();
  const after = getSetting(settings, 'llm.routes');
  const names = (/** @type {import('../types.js').Route[] | undefined} */ list) => (list ?? []).map((r) => `${r.provider} / ${r.model}`);
  return LLM_ROLES.map((role) => ({ role, before: names(before[role]), after: names(after[role]) }))
    .filter((change) => change.before.join('\n') !== change.after.join('\n'));
}

/** One line for every kind of work whose models a test has changed. @param {CommandContext} ctx @param {RouteChange[]} changes */
export function printChanges(ctx, changes) {
  const chain = (/** @type {string[]} */ list) => list.map(oneLine).join(', ') || 'none';
  for (const { role, before, after } of changes) {
    ctx.out.print(`  Changed the models for ${ROLE_TEXT[role]} (${role}): ${chain(after)}. Before: ${chain(before)}.`, 'yellow');
  }
}

/**
 * Store what a test found, and use the provider: for every kind of work when a person adds it.
 * @param {App} app @param {string} id @param {TestResult} test
 * @param {'every role' | 'empty roles'} [fill] where to add it when a kind of work does not use it yet
 */
export function activateProvider(app, id, { models, probe }, fill = 'every role') {
  const before = app.providers.get(id);
  if (models.length > 0) app.providers.setModels(id, models);
  const provider = app.providers.get(id);
  if (provider) applyProbe(app.services.settings, before, provider, probe, { fill });
  app.services.llm.reload();
}

/** One line for every model that was tried. @param {CommandContext} ctx @param {TestResult} test */
export function printProbe(ctx, { ok, probe }) {
  if (!probe) return;
  for (const { state, text } of probe.models) {
    ctx.out.print(`  ${oneLine(text)}`, state === 'answers' ? 'green' : 'yellow');
  }
  if (ok && probe.summary) ctx.out.print(probe.summary, 'yellow');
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
  const test = await checkModels(ctx, app, saved);
  activateProvider(app, saved.id, test);
  return { provider: app.providers.get(saved.id) ?? saved, test };
}

/** A provider without anything secret, for JSON output: header values read `••••`. @param {App} app @param {ProviderConfig} provider */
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
  printProbe(ctx, test);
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

/** @typedef {import('../llm/route-state.js').RouteNote} RouteNote */

/**
 * Models that are not used at the moment, each once, with the reason and what can be done about it.
 * @param {CommandContext} ctx @param {App} app
 */
export function restingRoutes(ctx, app) {
  /** @type {Map<string, { provider: string, model: string, state: RouteNote['state'], until: number | null, text: string }>} */
  const found = new Map();
  const routes = /** @type {Array<import('../types.js').RouteStatus & { note?: RouteNote }>} */ (app.services.llm.status().routes);
  for (const { provider, model, note, lastError } of routes) {
    if (!note) continue;
    const reason = lastError ? ` (${oneLine(lastError).slice(0, 300)})` : '';
    const text = `${oneLine(provider)} / ${oneLine(model)}: ${note.text}${reason}`;
    found.set(`${provider}|${model}`, { provider, model, state: note.state, until: note.until, text });
  }
  const fix = `They stay in the list and are used again as soon as they answer. Ask them now: ${ctx.cmd('providers test')}. `
    + `Choose another first model: ${ctx.cmd('providers set-route')}`;
  return { routes: [...found.values()], fix };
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
