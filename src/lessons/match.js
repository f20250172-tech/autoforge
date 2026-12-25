// @ts-check
/**
 * Which lessons concern a build. Deterministic and without a model, so that a build can be repeated and a person can
 * see why a lesson was used.
 *
 * Few lessons that fit are worth more than many: a model follows what it is given, also where it does harm. So a lesson
 * is given only when the request is about its main topic, the first in its list, and
 *   - that topic says enough by itself (sign-in, WhatsApp, webhooks), or
 *   - the request is about every topic of the lesson, or
 *   - a second sign confirms it: another of its topics named by another word, three of its topics, or common words.
 * How many a build may get at most is a ceiling and never a target.
 *
 * Among those that fit, the score decides, from the largest part to the smallest: the topics it shares with the request
 * (a rare topic says more than a common one, and each further topic says less than the one before), how much it hurts
 * to ignore the lesson, and the words both use.
 */
import { ValidationError } from '../core/errors.js';
import { LESSON_KINDS, LESSON_SEVERITIES } from './format.js';
import { LIMITED_PLACES, describesWebsite, findTopics, inferTags, isOnlyLookedAt, meaningfulWords } from './topics.js';

export { inferTags, isOnlyLookedAt };

/**
 * @typedef {import('./format.js').Lesson} Lesson
 * @typedef {{ lesson: Lesson, score: number, why: string[] }} LessonMatch
 * @typedef {{ text?: string, kind?: string, tags?: string[], limit?: number, forFile?: boolean }} MatchOptions
 *   `forFile`: the lessons were already chosen for the build, and `text` describes one of its files: one shared topic is
 *   enough, and words have their technical meaning
 * @typedef {LessonMatch & { baseline: boolean, clear: boolean }} Ranked `clear`: see `isClear`
 * @typedef {{ topics: Map<string, Set<string>>, words: Set<string>, tagPoints: (tag: string) => number,
 *   baseline: boolean, forFile: boolean }} Request
 */

/**
 * Topics that most software touches in some way. Alone they say too little about what is built: a page for customers is
 * not yet a page where customers are deleted, merged or written to.
 */
const BROAD_TOPICS = new Set([
  'customer-data', 'orders', 'forms', 'chat', 'privacy', 'messaging', 'rate-limits', 'admin', 'http', 'ui', 'files',
  'web-content',
]);
/**
 * Lessons for people who build tools: test runners, plug-in systems, job queues, model routers. Words in common are no
 * reason to give one to a shop.
 */
const TOOL_TOPICS = new Set(['testing', 'verification', 'model-routing', 'capabilities', 'workflows']);
/** So many shared topics fit together by more than chance, even when one word ("newsletter") names them all. */
const MANY_TOPICS = 3;

/** A topic that every lesson has; one that a single lesson has counts twice as much. */
const TAG_POINTS = 10;
/** What the first, second and every further shared topic counts: broad lessons with many tags must not always win. */
const TAG_SHARES = [1, 0.7, 0.5];
/** The first tag says what a lesson is mainly about. */
const MAIN_TOPIC_POINTS = 3;
/** Together less than any further shared topic (5) or, with the words, than a first one (10). */
const SEVERITY_POINTS = { high: 3, medium: 1.5, low: 0 };
const BASELINE_POINTS = 10;
const TITLE_WORD_POINTS = 2;
const BODY_WORD_POINTS = 1;
const MAX_WORD_POINTS = 6;
/** One common word is a coincidence: this many are needed, and so many of them in the title. */
const WORDS_AS_SECOND_SIGN = { all: 2, inTitle: 1 };
const WORDS_WITHOUT_TOPIC = { all: 3, inTitle: 2 };
/** The words of a file's purpose are few. */
const WORDS_FOR_FILE = { all: 3, inTitle: 1 };
const DEFAULT_LIMIT = 8;
const MAX_WORDS_SHOWN = 6;
/** Lessons with the same main topic are often variations of one insight: more of them only follow after the others. */
const MAX_PER_FAMILY = 3;
/**
 * A prompt has room for four or five lessons and is cut from the end, so the order decides what a model reads. First the
 * best lesson of each topic that says enough by itself: a shop with Stripe hears about webhooks before the many lessons
 * that fit any shop. So many stand before the ones that every website needs, and all others after them.
 */
const MAX_IN_FRONT = 2;

/**
 * @param {readonly Lesson[]} lessons
 * @param {MatchOptions} options `kind` is the kind of software that is built; without it (or with `any`) lessons of
 *   every kind are considered. `tags` are topics known from elsewhere, added to those found in `text`.
 * @returns {LessonMatch[]} the most important first, see `MAX_IN_FRONT`; of one family (same first tag) at most three
 *   stand before the other lessons, so the scores are not always descending
 */
