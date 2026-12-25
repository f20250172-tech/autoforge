// @ts-check
/**
 * Lessons from earlier projects in a build: which ones it gets, and in what form each model sees them.
 *
 * Lessons are guidance. Nothing here may stop or fail a build: without a lesson store, with lessons switched off or
 * when nothing fits, a build works exactly as if there were no lessons. What a build learns itself is in `learn.js`.
 */
import { errorMessage, rethrowIfControl } from '../core/errors.js';
import { isPlainObject } from '../core/util.js';
import { inferTags, isOnlyLookedAt } from '../lessons/match.js';
import { lessonsForFile, lessonsForReview, lessonsForSpec } from '../lessons/prompt.js';
import { describesWebsite } from '../lessons/topics.js';

/**
 * @typedef {import('../types.js').RunContext<any>} RunContext
 * @typedef {import('../types.js').Services} Services
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('../types.js').Spec} Spec
 * @typedef {import('../lessons/match.js').LessonMatch} LessonMatch
 * @typedef {import('../lessons/store.js').LessonStore} LessonStore
 * @typedef {import('./stacks.js').Stack} Stack
 */

/** @typedef {{ id: string, score: number, why: string[] }} ChosenLesson as stored with the run; the text is not */
/** @typedef {{ id: string, title: string }} LessonName */

/** Used when the settings store does not know the key. */
export const LESSON_DEFAULTS = Object.freeze({
  enabled: true, maxPerBuild: 8, proposeAfterBuilds: true, autoApprove: false,
});

/** More than this never fits into a prompt. */
const MAX_PER_BUILD = 20;
/**
 * Room for five or six lessons. The specification and the review are one request each, so they can carry more than the
 * requests for files, which stay within the budget of the renderer.
 */
const MAX_CHARS = 5000;

/**
 * @param {Pick<Services, 'settings'>} services
 * @returns {{ enabled: boolean, maxPerBuild: number, proposeAfterBuilds: boolean, autoApprove: boolean }}
 */
export function lessonSettings({ settings }) {
  const stored = /** @type {unknown} */ (settings?.get('lessons.defaults', { ...LESSON_DEFAULTS }));
  const value = /** @type {Record<string, unknown>} */ (isPlainObject(stored) ? stored : {});
  const flag = (/** @type {'enabled' | 'proposeAfterBuilds' | 'autoApprove'} */ key) =>
    (value[key] === true || value[key] === false ? value[key] : LESSON_DEFAULTS[key]);
  const max = Number.isInteger(value.maxPerBuild) ? Number(value.maxPerBuild) : LESSON_DEFAULTS.maxPerBuild;
  return {
    enabled: flag('enabled'),
    maxPerBuild: Math.min(MAX_PER_BUILD, Math.max(0, max)),
    proposeAfterBuilds: flag('proposeAfterBuilds'),
    autoApprove: flag('autoApprove'),
  };
}

/** @param {Services} services @returns {LessonStore | undefined} */
export function lessonStore(services) {
  return services.lessons;
}

/** Starters say it themselves. @type {Record<string, string>} */
const KIND_OF_BUILT_IN = {
  'node-web': 'web', 'static-site': 'web', 'node-cli': 'cli', 'forge-capability': 'capability',
};

/** The kind of software that lessons are matched for. @param {Pick<Stack, 'id' | 'kind'>} stack @returns {string} */
export function kindOfStack({ id, kind }) {
  return kind ?? KIND_OF_BUILT_IN[id] ?? 'any';
}

/** @param {RunContext} ctx @param {unknown} err */
function warnUnreadable(ctx, err) {
  ctx.log('warn', 'the lessons from earlier projects could not be read, so this build goes on without them: '
    + errorMessage(err));
}

/** What a specification is about, for the matcher. @param {Spec} spec */
export function specTopicText(spec) {
  return [spec.title, spec.summary, ...spec.features.map((f) => `${f.title}. ${f.description}`)].join('\n');
}

