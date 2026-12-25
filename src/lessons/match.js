// @ts-check
/**
 * Which lessons concern a build. Deterministic and without a model, so that a build can be repeated and a person can
 * see why a lesson was used.
 *
 * The score of a lesson, from the largest part to the smallest: the topics it shares with the request (a rare topic
 * says more than a common one, and each further topic says less than the one before), how much it hurts to ignore the
 * lesson, and the words both use.
 */
import { ValidationError } from '../core/errors.js';
import { LESSON_KINDS, LESSON_SEVERITIES } from './format.js';
import { inferTags, meaningfulWords, takesInput } from './topics.js';

export { inferTags };

/**
 * @typedef {import('./format.js').Lesson} Lesson
 * @typedef {{ lesson: Lesson, score: number, why: string[] }} LessonMatch
 * @typedef {{ text?: string, kind?: string, tags?: string[], limit?: number }} MatchOptions
 */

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
/** Without a shared topic one common word is a coincidence: this many are needed, at least one of them in the title. */
const MIN_WORDS_WITHOUT_TAG = 3;
const DEFAULT_LIMIT = 8;
const MAX_WORDS_SHOWN = 6;
/** Lessons with the same main topic are often variations of one insight: more of them only follow after the others. */
const MAX_PER_FAMILY = 3;

/** Software of these kinds is about a topic by its nature, whether its description says so or not. */
const TOPIC_OF_KIND = /** @type {Record<string, string>} */ ({
  cli: 'cli', capability: 'capabilities', workflow: 'workflows',
});

/**
 * @param {readonly Lesson[]} lessons
 * @param {MatchOptions} options `kind` is the kind of software that is built; without it (or with `any`) lessons of
 *   every kind are considered. `tags` are topics known from elsewhere, added to those found in `text`.
 * @returns {LessonMatch[]} best first; of one family (same first tag) at most three stand before the other lessons,
 *   so the scores are not always descending
 */
export function matchLessons(lessons, { text = '', kind, tags = [], limit = DEFAULT_LIMIT }) {
  if (kind !== undefined && !LESSON_KINDS.includes(kind)) {
    // Every lesson for "web" would silently be left out of the build of an "app".
    throw new ValidationError(`Lessons know no software kind "${kind}". Use one of: ${LESSON_KINDS.join(', ')}.`);
  }
  const wanted = Math.max(0, Math.trunc(limit) || 0);
  const topics = new Set([...tags, ...inferTags(text), ...(kind && TOPIC_OF_KIND[kind] ? [TOPIC_OF_KIND[kind]] : [])]);
  const words = meaningfulWords(text);
  const isWebWithInput = kind === 'web' && takesInput(text, topics);
  const candidates = lessons.filter(
    ({ kinds }) => kind === undefined || kind === 'any' || kinds.includes(kind) || kinds.includes('any'),
  );
  const tagPoints = rarityPoints(candidates);

  /** @type {Array<LessonMatch & { baseline: boolean }>} */
  const matches = [];
  for (const lesson of candidates) {
    const baseline = isWebWithInput && isBaseline(lesson);
    const match = scoreLesson(lesson, { topics, words, tagPoints, baseline });
    if (match) matches.push({ ...match, baseline });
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
 * The lessons that every website with input needs: how a form is received (http) or how what was typed is shown (ui).
 * @param {Lesson} lesson
 */
function isBaseline({ applies }) {
  return applies.includes('forms') && (applies.includes('http') || applies.includes('ui'));
}

/**
 * @template {LessonMatch & { baseline: boolean }} T
 * @param {T[]} matches best first
 * @param {number} limit
 * @returns {T[]}
 */
function select(matches, limit) {
  /** @type {Map<string, number>} */
  const seen = new Map();
  /** @type {T[]} */
  const first = [];
  /** @type {T[]} */
  const later = [];
  /** @param {T} match @returns {number} how many of its family were counted before it */
  const count = ({ lesson: { applies: [family] } }) => {
    const before = seen.get(family) ?? 0;
    seen.set(family, before + 1);
    return before;
  };
  // The baseline has its place in any case, so it is counted before the others of its family.
  for (const match of matches) if (match.baseline) count(match);
  for (const match of matches) (match.baseline || count(match) < MAX_PER_FAMILY ? first : later).push(match);
  const ordered = [...first, ...later];
  const chosen = ordered.slice(0, limit);
  // The baseline stays in, at the end, however many other lessons fit; but never as more than half of the list.
  const left = ordered.slice(limit).filter((match) => match.baseline).slice(0, Math.floor(limit / 2));
  if (left.length === 0) return chosen;
  const kept = new Set(chosen.filter((match) => !match.baseline).slice(0, -left.length));
  return [...chosen.filter((match) => match.baseline || kept.has(match)), ...left];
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
 * @param {Lesson} lesson
 * @param {{ topics: Set<string>, words: Set<string>, tagPoints: (tag: string) => number, baseline: boolean }} request
 * @returns {LessonMatch | null} null when the lesson has nothing to do with the build
 */
function scoreLesson(lesson, { topics, words, tagPoints, baseline }) {
  const sharedTags = lesson.applies.filter((tag) => topics.has(tag));
  const titleWords = meaningfulWords(lesson.title);
  const bodyWords = meaningfulWords([lesson.mistake, ...lesson.rule].join(' '));
  const inTitle = [...titleWords].filter((word) => words.has(word));
  const inBody = [...bodyWords].filter((word) => words.has(word) && !titleWords.has(word));
  const sharedWords = [...inTitle, ...inBody];
  const isCoincidence = inTitle.length === 0 || sharedWords.length < MIN_WORDS_WITHOUT_TAG;
  if (sharedTags.length === 0 && !baseline && isCoincidence) return null;

  const why = [];
  if (sharedTags.length > 0) why.push(`is about the same topics: ${sharedTags.join(', ')}`);
  if (baseline) why.push('concerns every website that people type something into');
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
