// @ts-check
/** Whether a set of questions has the right form. Asked before it is packed, and by a test for the packed file. */
import { checkByCode } from './code-checks.js';
import { siteOf } from './sites.js';
import { plain, quoteIn } from './text.js';
import { otherWritings } from './writings.js';

/** @typedef {import('./questions.js').Question} Question */
/** @typedef {import('./questions.js').QuestionSet} QuestionSet */

const TEXTS = /** @type {const} */ (['id', 'question', 'kind', 'split', 'checked', 'out_of_date_note']);
const SWITCHES = /** @type {const} */ (['reachable', 'smoke', 'goes_out_of_date']);

/**
 * @param {Pick<QuestionSet, 'questions' | 'calibration'>} set
 * @returns {string[]} what is wrong; the texts name ids, never a question or an answer
 */
export function checkQuestionSet({ questions, calibration }) {
  const problems = questions.flatMap((question) => checkQuestion(question).map((text) => `${question.id}: ${text}`));
  const ids = questions.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) problems.push('two questions have the same id');
  for (const { name, question_id: id, report, right, citations } of calibration.reports) {
    const say = (/** @type {string} */ text) => problems.push(`calibration report ${name}: ${text}`);
    const question = questions.find((q) => q.id === id);
    if (!question) {
      say('its question does not exist');
      continue;
    }
    const wanted = [...question.points, ...question.wrong].map((line) => line.id).sort();
    if (Object.keys(right.decisions).sort().join() !== wanted.join()) say('its right marks do not fit the question');
    for (const [line, { yes, quote }] of Object.entries(right.decisions)) {
      if (yes && !quoteIn(quote ?? '', report)) say(`${line}: the right quotation does not stand in the report`);
    }
    const checks = checkByCode({ report, citations, pages: calibration.pages }, question.question);
    const found = {
      citations_exist: `${checks.citationsExist.good}/${checks.citationsExist.of}`,
      quotes_real: `${checks.quotesReal.good}/${checks.quotesReal.of}`,
      numbers_not_in_a_quote: checks.unprovenNumbers,
      independent_sources: checks.independentSources,
    };
    if (JSON.stringify(found) !== JSON.stringify(right.code)) say('the checks by code find something else');
  }
  return problems;
}

/** @param {Question} question @returns {string[]} */
function checkQuestion(question) {
  /** @type {string[]} */
  const problems = [];
  for (const field of TEXTS) {
    if (typeof question[field] !== 'string' || question[field] === '') problems.push(`"${field}" is missing`);
  }
  for (const field of SWITCHES) {
    if (typeof question[field] !== 'boolean') problems.push(`"${field}" is not true or false`);
  }
  if (!/^[a-z0-9-]+$/.test(question.id ?? '')) problems.push('the id is used as a file name: only a-z, 0-9 and "-"');
  if (!['dev', 'held-out'].includes(question.split)) problems.push('"split" is neither dev nor held-out');
  if (question.smoke && !(question.reachable && question.split === 'dev')) {
    problems.push('a smoke question has to be reachable and dev');
  }
  const { points, wrong } = question;
  if (!Array.isArray(points) || !Array.isArray(wrong)) return [...problems, '"points" or "wrong" is missing'];
  if (points.length < 2 || points.length > 6) problems.push(`it has ${points.length} points, not 2 to 6`);
  if (!points.some(({ key }) => key)) problems.push('no point is a key point');
  if (wrong.length === 0) problems.push('no mistake is named');
  const sites = new Set(points.flatMap(({ source, also = [] }) => [source, ...also]).map(siteOf));
  if (!(question.min_sources >= 1) || sites.size < question.min_sources) {
    problems.push(`it asks for ${question.min_sources} sources, but its own answers come from ${sites.size}`);
  }
  // A pattern that does not find the text of its own point would make every report wrong. Live values come later.
  for (const { id, text, needs } of points) {
    for (const pattern of needs.filter((given) => !/\{(version|date)\}/.test(given))) {
      try {
        const fits = (/** @type {string} */ writing) => new RegExp(pattern, 'i').test(`${writing}\n${plain(writing)}`);
        if (!fits(text)) problems.push(`${id}: a pattern does not fit its own text`);
        else if (!otherWritings(text).every(fits)) {
          problems.push(`${id}: a pattern does not fit its own text when a date, a number or a unit is written in `
            + 'another way');
        }
      } catch {
        problems.push(`${id}: a pattern is not valid`);
      }
    }
  }
  return problems;
}
