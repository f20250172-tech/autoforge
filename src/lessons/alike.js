// @ts-check
/**
 * How alike two lessons are, by their words. A mechanical answer for a mechanical question: whether a proposal only
 * repeats what is already there. A repetition that slips through costs a person one look at it.
 */

/** @typedef {import('./format.js').Lesson} Lesson */
/** @typedef {Pick<Lesson, 'title' | 'rule'> & Partial<Pick<Lesson, 'mistake' | 'counterCase' | 'check'>>} Told */

/**
 * From this value on, two lessons teach the same. Measured on the lessons that come with AutoForge (see the test): two
 * different ones stay well below it, one that is told again in other words lies above it.
 */
export const SAME_LESSON = 0.5;
/** Eight words share half of themselves with anything about the same topic, so a short text counts as this long. */
const MIN_ADVICE_WORDS = 12;
const MIN_ALL_WORDS = 30;
/** Different lessons about the same software tell much of the same story, so it counts a little less than the advice. */
const STORY_WEIGHT = 0.9;

/** Words that carry no topic, and the forms that every check and rule uses. */
const FILLERS = new Set((
  'that this with from have when then than they them their there these those into only also each every never always '
  + 'must should would could does done been being were will what which while where after before about over under more most '
  + 'other same such some none your given keep make made used uses').split(' '));

/**
 * @param {Told} a @param {Told} b
 * @returns {number} 0 (nothing in common) to 1 (the same words); both ways round the same
 */
export function lessonLikeness(a, b) {
  if (plain(advice(a)) === plain(advice(b)) && plain(advice(a)) !== '') return 1;
  // The advice can be told in other words while the story stays the same, and the other way round.
  return Math.max(
    overlap(wordsOf(advice(a)), wordsOf(advice(b)), MIN_ADVICE_WORDS),
    STORY_WEIGHT * overlap(wordsOf(everything(a)), wordsOf(everything(b)), MIN_ALL_WORDS),
  );
}

/** @param {Told} lesson */
const advice = ({ title, rule }) => [title, ...rule].join(' ');
/** @param {Told} lesson */
const everything = ({ mistake = '', counterCase = '', check = [], ...lesson }) =>
  [advice(lesson), mistake, counterCase, ...check].join(' ');

/** Letters and digits only: spelling, spaces and punctuation make no other lesson. @param {string} text */
function plain(text) {
  return (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
}

/** @param {string} text @returns {Set<string>} */
function wordsOf(text) {
  const words = plain(text).match(/[\p{L}\p{N}]{4,}/gu) ?? [];
  // Five letters stand for a word and its forms: "session" and "sessions", "deleted" and "deletion".
  return new Set(words.filter((word) => !FILLERS.has(word)).map((word) => word.slice(0, 5)));
}

/**
 * How much of the shorter text is in the longer one; a very short text is measured against the longer one, so that a
 * few common words do not make it a part of everything.
 * @param {Set<string>} a @param {Set<string>} b @param {number} min
 */
function overlap(a, b, min) {
  const shared = [...a].filter((word) => b.has(word)).length;
  if (shared === 0) return 0;
  const shorter = Math.min(a.size, b.size);
  return shared / Math.max(shorter, Math.min(min, Math.max(a.size, b.size)));
}
