// @ts-check
/**
 * Matched lessons as text for a model. A lesson is given whole or not at all: half a rule, or a rule without its
 * counter-case, teaches the opposite of what was learned.
 */
import { matchLessons } from './match.js';

/**
 * @typedef {import('./format.js').Lesson} Lesson
 * @typedef {import('./match.js').LessonMatch} LessonMatch
 */

const SPEC_INTRO =
  'LESSONS from earlier, similar software. Follow the rules that apply, and copy the checks that apply into the ' +
  'acceptance criteria:';
const FILE_INTRO = 'LESSONS from earlier, similar software that concern this file. Follow the rules that apply:';
const TEST_FILE_INTRO =
  'LESSONS from earlier, similar software that concern what this file tests. Write a test for each check that ' +
  'applies and that the specification supports:';
const REVIEW_INTRO =
  'LESSONS from earlier, similar software. Check each one that applies. "But" names who an over-strict ' +
  'version hurts: do not demand that version.';

/**
 * For the model that writes a specification.
 * @param {readonly LessonMatch[]} matches best first
 * @param {{ maxChars?: number }} [options]
 * @returns {string} '' when there is nothing to say
 */
export function lessonsForSpec(matches, { maxChars = 3500 } = {}) {
  return assemble(SPEC_INTRO, matches, maxChars, (lesson) =>
    [
      `[${lesson.id}] ${lesson.title}`,
      'Rules:',
      ...lesson.rule.map(bullet),
      'Checks:',
      ...lesson.check.map(bullet),
    ].join('\n'),
  );
}

/**
 * For the model that writes one file: only the lessons that match its path and purpose.
 * @param {readonly LessonMatch[]} matches the lessons of the whole build
 * @param {{ path: string, purpose?: string }} file
 * @param {{ maxChars?: number, part?: 'rules' | 'checks' }} [options] `part`: the rules for code that is written
 *   (default), or the checks for a test file
 * @returns {string} '' when none concerns the file
 */
export function lessonsForFile(matches, { path, purpose = '' }, { maxChars = 1200, part = 'rules' } = {}) {
  // "src/rateLimit.js" is about a "rate limit"; the path as written is kept for names like "WhatsApp".
  const text = `${path} ${path.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')}\n${purpose}`;
  const lessons = matches.map((match) => match.lesson);
  const relevant = matchLessons(lessons, { text, limit: lessons.length, forFile: true });
  return assemble(part === 'checks' ? TEST_FILE_INTRO : FILE_INTRO, relevant, maxChars, (lesson) =>
    [`[${lesson.id}] ${lesson.title}`, ...(part === 'checks' ? lesson.check : lesson.rule).map(bullet)].join('\n'),
  );
}

/**
 * A checklist for the model that reviews the software.
 * @param {readonly LessonMatch[]} matches best first
 * @param {{ maxChars?: number }} [options]
 * @returns {string} '' when there is nothing to check
 */
export function lessonsForReview(matches, { maxChars = 2500 } = {}) {
  return assemble(REVIEW_INTRO, matches, maxChars, (lesson) =>
    `- [${lesson.id}] ${oneLine(lesson.rule.map(sentence).join(' '))}\n  But: ${oneLine(lesson.counterCase)}`,
  );
}

/**
 * Lessons are dropped from the end, the weakest match first. One that is larger than the whole budget is passed over,
 * so that it does not push out all the others.
 * @param {string} intro
 * @param {readonly LessonMatch[]} matches
 * @param {number} maxChars
 * @param {(lesson: Lesson) => string} render
 * @returns {string}
 */
function assemble(intro, matches, maxChars, render) {
  let text = intro;
  for (const { lesson } of matches) {
    const block = `\n\n${render(lesson)}`;
    if (intro.length + block.length > maxChars) continue;
    if (text.length + block.length > maxChars) break;
    text += block;
  }
  return text === intro ? '' : text;
}

/** @param {string} text @returns {string} */
function bullet(text) {
  return `- ${oneLine(text)}`;
}

/** @param {string} text @returns {string} ends like a sentence, so that rules can stand in one line */
function sentence(text) {
  return /[.!?:;]["')\]]*$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;
}

/** @param {string} text @returns {string} */
function oneLine(text) {
  return text.replace(/\s+/g, ' ').trim();
}