export function matchLessons(lessons, { text = '', kind, tags = [], limit = DEFAULT_LIMIT, forFile = false }) {
  if (kind !== undefined && !LESSON_KINDS.includes(kind)) {
    // Every lesson for "web" would silently be left out of the build of an "app".
    throw new ValidationError(`Lessons know no software kind "${kind}". Use one of: ${LESSON_KINDS.join(', ')}.`);
  }
  const wanted = Math.max(0, Math.trunc(limit) || 0);
  const topics = findTopics(text, { technical: forFile });
  // Known from elsewhere, so each one is a sign of its own.
  for (const tag of tags) topics.set(tag, new Set([...(topics.get(tag) ?? []), `topic ${tag}`]));
  const words = meaningfulWords(text);
  // "At most 12 places" is a sign for lessons about forms only, see `LIMITED_PLACES`.
  const isAboutPlaces = [...(topics.get('rate-limits') ?? [])].join() === LIMITED_PLACES;
  const otherTopics = isAboutPlaces ? new Map([...topics].filter(([tag]) => tag !== 'rate-limits')) : topics;
  const isAnyKind = kind === undefined || kind === 'any';
  const isLookedAt = (kind === 'web' || isAnyKind) && !forFile && isOnlyLookedAt(text);
  const isWebsite = !forFile && !isLookedAt && (kind === 'web' || (isAnyKind && describesWebsite(text)));
  const candidates = lessons.filter(
    ({ applies, kinds }) => (isAnyKind || kinds.includes(/** @type {string} */ (kind)) || kinds.includes('any'))
      // Where nobody types anything, a lesson about what is typed only leads to a form that nobody asked for.
      && !(isLookedAt && applies.includes('forms')),
  );
  const tagPoints = rarityPoints(candidates);

  /** @type {Array<Ranked>} */
  const matches = [];
  for (const lesson of candidates) {
    const baseline = isWebsite && isBaseline(lesson);
    const [main] = lesson.applies;
    const named = main === 'forms' ? topics : otherTopics;
    const match = scoreLesson(lesson, { topics: named, words, tagPoints, baseline, forFile });
    if (match) matches.push({ ...match, baseline, clear: isClear(main, named) });
  }
  matches.sort(
    (a, b) =>
      b.score - a.score ||
      LESSON_SEVERITIES.indexOf(a.lesson.severity) - LESSON_SEVERITIES.indexOf(b.lesson.severity) ||
      (a.lesson.id < b.lesson.id ? -1 : 1),
  );
  return select(matches, wanted).map(({ lesson, score, why }) => ({ lesson, score, why }));
}

/**
 * The lessons that every website needs where people do something: how a form is received (http), or how what was typed
 * is shown (ui).
 * @param {Lesson} lesson
 */
function isBaseline({ applies }) {
  return applies.includes('forms') && (applies.includes('http') || applies.includes('ui'));
}

/**
 * Whether a topic says enough by itself and is really asked for: a word names it that names no other topic. "WhatsApp"
 * is also about messages and phone numbers, and must not take a place in front for each of them.
 * @param {string} topic @param {Map<string, Set<string>>} topics
 */
function isClear(topic, topics) {
  if (BROAD_TOPICS.has(topic)) return false;
  return [...(topics.get(topic) ?? [])].some((word) => [...topics.values()].filter((words) => words.has(word)).length === 1);
}

/**
 * @param {Ranked[]} matches best first
 * @param {number} limit
 * @returns {Ranked[]}
 */
function select(matches, limit) {
  /** @type {Map<string, number>} */
  const seen = new Map();
  /** @type {Ranked[]} */
  const first = [];
  /** @type {Ranked[]} */
  const later = [];
  /** @param {Ranked} match @returns {number} how many of its family were counted before it */
  const count = ({ lesson: { applies: [family] } }) => {
    const before = seen.get(family) ?? 0;
    seen.set(family, before + 1);
    return before;
  };
  // The baseline has its place in any case, so it is counted before the others of its family.
  for (const match of matches) if (match.baseline) count(match);
  for (const match of matches) (match.baseline || count(match) < MAX_PER_FAMILY ? first : later).push(match);

  const clear = first.filter((match, i) => match.clear && !match.baseline
    && first.findIndex(({ baseline, lesson }) => !baseline && lesson.applies[0] === match.lesson.applies[0]) === i);
  const ordered = [...new Set([...clear.slice(0, MAX_IN_FRONT), ...first, ...later])];

  // The baseline stays in, however many other lessons fit; but never as more than half of the list.
  const basic = ordered.filter((match) => match.baseline).slice(0, Math.max(1, Math.floor(limit / 2)));
  const others = ordered.filter((match) => !match.baseline).slice(0, Math.max(0, limit - basic.length));
  const chosen = ordered.filter((match) => basic.includes(match) || others.includes(match)).slice(0, limit);
  const rest = chosen.slice(MAX_IN_FRONT);
  return [
    ...chosen.slice(0, MAX_IN_FRONT), ...rest.filter((match) => match.baseline), ...rest.filter((match) => !match.baseline),
  ];
}

