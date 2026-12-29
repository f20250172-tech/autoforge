// @ts-check
/** forge projects, project, step, steps, check, run-project, export, incorporate, remove-project */
import fs from 'node:fs';
import path from 'node:path';
import { BUILT_IN_ONE_PIECE, countsOf, readGrowth } from '../builder/growth.js';
import { settlePending, strikeUnmet } from '../builder/growth-store.js';
import { packProject } from '../builder/projects.js';
import { MAX_WISH_CHARS, withoutSecrets } from '../builder/wish.js';
import { ConfigError, ConflictError, NotFoundError } from '../core/errors.js';
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from '../core/schema.js';
import { sleep } from '../core/util.js';
import { UsageError, didYouMean } from './args.js';
import { SWITCHED_OFF_CHECK } from '../capabilities/workflows.js';
import { titleFrom } from '../server/title.js';
import { findDaemon } from './follow.js';
import { handleRun, printProject, printStatements, warnRestart } from './outcome.js';
import { formatTime, oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').Project} Project */
/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/** @type {import('./args.js').PositionalSpec[]} */
const PROJECT = [{ name: 'project', required: true }];
const LIVE = RUN_STATUSES.filter((s) => !(/** @type {readonly string[]} */ (TERMINAL_RUN_STATUSES).includes(s)));

/** @param {CommandContext} ctx @param {App} app @returns {Project} */
function requireProject(ctx, app) {
  const { projects } = app.services;
  const name = ctx.args.project ?? '';
  const project = projects.get(name) ?? projects.getBySlug(name) ?? projects.getBySlug(name.toLowerCase());
  if (project) return project;
  const slugs = projects.list().filter((p) => p.status !== 'archived').map((p) => p.slug);
  throw new NotFoundError(
    `project "${oneLine(name).slice(0, 60)}".${didYouMean(name, slugs)} List them with: ${ctx.cmd('projects')}`,
  );
}

/** @param {Project} project */
function requireFolder(project) {
  if (!fs.existsSync(project.dir)) {
    throw new ConfigError(`The folder of "${project.name}" does not exist any more: ${project.dir}`);
  }
}

/** @param {CommandContext} ctx @param {App} app @param {Project} project */
function requireIdle(ctx, app, project) {
  const [live] = app.services.engine.listRuns({ projectId: project.id, status: LIVE, limit: 1 });
  if (live) {
    throw new ConflictError(`"${project.name}" is still being worked on. Cancel that first: ${ctx.cmd(`cancel ${live.id}`)}`, { runId: live.id });
  }
}

/** What is stored about the features of a project that was built in steps. @param {Project} project */
function requireGrowth(project) {
  if (!project.summary.growth) throw new ConfigError(BUILT_IN_ONE_PIECE);
  return readGrowth(project.summary.growth, project.name);
}

/**
 * Work on a project that exists, here or in the running daemon.
 * @param {CommandContext} ctx @param {(app: App, project: Project) => { title: string, input: Partial<import('../types.js').BuildInput> }} describe
 * @returns {Promise<number>}
 */
async function workOn(ctx, describe) {
  const app = await ctx.openApp({ capabilities: true });
  const project = requireProject(ctx, app);
  if (project.status === 'archived') throw new ConfigError(`"${project.name}" was removed from the list.`);
  requireFolder(project);
  const { title, input } = describe(app, project);
  if (!findDaemon(ctx)) app.services.engine.recoverOrphans();
  requireIdle(ctx, app, project);
  const run = app.services.engine.createRun({
    kind: 'build', title, input, projectId: project.id, trigger: 'cli', ignoreWindow: ctx.flags['outside-hours'] === true,
  });
  return handleRun(ctx, app, run, ctx.flags.wait !== false);
}

/** @type {import('./args.js').FlagSpecs} */
const WORK_FLAGS = {
  wait: { type: 'boolean', negated: true, help: 'only queue it and return immediately' },
  'outside-hours': { type: 'boolean', help: 'do not wait for the production hours' },
};

/** @param {CommandContext} ctx @param {string | undefined} out @param {string} slug @returns {string} */
function zipTarget(ctx, out, slug) {
  if (out === undefined) return path.resolve(ctx.cwd, `${slug}.zip`);
  const file = path.resolve(ctx.cwd, out);
  if (/[\\/]$/.test(out) || fs.statSync(file, { throwIfNoEntry: false })?.isDirectory()) {
    return path.join(file, `${slug}.zip`);
  }
  // Never replaces a document because of a slip in the name.
  return file.toLowerCase().endsWith('.zip') ? file : `${file}.zip`;
}

/** @param {CommandContext} ctx @param {Project} project @param {import('../types.js').ProjectGrowth} growth */
function printGrowth(ctx, project, growth) {
  const { out } = ctx;
  const { kept, of } = countsOf(growth);
  out.print(`${project.name}: ${kept} of ${of} features are in the project`, 'bold');
  for (const feature of growth.features) {
    const isKept = feature.state === 'kept';
    const attempts = feature.attempts === 0 ? '' : `, ${feature.attempts} attempt${feature.attempts === 1 ? '' : 's'}`;
    out.print();
    out.print(`${feature.id} ${oneLine(feature.title)}: ${feature.state}${attempts}`, isKept ? 'green' : 'yellow');
    if (!isKept && feature.why) out.print(`  because ${oneLine(feature.why)}`);
    if (isKept) printStatements(ctx, feature.statements);
    else for (const { id, text } of feature.statements) out.print(`  ${id} ${oneLine(text)}`);
  }
  if (growth.unmet.length > 0) {
    out.print();
    out.print('Wishes of the request that are in no feature:', 'bold');
    growth.unmet.forEach(({ quote, why }, i) => out.print(`  ${i + 1}. "${oneLine(quote)}": ${oneLine(why)}`));
    out.print(`  Add one with ${ctx.cmd(`step ${project.slug} --wish 1`)}, or take it off the list with ${ctx.cmd(`steps ${project.slug} --strike 1`)}`);
  }
  if (growth.uncompared?.length) {
    out.print();
    out.print('Named as missing, but these words are not in your request, so nothing depends on them:', 'bold');
    for (const quote of growth.uncompared) out.print(`  - "${oneLine(quote)}"`);
  }
  if (growth.tried.length > 0) {
    out.print();
    out.print('Tried, not added:', 'bold');
    for (const { at, title, why, lastFailedDir } of growth.tried.toReversed()) {
      out.print(`  ${formatTime(at)}  ${oneLine(title)}: ${oneLine(why)}`);
      if (lastFailedDir) out.print(`       The attempt can be read in ${lastFailedDir}`);
    }
  }
  if (growth.suggestions.length > 0) {
    out.print();
    out.print('Suggestions (each can be added as a step):', 'bold');
    for (const { title, description } of growth.suggestions) out.print(`  - ${oneLine(title)}: ${oneLine(description)}`);
  }
}

/** @param {CommandContext} ctx @param {Project} project @param {import('../types.js').ProjectGrowth} growth @param {number} n as `forge steps` numbers them */
function requireWish(ctx, project, growth, n) {
  const wish = growth.unmet[n - 1];
  if (!wish) throw new UsageError(growth.unmet.length === 0 ? 'There is no wish on the list.' : `There is no wish number ${n}. See: ${ctx.cmd(`steps ${project.slug}`)}`);
  return wish;
}

/**
 * What is stored about the features, after a step that was interrupted while it was moved in is finished or undone. While
 * a run is live that is its own business.
 * @param {CommandContext} ctx @param {App} app @param {Project} project
 */
async function settledGrowth(ctx, app, project) {
  const growth = requireGrowth(project);
  const isLive = app.services.engine.listRuns({ projectId: project.id, status: LIVE, limit: 1 }).length > 0;
  if (!growth.pending || isLive || !fs.existsSync(project.dir)) return growth;
  return settlePending(app.services, project.id, (_level, message) => ctx.out.info(`${message[0].toUpperCase()}${message.slice(1)}.`));
}

/**
 * Only a person can say that a wish of the request does not matter any more. The checks have to run again before the
 * project can be called verified.
 * @param {CommandContext} ctx @param {App} app @param {Project} project @param {import('../types.js').ProjectGrowth} growth
 */
function strikeWish(ctx, app, project, growth) {
  const struck = requireWish(ctx, project, growth, ctx.flags.strike);
  requireIdle(ctx, app, project);
  const next = strikeUnmet(app.services, project.id, struck.quote);
  if (ctx.out.json({ struck, growth: next })) return 0;
  ctx.out.print(`Taken off the list: "${oneLine(struck.quote)}"`);
  ctx.out.print(`To bring the state of the project up to date: ${ctx.cmd(`check ${project.slug}`)}`);
  return 0;
}

/** @type {Command[]} */
export const projectCommands = [
  {
    name: 'projects',
    summary: 'List what was built',
    flags: { all: { type: 'boolean', help: 'include removed projects' } },
    examples: ['projects', 'projects --json'],
    async run(ctx) {
      const { projects } = (await ctx.openApp()).services;
      const list = projects.list().filter((p) => ctx.flags.all || p.status !== 'archived');
      if (ctx.out.json({ projects: list })) return 0;
      ctx.out.table(
        [
          { title: 'PROJECT', value: (p) => p.slug, fixed: true },
          { title: 'STATE', value: (p) => (p.status === 'unverified' ? 'NOT verified' : p.status) },
          { title: 'KIND', value: (p) => p.kind },
          { title: 'CREATED', value: (p) => formatTime(p.createdAt), fixed: true },
          { title: 'NAME', value: (p) => p.name },
        ],
        list,
        `No projects yet. Build one with: ${ctx.cmd('build "..."')}`,
      );
      if (list.length > 0) ctx.out.info(`\nDetails: ${ctx.cmd(`project ${list[0].slug}`)}`);
      return 0;
    },
  },
  {
    name: 'project',
    summary: 'Show one project: state, checks, report, open points',
    positionals: PROJECT,
    examples: ['project reading-list'],
    async run(ctx) {
      const app = await ctx.openApp();
      const project = requireProject(ctx, app);
      const runs = app.services.engine.listRuns({ projectId: project.id, limit: 20 });
      if (ctx.out.json({ project, runs })) return 0;
      const { out } = ctx;
      printProject(ctx, project);
      const { description, verify, models, llmCalls } = project.summary;
      out.print();
      out.print(`Request: ${oneLine(project.request)}`);
      if (description) out.print(`About:   ${oneLine(description)}`);
      if (verify) {
        out.print();
        out.print('Checks:', 'bold');
        for (const check of verify.checks) {
          out.print(`  [${check.skipped ? 'skipped' : check.ok ? 'ok' : 'FAILED'}] ${oneLine(check.name)}`);
        }
      }
      if (models?.length) out.print(`\nWritten by: ${models.join(', ')}${llmCalls ? ` (${llmCalls} calls)` : ''}`);
      if (project.lastRunId) out.print(`Last run:   ${project.lastRunId}`);
      return 0;
    },
  },
  {
    name: 'step',
    summary: 'Add one thing to a project that was built in steps',
    details: 'AutoForge first runs all checks, shows you in plain sentences what will be true afterwards, and asks whether that is right. '
      + 'Then it builds the step in a copy. Only when every check passes is it moved into the project; otherwise the project stays exactly as it was.\n'
      + 'With --missing it builds the features that an earlier build could not finish. With --wish it adds a wish of your first request that is in no feature; that wish leaves the list only when the step is exactly it, neither cut nor corrected, or when you take it off with "steps --strike".\n'
      + 'Do not write passwords or keys into a wish. AutoForge takes out what looks generated and the value directly after a word such as password, key or token ("password: ...", "the key is ..."). '
      + 'A password that stands anywhere else in the text, or the second word of one with spaces, is not recognised and is stored.',
    positionals: [{ name: 'project', required: true }, { name: 'wish', required: false, rest: true }],
    flags: {
      missing: { type: 'boolean', help: 'build what was asked for before and is still missing' },
      wish: { type: 'integer', value: 'n', help: 'add wish number n of the first request that is in no feature; "steps" lists them' },
      yes: { type: 'boolean', short: 'y', help: 'do not ask anything, and try again by itself when the first attempt fails' },
      ...WORK_FLAGS,
    },
    examples: [
      'step candle-shop "Customers can look up their order with its code"',
      'step candle-shop --missing',
      'step candle-shop --wish 1',
      'step candle-shop "The owner can download all orders as a CSV file" --yes',
    ],
    async run(ctx) {
      const { missing = false, yes = false, wish: place } = ctx.flags;
      let wish = (ctx.args.wish ?? '').trim();
      if (place !== undefined && (missing || wish !== '')) throw new UsageError('--wish takes the words of the list. Use it without --missing and without a text of your own.');
      if (missing && wish !== '') throw new UsageError('Say what to add, or use --missing, but not both.');
      if (!missing && place === undefined && wish === '') {
        if (!ctx.canPrompt) throw new UsageError('Missing <wish>: say what to add, or use --missing.');
        wish = (await ctx.prompter().ask('What should be added?')).trim();
      }
      if (!missing && place === undefined && wish === '') throw new UsageError('Say in a sentence what to add.');
      if (wish.length > MAX_WISH_CHARS) throw new UsageError(`The wish is too long (${wish.length} characters, at most ${MAX_WISH_CHARS}). Describe one step.`);
      const masked = withoutSecrets(wish);
      if (masked !== wish) {
        ctx.out.warn('Your wish contains a password or key. It was taken out and is stored nowhere: put it into the settings file of the project by hand (usually .env).');
        wish = masked;
      }
      return workOn(ctx, (_app, project) => {
        const growth = requireGrowth(project);
        if (missing && growth.features.every(({ state }) => state === 'kept')) {
          throw new ConfigError(`Nothing is missing in "${project.name}": every feature that was asked for is in it.`);
        }
        const listed = place === undefined ? undefined : requireWish(ctx, project, growth, place).quote;
        return {
          title: `Step for ${project.name}: ${missing ? 'what is missing' : titleFrom(listed ?? wish)}`,
          input: { step: { project: project.id, ...(missing ? { missing: true } : { wish: listed ?? wish }), ...(listed ? { unmet: place - 1 } : {}), ...(yes ? { yes: true } : {}) } },
        };
      });
    },
  },
  {
    name: 'steps',
    summary: 'Show the features of a project that was built in steps',
    details: 'Prints each feature with its statements and the tests that stand for them, what was tried and not added, and what was suggested.\n'
      + 'A wish of your first request that no feature covers keeps the project from being verified. If you do not need it any more, take it off the list with --strike.',
    positionals: PROJECT,
    flags: { strike: { type: 'integer', value: 'n', help: 'take wish number n off the list of wishes that are in no feature' } },
    examples: ['steps candle-shop', 'steps candle-shop --json', 'steps candle-shop --strike 1'],
    async run(ctx) {
      const app = await ctx.openApp();
      const project = requireProject(ctx, app);
      const growth = await settledGrowth(ctx, app, project);
      const { out } = ctx;
      if (ctx.flags.strike !== undefined) return strikeWish(ctx, app, project, growth);
      if (out.json({ project: { id: project.id, slug: project.slug, name: project.name, status: project.status }, growth })) return 0;
      printGrowth(ctx, project, growth);
      return 0;
    },
  },
  {
    name: 'check',
    summary: 'Run all checks of a project that was built in steps again',
    details: 'No model is asked and no code is changed. The result is stored, for example after you have installed a browser with which the pages can be tried.',
    positionals: PROJECT,
    flags: WORK_FLAGS,
    examples: ['check candle-shop'],
    run: (ctx) => workOn(ctx, (_app, project) => {
      requireGrowth(project);
      return { title: `Check ${project.name}`, input: { check: { project: project.id } } };
    }),
  },
  {
    name: 'run-project',
    summary: 'Start a built project and print its address',
    details: 'The project runs until you press Ctrl+C.',
    positionals: PROJECT,
    examples: ['run-project reading-list'],
    async run(ctx) {
      const app = await ctx.openApp();
      const project = requireProject(ctx, app);
      requireFolder(project);
      const { processes } = app.services;
      const interrupt = ctx.interruptible();
      const stop = () => void processes.stop(project.id);
      interrupt.addEventListener('abort', stop, { once: true });
      ctx.out.info(`Starting "${project.name}"...`);
      const { url, port, pid } = await processes.start(project.id);
      const asJson = ctx.out.json({ url, port, pid });
      if (!asJson) ctx.out.print(`Running at ${url}`, 'green');
      ctx.out.info('Press Ctrl+C to stop it.');
      // The project's own messages belong on the screen: a first start may print something that is shown only once,
      // such as a generated password.
      let shown = '';
      const showMessages = () => {
        const recent = processes.status(project.id).recentOutput ?? '';
        if (asJson || recent === shown) return;
        const fresh = recent.startsWith(shown) ? recent.slice(shown.length) : recent;
        shown = recent;
        for (const line of fresh.split('\n')) if (line.trim() !== '') ctx.out.print(`  | ${line.trimEnd()}`);
      };
      showMessages();
      while (!interrupt.aborted && processes.status(project.id).running) {
        await sleep(ctx.pollMs, interrupt).catch(() => {});
        showMessages();
      }
      if (!interrupt.aborted) {
        showMessages();
        ctx.out.error(`"${project.name}" ended by itself. Its last messages are above; the folder is ${project.dir}.`);
        return 1;
      }
      await processes.stop(project.id);
      ctx.out.info('Stopped.');
      return 0;
    },
  },
  {
    name: 'export',
    summary: 'Pack a project into a ZIP file',
    details: 'Installed packages, databases, the history and settings files with passwords and keys (.env, .npmrc) are left out.',
    positionals: PROJECT,
    flags: {
      out: {
        type: 'string',
        value: 'file.zip',
        help: 'where to save it (default: <project>.zip in the current folder)',
      },
    },
    examples: ['export reading-list', 'export reading-list --out backup/reading-list.zip'],
    async run(ctx) {
      const app = await ctx.openApp();
      const project = requireProject(ctx, app);
      requireFolder(project);
      const file = zipTarget(ctx, ctx.flags.out, project.slug);
      const { files, bytes, leftOut } = await packProject(project.dir, file);
      if (ctx.out.json({ file, files, bytes, leftOut })) return 0;
      ctx.out.print(`Saved ${files} files (${Math.max(1, Math.round(bytes / 1024))} kB) to ${file}`);
      if (leftOut.includes('.env')) {
        ctx.out.warn(
          'The file .env is not in the ZIP because it may hold passwords or keys. The project needs its own .env '
            + 'wherever you unpack it.',
        );
      }
      const others = leftOut.filter((name) => name !== '.env').map((name) => oneLine(name));
      if (others.length > 0) {
        ctx.out.warn(`Also not in the ZIP, because they may hold data of customers, passwords or keys: ${others.join(', ')}`);
      }
      return 0;
    },
  },
  {
    name: 'incorporate',
    summary: 'Install a built capability into AutoForge itself',
    details: 'Works for projects built with --kind capability. They are tested again before they are installed.',
    positionals: PROJECT,
    flags: {
      replace: { type: 'boolean', help: 'replace a capability with the same name that came from somewhere else' },
    },
    examples: ['incorporate markdown-to-html', 'incorporate markdown-to-html --replace'],
    async run(ctx) {
      const app = await ctx.openApp({ capabilities: true });
      const project = requireProject(ctx, app);
      if (!fs.existsSync(path.join(project.dir, 'capability.json'))) {
        throw new ConfigError(
          `"${project.name}" is not a capability (it has no capability.json). Build one with: `
            + ctx.cmd('build "..." --kind capability'),
        );
      }
      ctx.out.info(`Checking "${project.name}"...`);
      const origin = { projectId: project.id, ...(project.lastRunId ? { runId: project.lastRunId } : {}) };
      const capability = await app.services.capabilities.installFromDir(
        project.dir,
        { origin, signal: ctx.interruptible(), replace: ctx.flags.replace === true },
      );
      if (!ctx.out.json({ capability })) {
        ctx.out.print(`Installed ${capability.name} ${capability.version}. See: ${ctx.cmd('tools')}`, 'green');
        // Workflows that would start by themselves are installed switched off; the person has to know.
        const switchedOff = capability.validation.checks.find((check) => check.name === SWITCHED_OFF_CHECK);
        if (switchedOff?.detail) ctx.out.warn(switchedOff.detail);
      }
      warnRestart(ctx, 'it');
      return 0;
    },
  },
  {
    name: 'remove-project',
    summary: 'Remove a project from the list, optionally with its files',
    positionals: PROJECT,
    flags: {
      'delete-files': { type: 'boolean', help: 'also delete the folder; this cannot be undone' },
      yes: { type: 'boolean', short: 'y', help: 'do not ask for confirmation' },
    },
    examples: ['remove-project reading-list', 'remove-project reading-list --delete-files --yes'],
    async run(ctx) {
      const app = await ctx.openApp();
      const project = requireProject(ctx, app);
      const deleteFiles = ctx.flags['delete-files'] === true;
      requireIdle(ctx, app, project);
      const what = deleteFiles
        ? `Delete "${project.name}" and everything in ${project.dir}? This cannot be undone.`
        : `Remove "${project.name}" from the list? Its files stay in ${project.dir}.`;
      if (!ctx.flags.yes) {
        if (!ctx.canPrompt) throw new UsageError(`${what} Add --yes to confirm.`);
        if (!(await ctx.prompter().confirm(what, false))) {
          ctx.out.print('Nothing was changed.');
          return 1;
        }
      }
      const { filesDeleted, dir, message } = app.services.projects.archive(project.id, { deleteFiles });
      if (ctx.out.json({ ok: true, id: project.id, filesDeleted, dir, message })) return 0;
      ctx.out.print(`Removed "${project.name}".`);
      if (deleteFiles && !filesDeleted) ctx.out.warn(message);
      else ctx.out.print(message);
      return 0;
    },
  },
];
