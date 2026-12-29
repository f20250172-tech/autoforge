// @ts-check
/** forge research …, forge backlog … */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, ConflictError, NotFoundError } from '../core/errors.js';
import { SIZES } from '../research/deep/shapes.js';
import { titleFrom } from '../server/title.js';
import { checkRequest } from './commands-build.js';
import { measureCommand } from './commands-measure.js';
import { sourceCommands } from './commands-sources.js';
import { findDaemon } from './follow.js';
import { handleRun, printAnswer } from './outcome.js';
import { formatTime, oneLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */

const DEPTHS = ['quick', 'standard', 'deep'];
const SIZE_NAMES = Object.keys(SIZES);
/** @type {import('./args.js').FlagSpec} */
const COLLECTION = { type: 'string', value: 'name', help: 'collection to use (default "general")' };
/** @type {import('./args.js').PositionalSpec[]} */
const ITEM = [{ name: 'id', required: true }];

/** @param {CommandContext} ctx @param {App} app */
function requireItem(ctx, app) {
  const id = ctx.args.id ?? '';
  const item = app.services.backlog.get(id);
  if (!item) {
    throw new NotFoundError(`backlog item "${oneLine(id).slice(0, 60)}". List them with: ${ctx.cmd('backlog list')}`);
  }
  return item;
}

/** @type {Command[]} */
export const researchCommands = [
  {
    name: 'research add',
    summary: 'Add a web page or a text file to the research base',
    positionals: [{ name: 'source', required: true }],
    flags: { collection: COLLECTION },
    examples: ['research add https://nodejs.org/api/sqlite.html', 'research add notes.md --collection bakery'],
    async run(ctx) {
      const source = ctx.args.source ?? '';
      const { collection } = ctx.flags;
      const isUrl = /^[a-z][a-z0-9+.-]+:\/\//i.test(source);
      const file = path.resolve(ctx.cwd, source);
      if (!isUrl && !fs.existsSync(file)) {
        throw new ConfigError(
          `There is no file ${file}. For a web page, give the whole address, starting with https://`,
        );
      }
      const { research } = (await ctx.openApp()).services;
      const added = isUrl ? await research.addUrl(source, { collection }) : research.addFile(file, { collection });
      if (ctx.out.json({ source: added })) return 0;
      ctx.out.print(
        `Added "${oneLine(added.title)}" to the collection "${added.collection}" `
          + `(${Math.max(1, Math.round(added.bytes / 1024))} kB).`,
      );
      return 0;
    },
  },
  {
    name: 'research search',
    summary: 'Search the research base',
    details: 'Finds what you and your research saved. The lessons of AutoForge are searched only with '
      + '--collection lessons.',
    positionals: [{ name: 'query', required: true, rest: true }],
    flags: {
      collection: { ...COLLECTION, help: 'search only this collection; "lessons" searches the lessons' },
      limit: { type: 'integer', min: 1, max: 50, value: 'n', help: 'how many results (default 8)' },
    },
    examples: ['research search "opening hours"'],
    async run(ctx) {
      const { research } = (await ctx.openApp()).services;
      const hits = research.search(
        ctx.args.query ?? '',
        { collection: ctx.flags.collection, limit: ctx.flags.limit ?? 8 },
      );
      if (ctx.out.json({ hits })) return 0;
      if (hits.length === 0) ctx.out.print('Nothing found.');
      hits.forEach((hit, i) => {
        if (i > 0) ctx.out.print();
        ctx.out.print(oneLine(hit.title), 'bold');
        if (hit.uri) ctx.out.print(`  ${oneLine(hit.uri)}`, 'dim');
        ctx.out.print(`  ${oneLine(hit.snippet)}`);
      });
      return 0;
    },
  },
  {
    name: 'research ask',
    summary: 'Research a question and get an answer with sources; --depth deep checks every statement',
    details: 'With --depth deep, AutoForge makes a plan, asks all its sources, reads the pages, checks every statement '
      + 'against the words of its page and says what it did not find.\n'
      + '--size sets how much work a deep research may be:\n'
      + `small    at most ${SIZES.small.calls} questions to the language model\n`
      + `medium   at most ${SIZES.medium.calls} (default)\n`
      + `large    at most ${SIZES.large.calls}\n`
      + 'Many free models answer only about 20 questions a day. A large research may then take several days: it waits '
      + 'and goes on by itself while AutoForge is running.',
    positionals: [{ name: 'question', required: true, rest: true }],
    flags: {
      depth: { type: 'string', choices: DEPTHS, value: 'depth', help: 'how thorough (default standard)' },
      size: {
        type: 'string', choices: SIZE_NAMES, value: 'size',
        help: 'how much work a deep research may be (default medium)',
      },
      collection: COLLECTION,
      wait: { type: 'boolean', help: 'show the progress and the answer' },
    },
    examples: [
      'research ask "Which permits does a home bakery need?" --wait',
      'research ask "Compare SQLite and PostgreSQL for a small shop" --depth deep --size small --wait',
    ],
    async run(ctx) {
      const question = (ctx.args.question ?? '').trim();
      const { depth, size, collection, wait } = ctx.flags;
      if (size && depth !== 'deep') {
        throw new ConfigError('Only a deep research has a size. Add --depth deep, or leave --size out.');
      }
      const app = await ctx.openApp();
      const run = app.services.engine.createRun({
        kind: 'research',
        title: titleFrom(question),
        input: {
          question, ...(depth ? { depth } : {}), ...(size ? { size } : {}), ...(collection ? { collection } : {}),
        },
        trigger: 'cli',
      });
      return handleRun(ctx, app, run, wait === true);
    },
  },
  {
    name: 'research notes',
    summary: 'Show the answers found so far',
    flags: { limit: { type: 'integer', min: 1, max: 500, value: 'n', help: 'how many (default 5)' } },
    examples: ['research notes', 'research notes --limit 1'],
    async run(ctx) {
      const notes = (await ctx.openApp()).services.research.listNotes({ limit: ctx.flags.limit ?? 5 });
      if (ctx.out.json({ notes })) return 0;
      if (notes.length === 0) {
        ctx.out.print(`No answers yet. Ask something with: ${ctx.cmd('research ask "..." --wait')}`);
      }
      for (const note of notes) {
        ctx.out.print(`${formatTime(note.createdAt)}  ${oneLine(note.question)}`, 'bold');
        printAnswer(ctx, note);
        ctx.out.print();
      }
      return 0;
    },
  },
  ...sourceCommands,
  measureCommand,
  {
    name: 'backlog add',
    summary: 'Queue something to be built during the production hours',
    positionals: [{ name: 'request', required: true, rest: true }],
    flags: {
      title: { type: 'string', value: 'text', help: 'short title for the list' },
      priority: { type: 'integer', value: 'n', help: 'higher numbers are built first (default 0)' },
    },
    examples: ['backlog add "A page that shows the weather for my town" --priority 5'],
    async run(ctx) {
      const request = checkRequest(ctx.args.request ?? '');
      const { backlog } = (await ctx.openApp()).services;
      const item = backlog.add({
        title: ctx.flags.title ?? titleFrom(request),
        input: { request },
        priority: ctx.flags.priority ?? 0,
      });
      if (ctx.out.json({ item })) return 0;
      ctx.out.print(`Added to the backlog: ${item.title} (${item.id})`);
      ctx.out.info(
        findDaemon(ctx)
          ? 'AutoForge builds it when it is its turn.'
          : `It is built once AutoForge is running: ${ctx.cmd('start')}`,
      );
      return 0;
    },
  },
  {
    name: 'backlog list',
    summary: 'List the backlog',
    examples: ['backlog list'],
    async run(ctx) {
      const items = (await ctx.openApp()).services.backlog.list();
      if (ctx.out.json({ items })) return 0;
      ctx.out.table(
        [
          { title: 'ITEM', value: (i) => i.id, fixed: true },
          { title: 'STATE', value: (i) => i.status },
          { title: 'PRIORITY', value: (i) => i.priority },
          { title: 'TITLE', value: (i) => i.title },
          { title: 'NOTE', value: (i) => i.note },
        ],
        items,
        `The backlog is empty. Add something with: ${ctx.cmd('backlog add "..."')}`,
      );
      return 0;
    },
  },
  {
    name: 'backlog remove',
    summary: 'Delete a backlog item',
    positionals: ITEM,
    examples: ['backlog remove blg_01hzx3v9k2abcdefgh12'],
    async run(ctx) {
      const app = await ctx.openApp();
      const item = requireItem(ctx, app);
      app.services.backlog.remove(item.id);
      if (!ctx.out.json({ ok: true })) ctx.out.print(`Removed: ${item.title}`);
      return 0;
    },
  },
  {
    name: 'backlog skip',
    summary: 'Keep a backlog item, but do not build it',
    positionals: ITEM,
    examples: ['backlog skip blg_01hzx3v9k2abcdefgh12'],
    async run(ctx) {
      const app = await ctx.openApp();
      const item = requireItem(ctx, app);
      if (item.status !== 'pending') {
        throw new ConflictError(`This item is already ${item.status}; only waiting items can be skipped.`);
      }
      const updated = app.services.backlog.update(item.id, { status: 'skipped' });
      if (!ctx.out.json({ item: updated })) ctx.out.print(`Skipped: ${item.title}`);
      return 0;
    },
  },
];