/**
 * What sharing a tag is worth, by how few of the lessons have it.
 * @param {readonly Lesson[]} lessons
 * @returns {(tag: string) => number} from TAG_POINTS to twice as much
 */
function rarityPoints(lessons) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const { applies } of lessons) for (const tag of applies) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const total = lessons.length;
  return (tag) => (total < 2 ? TAG_POINTS : TAG_POINTS * (1 + Math.log(total / (counts.get(tag) ?? 1)) / Math.log(total)));
}

/**
 * Whether a lesson fits the request; see the top of this file.
 * @param {Lesson} lesson @param {string[]} sharedTags @param {{ all: number, inTitle: number }} sharedWords
 * @param {Request} request
 */
function fits({ applies }, sharedTags, sharedWords, { topics, forFile }) {
  const enough = (/** @type {{ all: number, inTitle: number }} */ { all, inTitle }) =>
    sharedWords.all >= all && sharedWords.inTitle >= inTitle;
  if (forFile) return sharedTags.length > 0 || enough(WORDS_FOR_FILE);
  const [main] = applies;
  if (!topics.has(main)) return !TOOL_TOPICS.has(main) && enough(WORDS_WITHOUT_TOPIC);
  if (!BROAD_TOPICS.has(main) || sharedTags.length === applies.length || sharedTags.length >= MANY_TOPICS) return true;
  const signs = new Set(sharedTags.flatMap((tag) => [...(topics.get(tag) ?? [])]));
  return (sharedTags.length > 1 && signs.size > 1) || enough(WORDS_AS_SECOND_SIGN);
}

/**
 * @param {Lesson} lesson
 * @param {Request} request
 * @returns {LessonMatch | null} null when the lesson has nothing to do with the build
 */
function scoreLesson(lesson, request) {
  const { topics, words, tagPoints, baseline } = request;
  const sharedTags = lesson.applies.filter((tag) => topics.has(tag));
  const titleWords = meaningfulWords(lesson.title);
  const bodyWords = meaningfulWords([lesson.mistake, ...lesson.rule].join(' '));
  const inTitle = [...titleWords].filter((word) => words.has(word));
  const inBody = [...bodyWords].filter((word) => words.has(word) && !titleWords.has(word));
  const sharedWords = [...inTitle, ...inBody];
  // A word that already named a topic is not a second sign.
  const naming = [...topics.values()].flatMap((names) => [...names]).join(' ');
  const isNew = (/** @type {string} */ word) => !naming.includes(word);
  const count = { all: sharedWords.filter(isNew).length, inTitle: inTitle.filter(isNew).length };
  if (!baseline && !fits(lesson, sharedTags, count, request)) return null;

  const why = [];
  if (sharedTags.length > 0) why.push(`is about the same topics: ${sharedTags.join(', ')}`);
  if (baseline) why.push('concerns every website where people do more than look');
  if (sharedWords.length > 0) {
    const more = sharedWords.length - MAX_WORDS_SHOWN;
    why.push(
      `uses the same words: ${sharedWords.slice(0, MAX_WORDS_SHOWN).join(', ')}${more > 0 ? ` and ${more} more` : ''}`,
    );
  }
  if (lesson.severity === 'high') why.push('does much harm when it is ignored');

  const topicPoints = sharedTags
    .map(tagPoints)
    .sort((a, b) => b - a)
    .reduce((sum, points, i) => sum + points * TAG_SHARES[Math.min(i, TAG_SHARES.length - 1)], 0);
  const score =
    topicPoints +
    (topics.has(lesson.applies[0]) ? MAIN_TOPIC_POINTS : 0) +
    (sharedTags.length === 0 && baseline ? BASELINE_POINTS : 0) +
    SEVERITY_POINTS[lesson.severity] +
    Math.min(MAX_WORD_POINTS, inTitle.length * TITLE_WORD_POINTS + inBody.length * BODY_WORD_POINTS);
  return { lesson, score: Math.round(score * 10) / 10, why };
}
