// @ts-check
/** forge research sources, forge research wake: where a deep research searches. */
import { NotFoundError } from '../core/errors.js';
import { sourceStates, wakeSource } from '../research/deep/source-states.js';
import { listRoadmaps } from '../scheduler/roadmap.js';
import { didYouMean } from './args.js';
import { formatClock, formatTime, formatWhen, oneLine } from './output.js';

/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */
/** @typedef {import('../research/deep/source-states.js').SourceState} SourceState */

/** The list of the tools that AutoForge can build for its own research. */
const ROADMAP = 'deep-research';
/** @type {Record<SourceState['role'], string>} */
const ROLES = {
  'research.search': 'search', 'research.read': 'page reader', 'research.check': 'paper check',
  'research.date': 'page dates',
};
/** @type {Record<SourceState['from'], string>} */
const FROM = { built: 'built by AutoForge', added: 'installed by you', own: 'part of AutoForge' };

/** @param {SourceState} source @param {number} now */
function stateText({ restUntil }, now) {
  if (restUntil === null) return 'ready';
  const isToday = new Date(restUntil).toDateString() === new Date(now).toDateString();
  return `resting until ${isToday ? formatClock(restUntil) : formatTime(restUntil)}`;
}

/** @param {CommandContext} ctx @param {SourceState[]} sources */
function printResting(ctx, sources) {
  for (const { id, title, restUntil, why, lastError, canWake } of sources) {
    if (restUntil === null) continue;
    ctx.out.print();
    ctx.out.print(`${oneLine(title)} is resting until ${formatWhen(restUntil, ctx.now())}. ${why}`);
    if (lastError) ctx.out.print(`  Last problem: ${oneLine(lastError)}`);
    ctx.out.info(canWake ? `  Use it again now: ${ctx.cmd(`research wake ${id}`)}` : '  It goes on by itself after that.');
  }
}

/** @type {Command[]} */
export const sourceCommands = [
  {
    name: 'research sources',
    summary: 'List where a deep research searches, and what each source has brought',
    details: 'Some sources are part of AutoForge, others are tools that AutoForge has built for itself. A source that '
      + 'fails several times, or that gets too many requests, rests for a while. A research then goes on without it '
      + 'and says so in its report.',
    examples: ['research sources'],
    async run(ctx) {
      const { services } = await ctx.openApp();
      const { webEnabled, sources } = sourceStates(services);
      if (ctx.out.json({ webEnabled, sources })) return 0;
      ctx.out.table(
        [
          { title: 'NAME', value: (s) => s.title },
          { title: 'ROLE', value: (s) => ROLES[/** @type {SourceState['role']} */ (s.role)], fixed: true },
          { title: 'FROM', value: (s) => FROM[/** @type {SourceState['from']} */ (s.from)], fixed: true },
          {
            title: 'TODAY', fixed: true,
            value: ({ perDay, callsToday }) => (perDay === null ? callsToday : `${callsToday} of ${perDay}`),
          },
          { title: 'FOUND', value: (s) => s.results, fixed: true },
          { title: 'USED', value: (s) => s.claims, fixed: true },
          { title: 'STATE', value: (s) => stateText(s, ctx.now()) },
        ],
        sources,
      );
      ctx.out.info('\nTODAY: requests today. FOUND: results so far. USED: checked statements in reports that rest on it.');
      printResting(ctx, sources);
      if (!webEnabled) {
        ctx.out.info('\nWeb access is turned off, so only your research base is searched. You can turn it on in the '
          + 'settings of the dashboard.');
      } else if (!sources.some(({ from }) => from === 'built')
        && listRoadmaps(services).some(({ name }) => name === ROADMAP)) {
        ctx.out.info(`\nAutoForge can build search tools for you: ${ctx.cmd(`roadmap start ${ROADMAP}`)}`);
      }
      return 0;
    },
  },
  {
    name: 'research wake',
    summary: 'Use a source again that is resting',
    details: 'A source rests after several failures or after too many requests. Wake it when you know that it works '
      + 'again. A limit per day stays as it is.',
    positionals: [{ name: 'id', required: true }],
    examples: ['research wake builtin.web'],
    async run(ctx) {
      const { services } = await ctx.openApp();
      const id = ctx.args.id ?? '';
      const ids = sourceStates(services).sources.map((source) => source.id);
      if (!ids.includes(id)) {
        throw new NotFoundError(`source "${oneLine(id).slice(0, 60)}".${didYouMean(id, ids)} `
          + `List them with: ${ctx.cmd('research sources --json')}`);
      }
      const source = wakeSource(services, id);
      if (!ctx.out.json({ source })) ctx.out.print(`Ready: ${oneLine(source.title)} is asked again.`);
      return 0;
    },
  },
];
