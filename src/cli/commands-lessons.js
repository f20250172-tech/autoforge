// @ts-check
/** forge lessons … */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, ConflictError, NotFoundError, ValidationError, errorMessage } from '../core/errors.js';
import { showInvisible } from '../lessons/characters.js';
import { LESSON_KINDS, LESSON_TAGS, parseLesson, renderLesson } from '../lessons/format.js';
import { lessonStoreOf, previewLessons } from '../lessons/service.js';
import { UsageError, didYouMean } from './args.js';
import { oneLine as cleanLine } from './output.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../lessons/store.js').LessonRecord} LessonRecord */
/** @typedef {import('../lessons/store.js').LessonStore} LessonStore */
/** @typedef {ReturnType<typeof previewLessons>} Preview */
/** @typedef {import('./context.js').Command} Command */
/** @typedef {import('./context.js').CommandContext} CommandContext */

/** @type {import('./args.js').PositionalSpec[]} */
const ID = [{ name: 'id', required: true }];
const EXAMPLE = 'recheck-password-before-session';
const BUILD_KINDS = LESSON_KINDS.filter((kind) => kind !== 'any');
const STATUS_WORDS = { proposed: 'WAITING FOR YOU', active: 'in use', off: 'off' };
const FORMAT_HINT = 'The format is explained, with an example, in knowledge/lessons/README.md.';

/** One line without a character that a person cannot see: what is approved here must be all there is.
 * @param {unknown} value */
const oneLine = (value) => cleanLine(showInvisible(String(value ?? '')));

/** @param {CommandContext} ctx @returns {Promise<{ app: App, lessons: LessonStore }>} */
async function openLessons(ctx) {
  const app = await ctx.openApp();
  const lessons = lessonStoreOf(app.services);
  if (!lessons) throw new ConfigError('This installation has no lessons. Update AutoForge.');
  return { app, lessons };
}

/** @param {CommandContext} ctx @param {LessonStore} lessons @returns {LessonRecord} */
function requireLesson(ctx, lessons) {
  const id = ctx.args.id ?? '';
  const record = lessons.get(id);
  if (record) return record;
  const damaged = lessons.skipped().find((entry) => entry.id === id);
  if (damaged) {
    throw new ConflictError(`${damaged.message} Delete it with: ${ctx.cmd(`lessons remove ${oneLine(id)}`)}`);
  }
  const ids = lessons.list().map(({ lesson }) => lesson.id);
  throw new NotFoundError(
    `lesson "${oneLine(id).slice(0, 60)}".${didYouMean(id, ids)} List them with: ${ctx.cmd('lessons --all')}`,
  );
}

/** @param {LessonRecord} record */
function describeOrigin({ origin }) {
  if (origin.type === 'builtin') return 'AutoForge';
  if (origin.type === 'program') return 'a program';
  return origin.type === 'person' ? 'you' : `build ${origin.runId ?? ''}`.trim();
}

/** For machines: the lesson with what this installation knows about it. @param {LessonRecord} record */
const toJson = ({ lesson, status, origin, accepted }) => ({ ...lesson, status, origin, accepted });

/** Damaged lessons are missing from the list; without a word about it nobody would know why.
 * @param {CommandContext} ctx @param {LessonStore} lessons */
function warnSkipped(ctx, lessons) {
  for (const { message, id } of lessons.skipped()) {
    ctx.out.warn(`${oneLine(message)}${id === undefined ? '' : ` Delete it with: ${ctx.cmd(`lessons remove ${id}`)}`}`);
  }
}

/**
 * @param {CommandContext} ctx @param {string} heading
 * @param {Preview['matches']} matches
 * @param {Preview['matches']} [shown] printed before, so their reasons are not repeated
 */
function printMatches({ out }, heading, matches, shown = []) {
  out.print(`${heading}:`, 'bold');
  if (matches.length === 0) out.print('No lesson fits.');
  matches.forEach((match, i) => {
    out.print();
    out.print(`${i + 1}. ${oneLine(match.title)}`, 'bold');
    out.print(`   ${match.id}`, 'dim');
    const reasons = shown.some(({ id }) => id === match.id) ? ['see above'] : match.why;
    for (const reason of reasons) out.print(`   - ${reason}`);
  });
}

