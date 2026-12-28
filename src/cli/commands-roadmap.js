// @ts-check
/** forge roadmap … */
import { NotFoundError } from '../core/errors.js';
import {
  buildItem, listRoadmaps, retryItem, roadmapStatus, startRoadmap, stopRoadmap,
} from '../scheduler/roadmap.js';
import { didYouMean } from './args.js';
import { findDaemon, isFinished } from './follow.js';
import { handleRun } from './outcome.js';
import { formatTime, oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../types.js').Roadmap} Roadmap */
/** @typedef {import('../types.js').RoadmapStatus} RoadmapStatus */
/** @typedef {RoadmapStatus['items'][number]} ItemStatus */
/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/** @type {import('./args.js').PositionalSpec[]} */
const ROADMAP = [{ name: 'name', required: true }];
/** @type {import('./args.js').PositionalSpec[]} */
const ITEM = [...ROADMAP, { name: 'item', required: true }];

/** @param {CommandContext} ctx @param {App} app @returns {Roadmap} */
function requireRoadmap(ctx, app) {
  const name = ctx.args.name ?? '';
  const roadmaps = listRoadmaps(app.services);
  const roadmap = roadmaps.find((candidate) => candidate.name === name);
  if (roadmap) return roadmap;
  throw new NotFoundError(
    `roadmap "${oneLine(name).slice(0, 60)}".${didYouMean(name, roadmaps.map((r) => r.name))} `
      + `List them with: ${ctx.cmd('roadmap list')}`,
  );
}

/** @param {CommandContext} ctx @param {Pick<Roadmap, 'name' | 'items'>} roadmap @returns {string} */
function requireItem(ctx, { name, items }) {
  const key = ctx.args.item ?? '';
  if (items.includes(key)) return key;
  throw new NotFoundError(
    `item "${oneLine(key).slice(0, 60)}".${didYouMean(key, items)} `
      + `List them with: ${ctx.cmd(`roadmap status ${name}`)}`,
  );
}

/** @param {number} attempt @param {number} of @returns {string} a person may ask for more attempts than there are */
const attemptText = (attempt, of) => (attempt > of ? `(attempt ${attempt})` : `(attempt ${attempt} of ${of})`);

/** @param {ItemStatus} item @param {number} now @returns {string} its state in words */
function stateText({ state, attempts, maxAttempts, notBefore, why }, now) {
  if (state === 'building') return `building ${attemptText(attempts, maxAttempts)}`;
  if (state !== 'waiting') return why ? `${state}: ${oneLine(why)}` : state;
  const when = notBefore !== null && notBefore > now ? `until ${formatTime(notBefore)}` : 'for its turn';
  return `waiting ${when} ${attemptText(attempts + 1, maxAttempts)}${why ? `. Last time: ${oneLine(why)}` : ''}`;
}

/** @param {CommandContext} ctx @param {RoadmapStatus} status @param {ItemStatus[]} [items] */
function printItems(ctx, status, items = status.items) {
  const width = Math.max(...items.map(({ key }) => key.length));
  for (const item of items) ctx.out.print(`  ${item.key.padEnd(width)}  ${stateText(item, ctx.now())}`);
}

/** @param {CommandContext} ctx @param {RoadmapStatus} status @returns {number} exit code */
function show(ctx, status) {
  const { out } = ctx;
  if (out.json({ roadmap: status })) return 0;
  const { name, title, installed, total, items } = status;
  out.print(`${title}: ${installed} of ${total} tools installed`, 'bold');
  out.print();
  printItems(ctx, status);
  /** `start` leaves alone what has used up its attempts. @param {ItemStatus} item */
  const isUsedUp = ({ state, attempts, maxAttempts }) => (
    state === 'given up' || (state === 'skipped' && attempts >= maxAttempts)
  );
  const usedUp = items.find(isUsedUp);
  const hints = [
    items.some((item) => item.state === 'not started' || (item.state === 'skipped' && !isUsedUp(item)))
      && `Build what is missing: ${ctx.cmd(`roadmap start ${name}`)}`,
    usedUp && `Try one again: ${ctx.cmd(`roadmap retry ${name} ${usedUp.key}`)}`,
    items.some(({ state }) => state === 'waiting' || state === 'building') && !findDaemon(ctx)
      && `Nothing is working on it. Start AutoForge with: ${ctx.cmd('start')}`,
  ].filter(Boolean);
  if (hints.length > 0) out.info();
  for (const hint of hints) out.info(String(hint));
  return 0;
}

/** @type {Command[]} */
export const roadmapCommands = [
  {
    name: 'roadmap list',
    summary: 'List the roadmaps: tools that AutoForge builds for itself',
    examples: ['roadmap list'],
    async run(ctx) {
      const { services } = await ctx.openApp();
      const roadmaps = listRoadmaps(services).map(({ name }) => roadmapStatus(services, name));
      if (ctx.out.json({ roadmaps })) return 0;
      ctx.out.table(
        [
          { title: 'NAME', value: (r) => r.name, fixed: true },
          { title: 'TITLE', value: (r) => r.title },
          { title: 'INSTALLED', value: (r) => `${r.installed} of ${r.total}`, fixed: true },
        ],
        roadmaps,
        'This installation has no roadmaps.',
      );
      if (roadmaps[0]) ctx.out.info(`\nSee its tools with: ${ctx.cmd(`roadmap status ${roadmaps[0].name}`)}`);
      return 0;
    },
  },
  {
    name: 'roadmap status',
    summary: 'Show how far each tool of a roadmap is',
    positionals: ROADMAP,
    examples: ['roadmap status deep-research'],
    async run(ctx) {
      const app = await ctx.openApp();
      return show(ctx, roadmapStatus(app.services, requireRoadmap(ctx, app).name));
    },
  },
  {
    name: 'roadmap start',
    summary: 'Build every tool of a roadmap that is missing, one after the other',
    details: 'The tools wait in the backlog and are built during the production hours. One that does not get finished '
      + 'is tried again later, and holds up none of the others.\n'
      + 'You can repeat this at any time: only what is missing is added, and what was stopped or skipped is put back.',
    positionals: ROADMAP,
    examples: ['roadmap start deep-research'],
    async run(ctx) {
      const app = await ctx.openApp();
      return show(ctx, startRoadmap(app.services, requireRoadmap(ctx, app).name));
    },
  },
  {
    name: 'roadmap stop',
    summary: 'Take the waiting tools of a roadmap out of the backlog',
    details: 'A build that is going right now goes on. Installed tools stay installed.',
    positionals: ROADMAP,
    examples: ['roadmap stop deep-research'],
    async run(ctx) {
      const app = await ctx.openApp();
      return show(ctx, stopRoadmap(app.services, requireRoadmap(ctx, app).name));
    },
  },
  {
    name: 'roadmap retry',
    summary: 'Try a tool again as if it had never been tried',
    details: 'For a tool that was given up or skipped. One that waits for its next attempt no longer waits.',
    positionals: ITEM,
    examples: ['roadmap retry deep-research wikipedia-search'],
    async run(ctx) {
      const app = await ctx.openApp();
      const roadmap = requireRoadmap(ctx, app);
      return show(ctx, retryItem(app.services, roadmap.name, requireItem(ctx, roadmap)));
    },
  },
  {
    name: 'roadmap build',
    summary: 'Build one tool of a roadmap right now',
    details: 'It starts at once, also outside the production hours, and counts as an attempt.\n'
      + 'With --wait the exit code is 0 only when the tool is installed.',
    positionals: ITEM,
    flags: { wait: { type: 'boolean', help: 'show the progress until the build has ended' } },
    examples: ['roadmap build deep-research wikipedia-search --wait'],
    async run(ctx) {
      const app = await ctx.openApp({ capabilities: true });
      const { name, items } = requireRoadmap(ctx, app);
      const key = requireItem(ctx, { name, items });
      if (!findDaemon(ctx)) app.services.engine.recoverOrphans();
      const run = buildItem(app.services, name, key);
      const code = await handleRun(ctx, app, run, ctx.flags.wait === true);
      if (!ctx.flags.wait || !isFinished(app.services.engine.getRun(run.id))) return code;
      const status = roadmapStatus(app.services, name);
      const item = status.items[items.indexOf(key)];
      if (item.state === 'installed') return 0;
      if (!ctx.out.isJson) printItems(ctx, status, [item]);
      return 1;
    },
  },
];
