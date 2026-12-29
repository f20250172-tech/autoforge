// @ts-check
/** forge build, forge demo, forge blueprints */
import { ConfigError } from '../core/errors.js';
import { titleFrom } from '../server/title.js';
import { UsageError, didYouMean } from './args.js';
import { findDaemon } from './follow.js';
import { readJsonObject } from './human.js';
import { oneLine } from './output.js';
import { handleRun } from './outcome.js';

/** @typedef {import('./args.js').FlagSpecs} FlagSpecs */
/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */
/** @typedef {import('../types.js').BuildInput} BuildInput */

const MIN_REQUEST = 5;
const MAX_REQUEST = 20_000;
const DEMO_BLUEPRINT = 'support-site';
const DEMO_REQUEST = [
  'A website for "Willow & Wick", a small studio that makes scented candles and gift boxes.',
  'Every visitor is greeted by a customer-support chat that answers questions and can hand over to a person.',
  'The owner gets a WhatsApp notification for every new visitor, chat, enquiry and order, and customers get replies',
  'and progress updates on WhatsApp. Customers can follow the progress of their order on the website, and a customer',
  'database keeps every visitor, conversation, enquiry and order.',
].join(' ');

/** @type {FlagSpecs} */
const COMMON = {
  name: { type: 'string', value: 'name', help: 'name of the project' },
  gate: {
    type: 'string',
    list: true,
    choices: ['spec', 'plan', 'release'],
    value: 'steps',
    help: 'stop and ask for your approval after these steps',
  },
  config: {
    type: 'string',
    value: 'file.json',
    help: 'settings for the blueprint (business name, phone number, ...); they always win over generated ones',
  },
  wait: { type: 'boolean', negated: true, help: 'only queue the build and return immediately' },
  priority: { type: 'integer', value: 'n', help: 'higher numbers are built first (default 0)' },
  'outside-hours': { type: 'boolean', help: 'do not wait for the production hours' },
};

/** @type {FlagSpecs} */
const BUILD_FLAGS = {
  ...COMMON,
  mode: {
    type: 'string',
    choices: ['auto', 'blueprint', 'scratch'],
    value: 'mode',
    help: 'start from a tested template, from nothing, or let AutoForge decide (default)',
  },
  blueprint: { type: 'string', value: 'name', help: 'use this template; "forge blueprints" lists them' },
  kind: {
    type: 'string',
    choices: ['app', 'capability', 'workflow'],
    value: 'kind',
    help: 'what to build (default app)',
  },
  research: {
    type: 'string',
    choices: ['on', 'off', 'auto'],
    value: 'when',
    help: 'research the topic before building',
  },
};

/**
 * The limits of the build itself, checked before anything is queued.
 * @param {string} request @returns {string} trimmed
 */
export function checkRequest(request) {
  const text = request.trim();
  if (text.length < MIN_REQUEST) {
    throw new UsageError('The description is too short. Say in a sentence or two what to build and for whom.');
  }
  if (text.length > MAX_REQUEST) {
    throw new UsageError(`The description is too long (${text.length} characters, at most ${MAX_REQUEST}).`);
  }
  return text;
}

/**
 * @param {CommandContext} ctx @param {string} request
 * @returns {Promise<number>}
 */
async function build(ctx, request) {
  const { flags, out } = ctx;
  const text = checkRequest(request);
  if (flags.blueprint && flags.mode === 'scratch') {
    throw new UsageError('--blueprint and --mode scratch contradict each other. Use only one of them.');
  }
  if (flags.blueprint && flags.kind && flags.kind !== 'app') {
    throw new UsageError(
      `A blueprint always builds an app, so --kind ${flags.kind} cannot be combined with --blueprint.`,
    );
  }

  /** @type {BuildInput} */
  const input = { request: text };
  if (flags.name) input.name = flags.name;
  if (flags.blueprint) Object.assign(input, { mode: 'blueprint', blueprint: flags.blueprint });
  else if (flags.mode) input.mode = flags.mode;
  if (flags.kind) input.kind = flags.kind;
  if (flags.research) input.research = flags.research;
  if (flags.gate) input.gates = Object.fromEntries(flags.gate.map((/** @type {string} */ g) => [g, true]));
  if (flags.config) input.config = readJsonObject(ctx, `@${flags.config}`, '--config');

  out.info('Preparing...', 'dim');
  const app = await ctx.openApp({ capabilities: true });
  const { blueprints, engine, llm } = app.services;
  if (flags.blueprint && !blueprints.get(flags.blueprint)) {
    const names = blueprints.list().map((b) => b.manifest.name);
    throw new ConfigError(
      `There is no blueprint "${flags.blueprint}".${didYouMean(flags.blueprint, names)} Installed: `
        + `${names.join(', ') || 'none'}.`,
    );
  }
  if (!llm.status().configured) {
    out.warn(
      'No model provider is set up, so only a blueprint with its sample texts can be built. Add one with: '
        + ctx.cmd('setup'),
    );
  }
  if (!findDaemon(ctx)) engine.recoverOrphans();
  const run = engine.createRun({
    kind: 'build',
    title: flags.name ?? titleFrom(text),
    input,
    priority: flags.priority ?? 0,
    trigger: 'cli',
    ignoreWindow: flags['outside-hours'] === true,
  });
  return handleRun(ctx, app, run, flags.wait !== false);
}