/** @param {'on' | 'off'} word @returns {Command} */
function switchCommand(word) {
  return {
    name: `lessons ${word}`,
    summary: word === 'on' ? 'Use a lesson again that was switched off' : 'Stop using a lesson, but keep it',
    positionals: ID,
    examples: [`lessons ${word} ${EXAMPLE}`],
    async run(ctx) {
      const { lessons } = await openLessons(ctx);
      const { lesson, status } = requireLesson(ctx, lessons);
      if (word === 'on' && status === 'proposed') {
        throw new ConflictError(
          `"${lesson.id}" is a proposal and waits for your decision. Read it with: `
            + `${ctx.cmd(`lessons show ${lesson.id}`)} and use it with: ${ctx.cmd(`lessons approve ${lesson.id}`)}`,
        );
      }
      const record = lessons.setStatus(lesson.id, word === 'on' ? 'active' : 'off', { by: 'person' });
      if (ctx.out.json({ lesson: toJson(record) })) return 0;
      ctx.out.print(
        word === 'on' ? `"${lesson.id}" is in use again.` : `"${lesson.id}" is switched off. Builds no longer get it.`,
      );
      return 0;
    },
  };
}

/** @type {Command[]} */
export const lessonCommands = [
  {
    name: 'lessons',
    summary: 'List what was learned from earlier software',
    details: 'Lessons are short notes about mistakes that were made before. Every build gets the ones that fit it. '
      + 'Without an option, the lessons in use are listed.',
    flags: {
      proposed: { type: 'boolean', help: 'only proposals of builds and programs that wait for your decision' },
      off: { type: 'boolean', help: 'only lessons that are switched off' },
      all: { type: 'boolean', help: 'every lesson' },
      tag: { type: 'string', choices: LESSON_TAGS, value: 'tag', help: 'only lessons about this topic' },
      kind: {
        type: 'string', choices: BUILD_KINDS, value: 'kind', help: 'only lessons for this kind of software',
      },
    },
    examples: ['lessons', 'lessons --proposed', 'lessons --tag email --kind web'],
    async run(ctx) {
      const { proposed, off, all, tag, kind } = ctx.flags;
      if ([proposed, off, all].filter(Boolean).length > 1) {
        throw new UsageError('Use only one of --proposed, --off and --all.');
      }
      const { lessons } = await openLessons(ctx);
      const status = proposed ? 'proposed' : off ? 'off' : 'active';
      const list = lessons.list(all ? {} : { status }).filter(({ lesson }) =>
        (tag === undefined || lesson.applies.includes(tag))
          && (kind === undefined || lesson.kinds.includes(kind) || lesson.kinds.includes('any')));
      const counts = lessons.counts();
      warnSkipped(ctx, lessons);
      if (ctx.out.json({ lessons: list.map(toJson), counts, skipped: lessons.skipped() })) return 0;
      ctx.out.table(
        [
          { title: 'LESSON', value: (r) => r.lesson.id, fixed: true },
          { title: 'SEVERITY', value: (r) => r.lesson.severity },
          { title: 'STATE', value: (r) => STATUS_WORDS[/** @type {'off'} */ (r.status)] },
          { title: 'FROM', value: describeOrigin },
          { title: 'TOPICS', value: (r) => r.lesson.applies.join(', ') },
          { title: 'TITLE', value: (r) => r.lesson.title },
        ],
        list,
        proposed ? 'No proposal waits for you.' : 'No lessons fit this.',
      );
      if (counts.proposed > 0 && !proposed) {
        ctx.out.info();
        ctx.out.info(
          `${counts.proposed === 1 ? '1 lesson waits' : `${counts.proposed} lessons wait`} for your decision: `
            + ctx.cmd('lessons --proposed'),
        );
      }
      return 0;
    },
  },
  {
    name: 'lessons show',
    summary: 'Show a whole lesson',
    positionals: ID,
    examples: [`lessons show ${EXAMPLE}`],
    async run(ctx) {
      const { lessons } = await openLessons(ctx);
      const record = requireLesson(ctx, lessons);
      if (ctx.out.json({ lesson: toJson(record) })) return 0;
      const { lesson, status } = record;
      const { out } = ctx;
      out.print(oneLine(lesson.title), 'bold');
      out.print(`${lesson.id}: ${STATUS_WORDS[status]}, severity ${lesson.severity}, from ${describeOrigin(record)}`);
      out.print(`Topics: ${lesson.applies.join(', ')}. For: ${lesson.kinds.join(', ')}.`);
      for (const [title, text] of [['What went wrong', lesson.mistake], ['What to do', lesson.rule],
        ['Who an over-strict rule hurts', lesson.counterCase], ['How to check it', lesson.check]]) {
        out.print();
        out.print(String(title), 'bold');
        if (Array.isArray(text)) for (const item of text) out.print(`  - ${oneLine(item)}`);
        else for (const paragraph of text.split('\n')) out.print(oneLine(paragraph));
      }
      out.print();
      out.print(`Learned from: ${oneLine(lesson.source)}`, 'dim');
      if (status === 'proposed') {
        out.info(`Use it from now on: ${ctx.cmd(`lessons approve ${lesson.id}`)}`);
        out.info(`Discard it: ${ctx.cmd(`lessons remove ${lesson.id}`)}`);
      }
      return 0;
    },
  },
  {
    name: 'lessons match',
    summary: 'Show which lessons a build of a request would get, and why',
    details: 'A build chooses twice. The specification is written with lessons that fit the request; the kind of '
      + 'software is not decided yet, except for a capability. The files, the tests and the review get lessons for '
      + 'that kind. With --kind both choices are shown, without it only the first. The second one uses the finished '
      + 'specification, which does not exist yet, so a build can differ from what is shown here.',
    positionals: [{ name: 'request', required: true, rest: true }],
    flags: {
      kind: {
        type: 'string', choices: BUILD_KINDS, value: 'kind',
        help: 'kind of software; also shows the lessons for its files, tests and review',
      },
    },
    examples: ['lessons match "A booking page for a hair salon with SMS reminders" --kind web'],
    async run(ctx) {
      const { app, lessons } = await openLessons(ctx);
      const { kind } = ctx.flags;
      const choose = (/** @type {string | undefined} */ forKind) =>
        previewLessons(lessons, app.services.settings, { text: ctx.args.request ?? '', kind: forKind });
      // As in a build: only a capability is known to be one before its specification is written.
      const { enabled, matches: specification } = choose(kind === 'capability' ? kind : undefined);
      const matches = kind === undefined ? specification : choose(kind).matches;
      if (ctx.out.json({ enabled, specification, matches })) return 0;
      const ids = (/** @type {typeof matches} */ list) => list.map(({ id }) => id).join();
      if (specification.length + matches.length === 0) {
        ctx.out.print('No lesson fits this request.');
      } else if (kind !== undefined && ids(specification) === ids(matches)) {
        printMatches(ctx, 'For the specification, the files, the tests and the review', matches);
      } else {
        printMatches(ctx, 'For the specification', specification);
        if (kind !== undefined) {
          ctx.out.print();
          printMatches(ctx, `For the files, the tests and the review (${kind})`, matches, specification);
        }
      }
      if (!enabled) ctx.out.warn('Lessons are switched off in the settings, so builds get none of them at the moment.');
      ctx.out.info();
      ctx.out.info(kind === undefined
        ? 'Files, tests and review get lessons for the kind of software. Add --kind web, for example, to see those too.'
        : 'A build chooses those for files, tests and review from its finished specification, so they can differ.');
      return 0;
    },
  },
  {
    name: 'lessons add',
    summary: 'Add a lesson that you wrote',
    details: `The file is checked first, and every problem is named. ${FORMAT_HINT} The lesson is used from the next `
      + 'build on.',
    positionals: [{ name: 'file', required: true }],
    examples: ['lessons add my-lesson.md'],
    async run(ctx) {
      const lesson = readLessonFile(path.resolve(ctx.cwd, ctx.args.file ?? ''));
      const { lessons } = await openLessons(ctx);
      const record = lessons.add(lesson, { origin: { type: 'person' }, status: 'active' });
      if (ctx.out.json({ lesson: toJson(record) })) return 0;
      ctx.out.print(`Added "${lesson.id}". Builds that it fits get it from now on.`, 'green');
      return 0;
    },
  },
  {
    name: 'lessons approve',
    summary: 'Use a lesson that was proposed',
    details: 'Read it first: later builds follow it, and what wrote it may have read text from the web.',
    positionals: ID,
    examples: ['lessons approve my-lesson'],
    async run(ctx) {
      const { lessons } = await openLessons(ctx);
      const { lesson, status, accepted } = requireLesson(ctx, lessons);
      // Switched off before anybody had accepted it: that is still a decision to make.
      if (status !== 'proposed' && (status === 'active' || accepted)) {
        throw new ConflictError(
          status === 'active'
            ? `"${lesson.id}" is already in use.`
            : `"${lesson.id}" is not waiting for a decision; it is switched off. `
              + `Switch it on with: ${ctx.cmd(`lessons on ${lesson.id}`)}`,
        );
      }
      const record = lessons.setStatus(lesson.id, 'active', { by: 'person' });
      if (!ctx.out.json({ lesson: toJson(record) })) {
        ctx.out.print(`"${lesson.id}" is approved. Builds that it fits get it from now on.`, 'green');
      }
      return 0;
    },
  },
  switchCommand('off'),
  switchCommand('on'),
  {
    name: 'lessons remove',
    summary: 'Delete a lesson that you added, or a proposal',
    details: 'The lessons that come with AutoForge cannot be deleted, only switched off with "lessons off".',
    positionals: ID,
    examples: ['lessons remove my-lesson'],
    async run(ctx) {
      const { lessons } = await openLessons(ctx);
      const id = ctx.args.id ?? '';
      // A damaged lesson cannot be shown, but it can be deleted.
      if (!lessons.skipped().some((entry) => entry.id === id)) {
        const { origin } = requireLesson(ctx, lessons);
        if (origin.type === 'builtin') {
          throw new ConflictError(
            `"${id}" comes with AutoForge and cannot be deleted. Stop using it with: ${ctx.cmd(`lessons off ${id}`)}`,
          );
        }
      }
      lessons.remove(id);
      if (ctx.out.json({ ok: true })) return 0;
      ctx.out.print(`Deleted "${oneLine(id)}".`);
      if (lessons.get(id)) ctx.out.info('The lesson of the same name that comes with AutoForge takes its place.');
      return 0;
    },
  },
  {
    name: 'lessons export',
    summary: 'Print a lesson as Markdown, in the format that "lessons add" reads',
    positionals: ID,
    examples: [`lessons export ${EXAMPLE}`],
    async run(ctx) {
      const { lessons } = await openLessons(ctx);
      const { lesson } = requireLesson(ctx, lessons);
      const markdown = renderLesson(lesson);
      if (!ctx.out.json({ id: lesson.id, markdown })) ctx.out.print(markdown.trimEnd());
      return 0;
    },
  },
];

/** @param {string} file absolute path */
function readLessonFile(file) {
  let text;
  try {
    if (fs.statSync(file).size > 100_000) {
      throw new ConfigError(`${file} is much too long for a lesson. ${FORMAT_HINT}`);
    }
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err instanceof ConfigError) throw err;
    const { code } = /** @type {NodeJS.ErrnoException} */ (err);
    if (code === 'ENOENT') throw new ConfigError(`There is no file ${file}.`);
    if (code === 'EISDIR') throw new ConfigError(`${file} is a folder. Add the files inside it one by one.`);
    throw new ConfigError(`Cannot read ${file}: ${errorMessage(err)}`);
  }
  try {
    return parseLesson(text);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    const problems = err.errors.map(({ path: where, message }) => `  - ${where} ${message}`);
    throw new ValidationError(
      `The lesson in ${file} was not added. Please correct:\n${problems.join('\n')}\n${FORMAT_HINT}`, err.errors,
    );
  }
}
