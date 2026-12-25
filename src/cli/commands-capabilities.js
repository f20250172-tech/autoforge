// @ts-check
/** forge cap …, forge tools */
import path from 'node:path';
import { NotFoundError, ValidationError } from '../core/errors.js';
import { didYouMean } from './args.js';
import { warnRestart } from './outcome.js';
import { SWITCHED_OFF_CHECK } from '../capabilities/workflows.js';
import { oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').CapabilityRecord} CapabilityRecord */
/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/** @type {import('./args.js').PositionalSpec[]} */
const NAME = [{ name: 'name', required: true }];

/** @param {CommandContext} ctx @param {App} app @returns {CapabilityRecord} */
function requireCapability(ctx, app) {
  const name = ctx.args.name ?? '';
  const record = app.services.capabilities.get(name);
  if (record) return record;
  const names = [...new Set(app.services.capabilities.list().map((c) => c.name))];
  throw new NotFoundError(
    `capability "${oneLine(name).slice(0, 60)}".${didYouMean(name, names)} List them with: ${ctx.cmd('cap list')}`,
  );
}

/** @param {CommandContext} ctx @param {CapabilityRecord['validation']} validation */
function printChecks(ctx, validation) {
  for (const check of validation.checks) ctx.out.info(`  [${check.ok ? 'ok' : 'FAILED'}] ${oneLine(check.name)}`);
}

/**
 * What did not become as it was: workflows that stay off, and own changes to them that are not kept.
 * @param {CommandContext} ctx @param {CapabilityRecord | undefined} record
 */
function warnAboutWorkflows(ctx, record) {
  const check = record?.validation.checks.find(({ name }) => name === SWITCHED_OFF_CHECK);
  if (check) ctx.out.warn(check.detail);
}

/**
 * @param {string} word @param {string} summary
 * @param {(app: App, name: string) => unknown} act
 * @param {(name: string, record: CapabilityRecord | undefined) => string} describe
 * @returns {Command}
 */
function capabilityAction(word, summary, act, describe) {
  return {
    name: `cap ${word}`,
    summary,
    positionals: NAME,
    examples: [`cap ${word} site-checker`],
    async run(ctx) {
      const app = await ctx.openApp({ capabilities: true });
      const before = requireCapability(ctx, app);
      const { name } = before;
      await act(app, name);
      const record = app.services.capabilities.get(name);
      if (!ctx.out.json({ capability: record ?? null })) ctx.out.print(describe(name, record));
      if (record?.status === 'active' && (before.status !== 'active' || before.version !== record.version)) {
        warnAboutWorkflows(ctx, record);
      }
      warnRestart(ctx, 'this change');
      return 0;
    },
  };
}

/** @type {Command[]} */
export const capabilityCommands = [
  {
    name: 'cap list',
    summary: 'List the installed capabilities',
    examples: ['cap list'],
    async run(ctx) {
      const { capabilities } = (await ctx.openApp({ capabilities: true })).services;
      const list = capabilities.list();
      if (ctx.out.json({ capabilities: list })) return 0;
      const states = { active: 'on', disabled: 'off', superseded: 'older version', failed: 'NOT WORKING' };
      ctx.out.table(
        [
          { title: 'CAPABILITY', value: (c) => c.name, fixed: true },
          { title: 'VERSION', value: (c) => c.version, fixed: true },
          { title: 'STATE', value: (c) => states[/** @type {keyof typeof states} */ (c.status)] },
          { title: 'KIND', value: (c) => c.kind },
          { title: 'DESCRIPTION', value: (c) => c.manifest.description },
        ],
        list,
        'No capabilities are installed.',
      );
      return 0;
    },
  },
  {
    name: 'cap install',
    summary: 'Check and install a capability from a folder',
    details: 'The folder must contain a capability.json. Its tests run first, with your permissions, so install '
      + 'only what you trust. A capability with the same name from somewhere else is not replaced without --replace; '
      + '"cap rollback" brings the replaced one back.',
    positionals: [{ name: 'dir', required: true }],
    flags: {
      replace: { type: 'boolean', help: 'replace a capability with the same name that came from somewhere else' },
    },
    examples: ['cap install ./my-capability', 'cap install ./my-capability --replace'],
    async run(ctx) {
      const app = await ctx.openApp({ capabilities: true });
      ctx.out.info('Checking the capability...');
      const dir = path.resolve(ctx.cwd, ctx.args.dir ?? '');
      // The folder of a built project stays that project's, so that its next build can update the capability.
      const project = app.services.projects.list().find((p) => path.resolve(p.dir) === dir);
      let capability;
      try {
        capability = await app.services.capabilities.installFromDir(dir, {
          signal: ctx.interruptible(),
          origin: project ? { projectId: project.id } : {},
          replace: ctx.flags.replace === true,
        });
      } catch (err) {
        const report = err instanceof ValidationError ? /** @type {any} */ (err.details.report) : undefined;
        if (report) printChecks(ctx, report);
        throw err;
      }
      if (!ctx.out.json({ capability })) {
        printChecks(ctx, capability.validation);
        ctx.out.print(`Installed ${capability.name} ${capability.version}.`, 'green');
        warnAboutWorkflows(ctx, capability);
      }
      warnRestart(ctx, 'it');
      return 0;
    },
  },
  capabilityAction(
    'enable',
    'Switch a capability on',
    (app, name) => app.services.capabilities.enable(name),
    (name) => `"${name}" is switched on.`,
  ),
  capabilityAction(
    'disable',
    'Switch a capability off',
    (app, name) => app.services.capabilities.disable(name),
    (name) => `"${name}" is switched off.`,
  ),
  capabilityAction(
    'rollback',
    'Go back to the version that was in use before, with its workflows on or off as they were',
    (app, name) => app.services.capabilities.rollback(name),
    (name, record) => `"${name}" is back at version ${record?.version}.`,
  ),
  capabilityAction(
    'remove',
    'Uninstall a capability',
    (app, name) => app.services.capabilities.remove(name),
    (name) => `Removed "${name}".`,
  ),
  {
    name: 'tools',
    summary: 'List the tools that workflows and agents can use',
    examples: ['tools'],
    async run(ctx) {
      const tools = (await ctx.openApp({ capabilities: true })).services.tools.list()
        .map(({ name, description, risk, source, inputSchema }) => ({ name, description, risk, source, inputSchema }));
      if (ctx.out.json({ tools })) return 0;
      ctx.out.table(
        [
          { title: 'TOOL', value: (t) => t.name, fixed: true },
          {
            title: 'DOES',
            value: (t) => ({
              safe: 'reads',
              write: 'writes files',
              exec: 'runs programs',
              network: 'uses the internet',
            })[/** @type {'safe'} */ (t.risk)],
          },
          { title: 'DESCRIPTION', value: (t) => t.description },
        ],
        tools,
      );
      return 0;
    },
  },
];
