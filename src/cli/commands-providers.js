// @ts-check
/** forge providers …, forge secrets … */
import { NotFoundError } from '../core/errors.js';
import { LLM_ROLES } from '../core/schema.js';
import { assertPersonalSecretName, isPersonalSecret } from '../core/secrets.js';
import { getSetting } from '../core/settings.js';
import { removeProviderRoutes } from '../llm/router.js';
import { UsageError, didYouMean } from './args.js';
import { warnRestart } from './outcome.js';
import {
  PROVIDER_FLAGS, addFromFlags, checkModels, printAdded, printChanges, printProbe, printRoutes, publicProvider, requireProvider,
  restingRoutes, storeTest,
} from './provider-setup.js';
import { askForProvider } from './setup.js';

/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('../types.js').Role} Role */

/** @type {Command[]} */
const secretCommands = [
  {
    name: 'secrets list',
    summary: 'List the stored secrets, such as those of webhooks',
    details: 'Values are never shown. The keys of model providers are listed by "providers list".',
    examples: ['secrets list'],
    async run(ctx) {
      const { secrets } = (await ctx.openApp()).services;
      const list = secrets.list().filter((secret) => isPersonalSecret(secret.name));
      if (ctx.out.json({ secrets: list })) return 0;
      ctx.out.table(
        [
          { title: 'SECRET', value: (s) => s.name, fixed: true },
          { title: 'VALUE', value: (s) => s.hint.replace(/^\W+/, '...') },
        ],
        list,
        `No secret is stored. Store one with: ${ctx.cmd('secrets set <name>')}`,
      );
      return 0;
    },
  },
  {
    name: 'secrets set',
    summary: 'Store a secret, for example for a webhook',
    details: 'You are asked for the value. It is never taken from the command line, because that is kept in the shell '
      + 'history. A webhook uses the secret when its "secretRef" is the name given here.',
    positionals: [{ name: 'name', required: true }],
    flags: {
      'value-env': { type: 'string', value: 'NAME', help: 'name of the environment variable that holds the value' },
    },
    examples: ['secrets set orders-hook', 'secrets set orders-hook --value-env HOOK_SECRET'],
    async run(ctx) {
      const name = ctx.args.name ?? '';
      assertPersonalSecretName(name);
      const variable = ctx.flags['value-env'];
      if (variable === undefined && !ctx.canPrompt) {
        throw new UsageError('Put the value into an environment variable and add: --value-env NAME');
      }
      const value = variable === undefined
        ? await ctx.prompter().secret('Value')
        : (Object.hasOwn(ctx.env, variable) ? ctx.env[variable]?.trim() : undefined);
      // The text is not repeated: somebody may have passed the value itself.
      if (!value) throw new UsageError('The value is empty. --value-env takes the NAME of a variable, not the value.');
      (await ctx.openApp()).services.secrets.set(name, value);
      if (!ctx.out.json({ ok: true, name })) ctx.out.print(`Stored the secret "${name}".`, 'green');
      return 0;
    },
  },
  {
    name: 'secrets remove',
    summary: 'Delete a stored secret',
    positionals: [{ name: 'name', required: true }],
    examples: ['secrets remove orders-hook'],
    async run(ctx) {
      const name = ctx.args.name ?? '';
      assertPersonalSecretName(name);
      const { secrets } = (await ctx.openApp()).services;
      if (!secrets.has(name)) {
        throw new NotFoundError(`secret "${name}". List them with: ${ctx.cmd('secrets list')}`);
      }
      secrets.delete(name);
      if (!ctx.out.json({ ok: true, name })) ctx.out.print(`Deleted the secret "${name}".`);
      return 0;
    },
  },
];