/**
 * Choose lessons in a step of their own, so that a resumed run goes on with the same ones.
 * @param {RunContext} ctx
 * @param {string} key of the step
 * @param {{ text: string, kind?: string, without?: readonly string[] }} query without a kind, lessons for every kind of
 *   software are considered; `without`: lessons that the foundation of the project already implements. A model that is
 *   told to follow them would build them a second time, and a reviewer who cannot see the foundation would miss them
 * @returns {Promise<ChosenLesson[]>}
 */
export function chooseLessons(ctx, key, { without = [], ...query }) {
  return ctx.step(key, async () => {
    const { enabled, maxPerBuild } = lessonSettings(ctx.services);
    const store = lessonStore(ctx.services);
    if (!store || !enabled || maxPerBuild === 0) return [];
    try {
      return store.match({ ...query, limit: maxPerBuild + without.length })
        .filter(({ lesson }) => !without.includes(lesson.id)).slice(0, maxPerBuild)
        .map(({ lesson, score, why }) => ({ id: lesson.id, score, why }));
    } catch (err) {
      rethrowIfControl(err);
      warnUnreadable(ctx, err);
      return [];
    }
  });
}

/**
 * The texts of chosen lessons as they are now. A lesson that was deleted since is left out, and so is one that waits
 * for approval: nobody has read it yet.
 * @param {RunContext} ctx @param {ChosenLesson[]} chosen
 * @returns {LessonMatch[]}
 */
export function readLessons(ctx, chosen) {
  const store = lessonStore(ctx.services);
  if (!store || chosen.length === 0) return [];
  try {
    /** Asked only when needed: a proposal may hide the built-in lesson with its id. */
    const activeOne = (/** @type {string} */ id) => store.active().find((lesson) => lesson.id === id);
    return chosen.flatMap(({ id, score, why }) => {
      const record = store.get(id);
      const lesson = record?.status === 'proposed' ? activeOne(id) : record?.lesson;
      return lesson ? [{ lesson, score, why }] : [];
    });
  } catch (err) {
    warnUnreadable(ctx, err);
    return [];
  }
}

/** Topics for which a foundation is much safer than new code, and their names. @type {Record<string, string>} */
const FOUNDATION_TOPICS = {
  'customer-data': 'customer data', forms: 'forms', auth: 'sign-in', sessions: 'sessions', privacy: 'privacy',
  messaging: 'messages',
};

/** Requests that rule out a service with a database and a sign-in, whatever else they mention. */
const RULED_OUT = new RegExp([
  String.raw`\bcommand[\s-]?line\b|\bcli\b|\bterminal\b`,
  String.raw`\bstatic(?:[\s-]+[\w-]+){0,3}?[\s-]+(?:web[\s-]?)?(?:sites?|pages?|html)\b|\b(?:site|page) is static\b`,
  String.raw`\b(?:no|without(?: any| a)?) (?:contact |sign-?up |web )?(?:forms?|input|database|server|backend)\b`,
  String.raw`\b(?:nothing|no (?:\w+ )?(?:data|information|details)) (?:is|are|gets?|has to be|needs? to be|will be|shall be|should be)?\s*(?:stored|saved|kept|collected|recorded)\b`,
  String.raw`\b(?:does|do|must|should|shall|will)(?: not|n['’]t) (?:store|save|keep|collect) (?:any|data|anything|information)\b`,
  String.raw`\b(?:stores?|saves?|collects?) (?:nothing|no (?:\w+ )?data)\b|\bwithout (?:storing|saving|collecting)\b`,
].join('|'), 'i');

/**
 * Name a web starter to the model that chooses the stack, when the request describes a website that takes input from
 * people or stores data about them. It is worded as a condition, because words alone cannot tell: the model decides.
 * @param {LessonMatch[]} matches @param {string} request @param {readonly Stack[]} stacks to choose from
 * @returns {string} '' when nothing speaks for it, or the request rules it out
 */
