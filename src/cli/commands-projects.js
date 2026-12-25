// @ts-check
/** forge projects, project, run-project, export, incorporate, remove-project */
import fs from 'node:fs';
import path from 'node:path';
import { packProject } from '../builder/projects.js';
import { ConfigError, ConflictError, NotFoundError } from '../core/errors.js';
import { RUN_STATUSES, TERMINAL_RUN_STATUSES } from '../core/schema.js';
import { sleep } from '../core/util.js';
import { UsageError, didYouMean } from './args.js';
import { SWITCHED_OFF_CHECK } from '../capabilities/workflows.js';
import { printProject, warnRestart } from './outcome.js';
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
      const [live] = app.services.engine.listRuns({ projectId: project.id, status: LIVE, limit: 1 });
      if (live) {
        throw new ConflictError(
          `"${project.name}" is still being worked on. Cancel that first: ${ctx.cmd(`cancel ${live.id}`)}`,
        );
      }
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