/** @type {Command[]} */
export const buildCommands = [
  {
    name: 'build',
    summary: 'Build software from a description',
    details: 'Describe what you want in plain language. AutoForge writes a specification, plans, writes and tests '
      + 'the code, repairs it and reports what works.\n'
      + 'When AutoForge is already running (forge start), it does the work and this command shows the progress. '
      + 'Otherwise the work happens right here; Ctrl+C stops it without losing anything.',
    positionals: [{ name: 'request', required: false, rest: true }],
    flags: BUILD_FLAGS,
    examples: [
      'build "A small web app to track my reading list with notes and ratings"',
      'build "A website for my bakery with a chat for customers" --blueprint support-site --config bakery.json',
      'build "A tool that finds duplicate photos in a folder" --name photo-check --gate spec,plan',
      'build "Convert Markdown files to HTML" --kind capability --no-wait',
    ],
    async run(ctx) {
      if (ctx.args.request) return build(ctx, ctx.args.request);
      if (!ctx.canPrompt) throw new UsageError('Missing <request>: say what to build.');
      return build(ctx, await ctx.prompter().ask('What should be built?'));
    },
  },
  {
    name: 'demo',
    summary: 'Build the demonstration: a business website with support chat',
    details: 'Builds a complete website from the support-site blueprint: a support chat for every visitor, '
      + 'WhatsApp notifications and replies, order tracking and a customer database.',
    flags: COMMON,
    examples: ['demo', 'demo --name "My demo shop"', 'demo --config my-business.json'],
    async run(ctx) {
      ctx.out.info('This builds a website for an imaginary candle studio from a tested template. It will:', 'bold');
      ctx.out.info('  1. copy the template into a new project folder,');
      ctx.out.info('  2. let a model write the texts and settings (without a model, the sample texts stay),');
      ctx.out.info('  3. run all tests of the website and start it once to see that it answers,');
      ctx.out.info('  4. write a report about what works and what is left for you to do.');
      ctx.out.info('Nothing is sent or published. It usually takes a few minutes.');
      ctx.out.info('The code of this website is part of AutoForge: no model writes it here. To have AutoForge write');
      ctx.out.info(`software itself, in short steps that are each checked, use: ${ctx.cmd('build "<what you want>"')}`);
      ctx.out.info();
      ctx.flags.blueprint = DEMO_BLUEPRINT;
      ctx.flags.name ??= 'Willow and Wick';
      return build(ctx, DEMO_REQUEST);
    },
  },
  {
    name: 'blueprints',
    summary: 'List the tested templates builds can start from',
    examples: ['blueprints'],
    async run(ctx) {
      const { blueprints } = (await ctx.openApp({ capabilities: true })).services;
      const rows = blueprints.list().map(({ manifest, source }) => ({
        name: manifest.name,
        version: manifest.version,
        title: manifest.title,
        description: manifest.description,
        source,
      }));
      if (ctx.out.json({ blueprints: rows })) return 0;
      ctx.out.table(
        [
          { title: 'NAME', value: (b) => b.name, fixed: true },
          { title: 'VERSION', value: (b) => b.version, fixed: true },
          { title: 'TITLE', value: (b) => b.title },
        ],
        rows,
        'No blueprints are installed.',
      );
      if (rows[0]) ctx.out.info(`\nUse one with: ${ctx.cmd(`build "..." --blueprint ${rows[0].name}`)}`);
      return 0;
    },
  },
];
