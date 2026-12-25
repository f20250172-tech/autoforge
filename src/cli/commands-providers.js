// @ts-check
/** forge providers … */
import { LLM_ROLES } from '../core/schema.js';
import { getSetting } from '../core/settings.js';
import { removeProviderRoutes } from '../llm/router.js';
import { UsageError, didYouMean } from './args.js';
import { warnRestart } from './outcome.js';
import {
  PROVIDER_FLAGS, activateProvider, addFromFlags, checkProvider, printAdded, printRoutes, publicProvider,
  requireProvider,
} from './provider-setup.js';
import { askForProvider } from './setup.js';

/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('../types.js').Role} Role */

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
    summary: 'Check that providers answer and accept their key',
    positionals: [{ name: 'id' }],
    examples: ['providers test', 'providers test freellmapi'],
    async run(ctx) {
      const app = await ctx.openApp();
      const providers = ctx.args.id ? [requireProvider(app, ctx.args.id)] : app.providers.list();
      /** @type {Array<{ id: string, ok: boolean, detail: string, models: string[], latencyMs: number }>} */
      const results = [];
      for (const provider of providers) {
        const result = await checkProvider(ctx, app, provider);
        if (result.ok) activateProvider(app, provider.id, result.models);
        results.push({ id: provider.id, ...result });
        ctx.out.print(
          `[${result.ok ? 'ok' : 'FAILED'}] ${provider.label}: ${result.detail}`,
          result.ok ? 'green' : 'red',
        );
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
      const routes = getSetting((await ctx.openApp()).services.settings, 'llm.routes');
      if (!ctx.out.json({ routes })) printRoutes(ctx, routes);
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
];