/** @type {Command[]} */
export const providerCommands = [
  {
    name: 'providers list',
    summary: 'List the model providers',
    examples: ['providers list'],
    async run(ctx) {
      const app = await ctx.openApp();
      const providers = app.providers.list().map((p) => publicProvider(app, p));
      if (ctx.out.json({ providers })) return 0;
      ctx.out.table(
        [
          { title: 'PROVIDER', value: (p) => p.id, fixed: true },
          { title: 'ON', value: (p) => (p.enabled ? 'yes' : 'no') },
          { title: 'KEY', value: (p) => (p.hasKey ? `saved (${p.keyHint.replace(/^\W+/, '...')})` : 'none') },
          { title: 'MODELS', value: (p) => p.options.models?.length ?? 'unknown' },
          { title: 'ADDRESS', value: (p) => p.baseUrl },
          { title: 'NAME', value: (p) => p.label },
        ],
        providers,
        `No provider is set up. Add one with: ${ctx.cmd('setup')}`,
      );
      return 0;
    },
  },
  {
    name: 'providers add',
    summary: 'Add a provider, or change its address or key',
    details: 'Without --preset you are asked. The key is never taken from the command line, because that is kept '
      + 'in the shell history.',
    flags: PROVIDER_FLAGS,
    examples: [
      'providers add',
      'providers add --preset groq --key-env GROQ_API_KEY',
      'providers add --preset custom --url http://localhost:8080/v1 --id llamacpp',
    ],
    async run(ctx) {
      if (!ctx.flags.preset && ctx.out.isJson) throw new UsageError('With --json, --preset is needed.');
      const app = await ctx.openApp();
      if (!ctx.flags.preset) {
        const added = await askForProvider(ctx, app);
        if (added) warnRestart(ctx, 'the provider');
        return added ? 0 : 1;
      }
      const added = await addFromFlags(ctx, app);
      warnRestart(ctx, 'the provider');
      if (ctx.out.json({ provider: publicProvider(app, added.provider), test: added.test })) {
        return added.test.ok ? 0 : 1;
      }
      return printAdded(ctx, added);
    },
  },
  {
    name: 'providers test',
    summary: 'Check that providers answer and accept their key, and try their models',
    details: 'Up to six models of each provider get one tiny request. A model that answers is used again at once; '
      + 'one that the provider does not offer, or that is not installed, rests and is asked again later. Models that '
      + 'you have chosen yourself stay as they are: a test adds, moves and removes none. Models are chosen only for a '
      + 'kind of work that has none at all, and again where AutoForge chose them. Every change is shown.',
    positionals: [{ name: 'id' }],
    examples: ['providers test', 'providers test freellmapi'],
    async run(ctx) {
      const app = await ctx.openApp();
      const providers = ctx.args.id ? [requireProvider(app, ctx.args.id)] : app.providers.list();
      /** @type {Array<{ id: string, routeChanges: import('./provider-setup.js').RouteChange[] } & import('./provider-setup.js').TestResult>} */
      const results = [];
      for (const provider of providers) {
        const result = await checkModels(ctx, app, provider);
        const routeChanges = storeTest(app, provider.id, result);
        results.push({ id: provider.id, ...result, routeChanges });
        ctx.out.print(
          `[${result.ok ? 'ok' : 'FAILED'}] ${provider.label}: ${result.detail}`,
          result.ok ? 'green' : 'red',
        );
        printProbe(ctx, result);
        printChanges(ctx, routeChanges);
      }
      ctx.out.json({ results });
      if (results.length === 0) ctx.out.print(`No provider is set up. Add one with: ${ctx.cmd('setup')}`);
      return results.length > 0 && results.every((r) => r.ok) ? 0 : 1;
    },
  },
  {
    name: 'providers remove',
    summary: 'Remove a provider together with its key',
    positionals: [{ name: 'id', required: true }],
    examples: ['providers remove groq'],
    async run(ctx) {
      const app = await ctx.openApp();
      const { id, label } = requireProvider(app, ctx.args.id ?? '');
      removeProviderRoutes(app.services.settings, id);
      app.providers.remove(id);
      app.services.llm.reload();
      if (!ctx.out.json({ ok: true })) ctx.out.print(`Removed ${label} and its key.`);
      if (!app.services.llm.status().configured) {
        ctx.out.warn(`No models are left to work with. Add a provider with: ${ctx.cmd('setup')}`);
      }
      warnRestart(ctx, 'this change');
      return 0;
    },
  },
  {
    name: 'providers routes',
    summary: 'Show which models are used for what',
    details: 'If the first model does not answer, the next one in the row is used.',
    examples: ['providers routes'],
    async run(ctx) {
      const app = await ctx.openApp();
      const routes = getSetting(app.services.settings, 'llm.routes');
      const resting = restingRoutes(ctx, app);
      const gone = resting.routes.filter((r) => r.state === 'gone').map(({ provider, model }) => ({ provider, model }));
      if (ctx.out.json({ routes, gone, resting: resting.routes })) return 0;
      printRoutes(ctx, routes);
      for (const { text } of resting.routes) ctx.out.print(text, 'yellow');
      if (resting.routes.length > 0) ctx.out.info(resting.fix);
      return 0;
    },
  },
  {
    name: 'providers set-route',
    summary: 'Choose the model for one kind of work',
    details: `Roles: ${LLM_ROLES.join(', ')}. The model becomes the first choice unless --position says otherwise; `
      + 'the others stay as a fallback.',
    positionals: [
      { name: 'role', required: true },
      { name: 'provider', required: true },
      { name: 'model', required: true },
    ],
    flags: {
      position: { type: 'integer', min: 1, value: 'n', help: 'place in the order (default 1, the first choice)' },
    },
    examples: [
      'providers set-route code freellmapi auto:smart',
      'providers set-route fast groq llama-3.1-8b-instant --position 2',
    ],
    async run(ctx) {
      const role = /** @type {Role} */ (ctx.args.role);
      if (!LLM_ROLES.includes(role)) {
        throw new UsageError(
          `Unknown role "${String(role).slice(0, 40)}".${didYouMean(role, LLM_ROLES)} Use one of: `
            + `${LLM_ROLES.join(', ')}.`,
        );
      }
      const app = await ctx.openApp();
      const provider = requireProvider(app, ctx.args.provider ?? '');
      const model = (ctx.args.model ?? '').trim();
      const known = provider.options.models ?? [];
      if (known.length > 0 && !known.includes(model) && !/^auto(:|$)/.test(model)) {
        ctx.out.warn(
          `${provider.label} did not list a model "${model}" at the last test.${didYouMean(model, known)} It is `
            + 'used anyway.',
        );
      }
      const { settings, llm } = app.services;
      const routes = getSetting(settings, 'llm.routes');
      const current = (Array.isArray(routes[role]) ? routes[role] : []);
      const same = current.find((r) => r.provider === provider.id && r.model === model);
      const others = current.filter((r) => r !== same);
      others.splice((ctx.flags.position ?? 1) - 1, 0, same ?? { provider: provider.id, model });
      const next = { ...routes, [role]: others };
      settings.set('llm.routes', next);
      llm.reload();
      if (!ctx.out.json({ routes: next })) printRoutes(ctx, next);
      warnRestart(ctx, 'the new order');
      return 0;
    },
  },
  ...secretCommands,
];
