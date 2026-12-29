// @ts-check
/** The set of questions: its form, reading it, and the facts of a question that change with time. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConfigError, NotFoundError } from '../../core/errors.js';
import { sha256, stableStringify } from '../../core/util.js';
import { unpack } from './pack.js';

/**
 * @typedef {object} Point a fact that a right report states
 * @property {string} id p1, p2 ...
 * @property {string} text
 * @property {boolean} key without it the answer is not right
 * @property {string[]} needs patterns that all have to be found in the report; empty when there is no hard value
 * @property {string} source where it was found
 * @property {string} quote the proof on that page
 * @property {string[]} [also] other pages that say the same
 *
 * @typedef {{ id: string, text: string }} Mistake w1, w2 ...
 *
 * @typedef {object} Question
 * @property {string} id
 * @property {string} question
 * @property {string} kind
 * @property {boolean} reachable whether its sources can be opened without a web search
 * @property {'dev' | 'held-out'} split `held-out`: nobody looks at its single reports, only at the sum
 * @property {boolean} smoke
 * @property {number} min_sources independent sources that a good report has
 * @property {Point[]} points
 * @property {Mistake[]} wrong
 * @property {string} checked day on which somebody looked at the sources, YYYY-MM-DD
 * @property {boolean} goes_out_of_date
 * @property {string} out_of_date_note
 * @property {{ url: string, version: string }} [live] a register that knows today's values of {version} and {date};
 *   `version` is the path to the number in its answer
 *
 * @typedef {object} CalibrationReport a made-up report for which the right marks are known
 * @property {string} name
 * @property {string} question_id
 * @property {string} trap
 * @property {string} report
 * @property {Array<{ n: number, url: string, quote: string }>} citations
 * @property {{ decisions: Record<string, { yes: boolean, quote?: string }>, points_score: number, passes: boolean,
 *   code: Record<string, unknown> }} right
 *
 * @typedef {object} QuestionSet
 * @property {Question[]} questions
 * @property {{ reports: CalibrationReport[], pages: Record<string, string> }} calibration
 * @property {string} fingerprint two measurements can only be compared when it is the same
 */

export const PACKED_FILE = fileURLToPath(new URL('./questions.packed', import.meta.url));

/** @param {string} [file] @returns {QuestionSet} */
export function readQuestionSet(file = PACKED_FILE) {
  if (!fs.existsSync(file)) throw new NotFoundError(`the packed questions (${file})`);
  return asQuestionSet(unpack(fs.readFileSync(file, 'utf8')));
}

/** @param {any} data @returns {QuestionSet} */
export function asQuestionSet(data) {
  if (!Array.isArray(data?.questions) || !Array.isArray(data?.calibration?.reports)) {
    throw new ConfigError('The file with the questions does not have the right form.');
  }
  const { questions, calibration } = data;
  return { questions, calibration, fingerprint: sha256(stableStringify({ questions, calibration })).slice(0, 16) };
}

/** @param {QuestionSet} set @param {string} id @returns {Question} */
export function questionById(set, id) {
  const question = set.questions.find((q) => q.id === id);
  if (!question) throw new NotFoundError(`question "${id}"`);
  return question;
}

/** @typedef {{ version: string, date: string }} LiveValues */

/**
 * The values of this moment, for a question whose answer changes.
 * @param {Question} question
 * @param {{ fetchImpl?: typeof fetch, signal?: AbortSignal }} [options]
 * @returns {Promise<LiveValues | null>} null: the question has none
 */
export async function readLiveValues({ live }, { fetchImpl = fetch, signal } = {}) {
  if (!live) return null;
  const limits = [AbortSignal.timeout(60_000), ...(signal ? [signal] : [])];
  const response = await fetchImpl(live.url, {
    headers: { accept: 'application/json' }, signal: AbortSignal.any(limits),
  });
  if (!response.ok) throw new ConfigError(`The register for today's value answered with status ${response.status}.`);
  const register = /** @type {any} */ (await response.json());
  const version = live.version.split('.').reduce((value, key) => value?.[key], register);
  const time = register?.time?.[version];
  if (typeof version !== 'string' || typeof time !== 'string') {
    throw new ConfigError("The register for today's value answered in a form that is not known.");
  }
  return { version, date: time.slice(0, 10) };
}

/**
 * @param {Question} question
 * @param {LiveValues | null} values
 * @returns {Question} with the values in the place of {version} and {date}
 */
export function withLiveValues(question, values) {
  if (!values) return question;
  const { version, date } = values;
  const fill = (/** @type {string} */ text) => text.replaceAll('{version}', version).replaceAll('{date}', date);
  const fillPattern = (/** @type {string} */ pattern) => pattern
    .replaceAll('{version}', version.replace(/[.+*?^$()[\]{}|\\]/g, '\\$&'))
    .replaceAll('{date}', datePattern(date));
  return {
    ...question,
    points: question.points.map((point) => ({
      ...point, text: fill(point.text), quote: fill(point.quote), needs: point.needs.map(fillPattern),
    })),
  };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * @param {string} date 2031-02-07
 * @returns {string} a pattern that also finds "7 February 2031", "Feb. 7th, 2031", "07.02.2031" and "2/7/2031"
 */
export function datePattern(date) {
  const [year, ...rest] = date.split('-');
  const [month, day] = rest.map(Number);
  const name = `${MONTHS[month - 1]}\\w*\\.?`;
  const number = `0?${day}(st|nd|rd|th)?`;
  return `(${date}|\\b${number}[ .]*(of )?${name},? ${year}|${name} (the )?${number},? ${year}`
    + `|\\b0?${day}[./]0?${month}[./]${year}|\\b0?${month}/0?${day}/${year})`;
}
