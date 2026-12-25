// @ts-check
/** forge workflow … */
import { ConflictError, NotFoundError } from '../core/errors.js';
import { generateWorkflow } from '../workflows/generate.js';
import { didYouMean } from './args.js';
import { findDaemon } from './follow.js';
import { readJsonObject } from './human.js';
import { handleRun } from './outcome.js';
import { formatTime, oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').WorkflowDefinition} WorkflowDefinition */
/** @typedef {import('../types.js').WorkflowRecord} WorkflowRecord */
/** @typedef {import('../types.js').WorkflowStep} WorkflowStep */
/** @typedef {import('../types.js').WorkflowTrigger} WorkflowTrigger */
/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/** @type {import('./args.js').PositionalSpec[]} */
const WORKFLOW = [{ name: 'id', required: true }];

/** @param {CommandContext} ctx @param {App} app @returns {WorkflowRecord} */
function requireWorkflow(ctx, app) {
  const id = ctx.args.id ?? '';
  const workflow = app.services.workflows.get(id);
  if (workflow) return workflow;
  const ids = app.services.workflows.list().map((w) => w.id);
  throw new NotFoundError(
    `workflow "${oneLine(id).slice(0, 60)}".${didYouMean(id, ids)} List them with: ${ctx.cmd('workflow list')}`,
  );
}

/** @param {WorkflowTrigger} trigger */
function describeTrigger(trigger) {
  if (trigger.type === 'schedule') return `schedule (${trigger.cron})`;
  if (trigger.type === 'webhook') return `web request (${trigger.path})`;
  return trigger.type === 'event' ? `event (${trigger.event})` : 'by hand';
}

/** @param {WorkflowDefinition} definition */
const startsByItself = (definition) => (definition.triggers ?? []).some((t) => t.type !== 'manual');

/** @param {CommandContext} ctx @param {WorkflowStep[]} steps @param {string} indent */
function printSteps(ctx, steps, indent) {
  for (const step of steps) {
    const title = step.name ?? (step.type === 'human' ? step.title : '');
    ctx.out.print(
      `${indent}- ${step.id} [${step.type === 'human' ? 'you' : step.type}]${title ? `: ${oneLine(title)}` : ''}`,
    );
    if (step.type === 'foreach') printSteps(ctx, step.steps, `${indent}    `);
    if (step.type === 'branch') {
      printSteps(ctx, step.then, `${indent}    `);
      if (step.else?.length) {
        ctx.out.print(`${indent}  otherwise:`);
        printSteps(ctx, step.else, `${indent}    `);
      }
    }
  }
}

/** @param {CommandContext} ctx @param {WorkflowDefinition} definition */
function printDefinition(ctx, definition) {
  const { out } = ctx;
  out.print(`${definition.name} (${definition.id})`, 'bold');
  if (definition.description) out.print(oneLine(definition.description));
  out.print(`Starts: ${(definition.triggers ?? []).map(describeTrigger).join(', ') || 'by hand'}`);
  const inputs = Object.entries(definition.inputs?.properties ?? {});
  if (inputs.length > 0) {
    out.print('Input:');
    for (const [name, field] of inputs) {
      const required = definition.inputs?.required?.includes(name) ? '' : ' (optional)';
      out.print(`  ${name}${required}${field.description ? `: ${oneLine(field.description)}` : ''}`);
    }
  }
  out.print('Steps:');
  printSteps(ctx, definition.steps, '  ');
}

/**
 * @param {CommandContext} ctx @param {App} app @param {WorkflowDefinition} definition
 * @param {{ byModel?: boolean }} [options]
 */
function saveDefinition(ctx, app, definition, options = {}) {
  const { workflows } = app.services;
  const existing = workflows.get(definition.id);
  // Something that can start by itself is only switched on by a person; an update keeps the switch as it is.
  const enabled = existing ? existing.enabled : !startsByItself(definition);
  const workflow = workflows.save(definition, { enabled });
  if (ctx.out.json({ workflow })) return 0;
  ctx.out.print(`${existing && !options.byModel ? 'Updated' : 'Saved'} the workflow "${workflow.id}".`, 'green');
  ctx.out.info(
    workflow.enabled
      ? `Run it with: ${ctx.cmd(`workflow run ${workflow.id} --wait`)}`
      : `It is switched off. Switch it on with: ${ctx.cmd(`workflow enable ${workflow.id}`)}`,
  );
  return 0;
}

/** @param {boolean} enabled @returns {Command} */
function switchCommand(enabled) {
  const word = enabled ? 'enable' : 'disable';
  return {
    name: `workflow ${word}`,
    summary: enabled ? 'Switch a workflow on' : 'Switch a workflow off, so that it never starts',
    positionals: WORKFLOW,
    examples: [`workflow ${word} daily-research-digest`],
    async run(ctx) {
      const app = await ctx.openApp();
      const { id, definition } = requireWorkflow(ctx, app);
      app.services.workflows.setEnabled(id, enabled);
      if (ctx.out.json({ workflow: app.services.workflows.get(id) })) return 0;
      ctx.out.print(`"${id}" is switched ${enabled ? 'on' : 'off'}.`);
      if (enabled && startsByItself(definition)) {
        ctx.out.info(
          'It starts by itself: '
            + `${(definition.triggers ?? []).filter((t) => t.type !== 'manual').map(describeTrigger).join(', ')}.`,
        );
        if (!findDaemon(ctx)) ctx.out.info(`That only works while AutoForge is running: ${ctx.cmd('start')}`);
      }
      return 0;
    },
  };
}

/** @type {Command[]} */
export const workflowCommands = [
  {
    name: 'workflow list',
    summary: 'List the workflows',
    examples: ['workflow list'],
    async run(ctx) {
      const { workflows, triggers } = (await ctx.openApp()).services;
      const list = workflows.list();
      const upcoming = triggers.upcoming(100);
      if (ctx.out.json({ workflows: list, upcoming })) return 0;
      ctx.out.table(
        [
          { title: 'WORKFLOW', value: (w) => w.id, fixed: true },
          { title: 'ON', value: (w) => (w.enabled ? 'yes' : 'no') },
          {
            title: 'STARTS',
            value: (w) => (w.definition.triggers ?? [{ type: 'manual' }]).map(describeTrigger).join(', '),
          },
          { title: 'NEXT', value: (w) => formatTime(upcoming.find((u) => u.workflowId === w.id)?.at ?? NaN) || '-' },
          { title: 'NAME', value: (w) => w.name },
        ],
        list,
        `No workflows. Describe one with: ${ctx.cmd('workflow generate "..." --save')}`,
      );
      return 0;
    },
  },
  {
    name: 'workflow show',
    summary: 'Show the steps of a workflow',
    details: 'With --json it prints the definition, which "workflow import" accepts again.',
    positionals: WORKFLOW,
    examples: ['workflow show daily-research-digest', 'workflow show daily-research-digest --json'],
    async run(ctx) {
      const workflow = requireWorkflow(ctx, await ctx.openApp());
      if (ctx.out.json(workflow.definition)) return 0;
      printDefinition(ctx, workflow.definition);
      ctx.out.print(`Switched ${workflow.enabled ? 'on' : 'off'}.`);
      return 0;
    },
  },
  {
    name: 'workflow run',
    summary: 'Start a workflow',
    positionals: WORKFLOW,
    flags: {
      input: { type: 'string', value: 'json', help: 'input as a JSON object, or @file.json' },
      wait: { type: 'boolean', help: 'show the progress and the result' },
      priority: { type: 'integer', value: 'n', help: 'higher numbers start first (default 0)' },
      'outside-hours': { type: 'boolean', help: 'do not wait for the production hours' },
    },
    examples: ['workflow run idea-to-backlog --input @idea.json --wait', 'workflow run project-health-check'],
    async run(ctx) {
      const input = ctx.flags.input === undefined ? undefined : readJsonObject(ctx, ctx.flags.input, '--input');
      const app = await ctx.openApp({ capabilities: true });
      const { id, enabled } = requireWorkflow(ctx, app);
      if (!enabled) {
        throw new ConflictError(
          `The workflow "${id}" is switched off. Switch it on first: ${ctx.cmd(`workflow enable ${id}`)}`,
        );
      }
      const run = app.services.workflows.start(id, input, {
        trigger: 'cli', priority: ctx.flags.priority, ignoreWindow: ctx.flags['outside-hours'] === true,
      });
      return handleRun(ctx, app, run, ctx.flags.wait === true);
    },
  },
  {
    name: 'workflow generate',
    summary: 'Have a workflow written from a description',
    details: 'Shows the workflow. It is stored only with --save, and stays switched off if it would start by itself.',
    positionals: [{ name: 'description', required: true, rest: true }],
    flags: { save: { type: 'boolean', help: 'store the workflow' } },
    examples: [
      'workflow generate "Every weekday at 9, summarise the news about solar power and ask me before saving it" --save',
    ],
    async run(ctx) {
      const app = await ctx.openApp({ capabilities: true });
      const { llm, tools, workflows } = app.services;
      ctx.out.info('Writing the workflow. This can take a minute...');
      const { definition, notes } = await generateWorkflow({
        llm,
        description: ctx.args.description ?? '',
        tools: tools.list(),
        workflows: workflows.list().map((w) => w.id),
        signal: ctx.interruptible(),
      });
      if (ctx.flags.save && ctx.out.isJson) return saveDefinition(ctx, app, definition, { byModel: true });
      if (ctx.out.json({ definition, notes })) return 0;
      printDefinition(ctx, definition);
      if (notes) ctx.out.print(`\nNotes: ${notes}`);
      ctx.out.print();
      if (ctx.flags.save) return saveDefinition(ctx, app, definition, { byModel: true });
      ctx.out.info('This was only a draft and is not saved. Run the same command with --save to keep a workflow.');
      return 0;
    },
  },
  {
    name: 'workflow import',
    summary: 'Save a workflow from a JSON file',
    positionals: [{ name: 'file', required: true }],
    examples: ['workflow import my-workflow.json'],
    async run(ctx) {
      const definition = readJsonObject(ctx, `@${ctx.args.file}`, 'the workflow');
      const app = await ctx.openApp({ capabilities: true });
      return saveDefinition(ctx, app, /** @type {any} */ (definition)); // save() validates it
    },
  },
  switchCommand(true),
  switchCommand(false),
  {
    name: 'workflow remove',
    summary: 'Delete a workflow',
    positionals: WORKFLOW,
    examples: ['workflow remove my-workflow'],
    async run(ctx) {
      const app = await ctx.openApp();
      const { id, origin } = requireWorkflow(ctx, app);
      app.services.workflows.remove(id);
      if (ctx.out.json({ ok: true })) return 0;
      ctx.out.print(`Removed the workflow "${id}".`);
      if (origin.builtIn) {
        ctx.out.info(
          'It came with AutoForge and is added again at the next start. To keep it from running, use "workflow '
            + 'disable" instead.',
        );
      }
      return 0;
    },
  },
];
