// @ts-check
/**
 * The lesson store as a service of the app: with the built-in lessons of this installation, and with a copy of every
 * active lesson in the research base, so that "research search" and the research steps of workflows find them too.
 */
import path from 'node:path';
import { errorMessage } from '../core/errors.js';
import { DEFAULT_SETTINGS, getSetting } from '../core/settings.js';
import { clamp, sha256 } from '../core/util.js';
import { renderLesson } from './format.js';
import { createLessonStore } from './store.js';

/**
 * @typedef {import('../types.js').ResearchBase} ResearchBase
 * @typedef {import('../types.js').KbSource} KbSource
 * @typedef {import('../types.js').Services} Services
 * @typedef {import('./format.js').Lesson} Lesson
 * @typedef {import('./store.js').LessonStore} LessonStore
 */

/** Collection of the research base that holds the lessons. */
export const LESSONS_COLLECTION = 'lessons';
/** Marks the sources that belong to this module; people may put sources of their own into the same collection. */
/** How a lesson's copy in the research base is named: `lesson:<id>`. */
export const URI_PREFIX = 'lesson:';
const PAGE = 500;
/** More lessons than this never fit into a prompt. */
export const MAX_PER_BUILD = 20;
const DEFAULTS = DEFAULT_SETTINGS['lessons.defaults'];

/**
 * @param {Pick<Services, 'db' | 'paths' | 'clock' | 'research'> & { logger: Pick<Services['logger'], 'warn'> }} deps
 * @returns {LessonStore}
 */
export function createLessonService({ db, paths, clock, research, logger }) {
  const store = createLessonStore({
    db, clock, logger, builtinDir: path.join(paths.root, 'knowledge', 'lessons'), onChange: () => sync(),
  });

  /** The research base is a copy: when it cannot be written, the lessons work all the same. */
  function sync() {
    try {
      syncResearch(store.active(), research);
    } catch (err) {
      logger.warn(
        `The lessons could not be copied into the research base; builds use them all the same. ${errorMessage(err)}`,
      );
    }
  }

  sync();
  return store;
}

/**
 * The lesson store of an app. Tests and older code build partial service objects, so it can be missing.
 * @param {object} services
 * @returns {LessonStore | undefined}
 */
export function lessonStoreOf(services) {
  return /** @type {{ lessons?: LessonStore }} */ (services).lessons;
}

/**
 * Make the research base hold exactly the given lessons, and leave everything alone that is already right.
 * @param {readonly Lesson[]} lessons the active ones
 * @param {Pick<ResearchBase, 'addText' | 'listSources' | 'removeSource'>} research
 * @returns {{ added: number, removed: number }}
 */
export function syncResearch(lessons, research) {
  // The same text as the research base stores, so that the hashes can be compared.
  const wanted = new Map(lessons.map((lesson) => {
    const text = /** @type {string & { toWellFormed(): string }} */ (renderLesson(lesson)).toWellFormed()
      .replaceAll('\0', '').trim();
    return [sha256(text), { lesson, text }];
  }));
  let removed = 0;
  for (const source of allSources(research)) {
    if (wanted.delete(source.contentHash) || !source.uri.startsWith(URI_PREFIX)) continue;
    if (research.removeSource(source.id)) removed += 1;
  }
  for (const { lesson, text } of wanted.values()) {
    research.addText({
      title: lesson.title,
      text,
      uri: `${URI_PREFIX}${lesson.id}`,
      collection: LESSONS_COLLECTION,
      meta: { lessonId: lesson.id, tags: lesson.applies, severity: lesson.severity },
    });
  }
  return { added: wanted.size, removed };
}

/** @param {Pick<ResearchBase, 'listSources'>} research @returns {KbSource[]} read before anything is changed */
function allSources(research) {
  /** @type {KbSource[]} */
  const sources = [];
  for (;;) {
    const page = research.listSources({ collection: LESSONS_COLLECTION, limit: PAGE, offset: sources.length });
    sources.push(...page);
    if (page.length < PAGE) return sources;
  }
}

/**
 * What a build of this request would be given, by the settings of this moment.
 * @param {LessonStore} store
 * @param {Services['settings']} settings
 * @param {{ text: string, kind?: string }} request
 */
export function previewLessons(store, settings, { text, kind }) {
  const { enabled, maxPerBuild } = getSetting(settings, 'lessons.defaults');
  const limit = Number.isInteger(maxPerBuild) ? clamp(maxPerBuild, 0, MAX_PER_BUILD) : DEFAULTS.maxPerBuild;
  const matches = store.match({ text, kind, limit }).map(({ lesson, score, why }) => ({
    id: lesson.id, title: lesson.title, severity: lesson.severity, tags: lesson.applies, score, why,
  }));
  return { enabled, matches };
}