export function recommendStack(matches, request, stacks) {
  if (RULED_OUT.test(request) || !describesWebsite(request) || isOnlyLookedAt(request)) return '';
  const wanted = inferTags(request);
  const topics = Object.keys(FOUNDATION_TOPICS)
    .filter((topic) => wanted.includes(topic) && matches.some(({ lesson }) => lesson.applies.includes(topic)));
  if (topics.length === 0) return '';
  const covered = (/** @type {Stack} */ { implementsLessons = [] }) =>
    matches.filter(({ lesson }) => implementsLessons.includes(lesson.id)).length;
  const [best] = stacks.filter((stack) => stack.foundation && stack.kind === 'web')
    .sort((a, b) => covered(b) - covered(a));
  if (!best) return '';
  return `The request mentions ${topics.map((topic) => FOUNDATION_TOPICS[topic]).join(', ')}. If it stores data about people or has a `
    + `sign-in, use the stack "${best.id}", which brings tested code for that. If it does neither, choose the simplest stack that fits.`;
}

/** For the model that writes the specification. @param {LessonMatch[]} matches @returns {string} '' without lessons */
export function specLessons(matches) {
  return lessonsForSpec(matches, { maxChars: MAX_CHARS });
}

/** Checklist for the reviewer. @param {{ lessons?: LessonMatch[] }} env @returns {string} '' without lessons */
export function reviewLessons({ lessons = [] }) {
  return lessonsForReview(lessons, { maxChars: MAX_CHARS });
}

/**
 * The lessons whose text is in a part of a prompt. Not every chosen one fits into it.
 * @param {string} text @param {LessonMatch[]} matches @returns {LessonName[]}
 */
export function namesIn(text, matches) {
  return matches.filter(({ lesson }) => text.includes(`[${lesson.id}]`)).map(({ lesson: { id, title } }) => ({ id, title }));
}

/**
 * The lessons that models of this build have really seen. Each step that puts lessons into a prompt keeps their names
 * with its result (`given`), so this is also right when a lesson was deleted or renamed while the build waited.
 * @param {RunContext} ctx
 * @returns {LessonName[]}
 */
export function lessonsGiven(ctx) {
  /** @type {Map<string, LessonName>} */
  const all = new Map();
  for (const { status, result } of ctx.services.engine.listSteps(ctx.runId)) {
    const given = status === 'done' && isPlainObject(result) && Array.isArray(result.given) ? /** @type {LessonName[]} */ (result.given) : [];
    for (const { id, title } of given) if (!all.has(id)) all.set(id, { id, title });
  }
  return [...all.values()];
}

/**
 * The lessons that concern one file, for the prompt that asks for it: rules for code, checks for a test file.
 * @param {{ lessons?: LessonMatch[], given?: LessonName[] }} env `given`: gets the names of those that are in the text
 * @param {PlanFile} file
 * @returns {string} '' when none does
 */
export function fileLessons({ lessons = [], given }, file) {
  if (lessons.length === 0) return '';
  // What a file exports often says more about it than its purpose: `signIn(email, password)`.
  const about = { path: file.path, purpose: [file.purpose, ...file.exports].join('\n') };
  const text = lessonsForFile(lessons, about, { part: file.kind === 'test' ? 'checks' : 'rules' });
  given?.push(...namesIn(text, lessons).filter(({ id }) => !given.some((known) => known.id === id)));
  return text;
}

/**
 * @param {Services} services @param {readonly string[]} ids
 * @returns {LessonName[]} with an empty title where the lesson is not known here
 */
export function nameLessons(services, ids) {
  const store = lessonStore(services);
  return [...new Set(ids)].map((id) => {
    try {
      return { id, title: store?.get(id)?.lesson.title ?? '' };
    } catch {
      return { id, title: '' }; // the report is worth more than a title in it
    }
  });
}

/**
 * The id that a reviewer named, however it was written.
 * @param {unknown} value @param {LessonMatch[]} lessons given to the reviewer
 * @returns {string | undefined} undefined for everything that is not one of them
 */
export function knownLessonId(value, lessons) {
  if (typeof value !== 'string') return undefined;
  const id = value.trim().replace(/^[["'`\s]+|[\]"'`\s]+$/g, '').toLowerCase();
  return lessons.find(({ lesson }) => lesson.id === id)?.lesson.id;
}
