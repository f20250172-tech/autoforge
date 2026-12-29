// @ts-check
/** The questions as files that a person can read and change: written and read by `bin/measure-questions.js`. */
import fs from 'node:fs';
import path from 'node:path';
import { ConfigError, NotFoundError, errorMessage } from '../../core/errors.js';
import { plain, quoteIn } from './text.js';
import { readLiveValues, withLiveValues } from './questions.js';

/** @typedef {import('./questions.js').QuestionSet} QuestionSet */
/** @typedef {import('./questions.js').CalibrationReport} CalibrationReport */

const QUESTIONS = 'questions.json';
const CALIBRATION = 'calibration';
const PAGES = 'pages.json';

/** @param {string} file @param {unknown} value */
function write(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

/** @param {string} file @returns {any} */
function read(file) {
  if (!fs.existsSync(file)) throw new NotFoundError(`the file ${file}`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new ConfigError(`${file} is no valid JSON: ${errorMessage(err)}`);
  }
}

/**
 * @param {string} dir
 * @param {Pick<QuestionSet, 'questions' | 'calibration'>} set
 */
export function writeUnpacked(dir, { questions, calibration }) {
  fs.mkdirSync(path.join(dir, CALIBRATION), { recursive: true });
  // Also when the folder is given another name than the one that the repository ignores.
  fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
  write(path.join(dir, QUESTIONS), questions);
  write(path.join(dir, CALIBRATION, PAGES), calibration.pages);
  for (const { name, ...report } of calibration.reports) write(path.join(dir, CALIBRATION, `${name}.json`), report);
}

/** @param {string} dir @returns {Pick<QuestionSet, 'questions' | 'calibration'>} */
export function readUnpacked(dir) {
  const questions = read(path.join(dir, QUESTIONS));
  const pages = read(path.join(dir, CALIBRATION, PAGES));
  const names = fs.readdirSync(path.join(dir, CALIBRATION)).filter((file) => /^\d.*\.json$/.test(file)).sort();
  /** @type {CalibrationReport[]} */
  const reports = names.map((file) => {
    const { made_up: _madeUp, ...report } = read(path.join(dir, CALIBRATION, file));
    return { name: path.basename(file, '.json'), ...report };
  });
  return { questions, calibration: { reports, pages } };
}

/**
 * Opens the page of every point and looks for its proof. Pages change, and a question whose answer is no longer true
 * makes a good bot look bad.
 * @param {QuestionSet['questions']} questions
 * @param {{ fetchImpl?: typeof fetch, say: (text: string) => void }} options
 * @returns {Promise<{ proven: number, notOpened: number, problems: string[] }>}
 */
export async function checkProofs(questions, { fetchImpl = fetch, say }) {
  const result = { proven: 0, notOpened: 0, problems: /** @type {string[]} */ ([]) };
  /** @type {Map<string, string | null>} */
  const pages = new Map();
  const open = async (/** @type {string} */ url) => {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
      return response.ok ? await response.text() : null;
    } catch {
      return null;
    }
  };
  for (const question of questions) {
    say(question.id);
    const today = withLiveValues(question, await readLiveValues(question, { fetchImpl }).catch(() => null));
    for (const { id, source, quote } of today.points) {
      if (!pages.has(source)) pages.set(source, await open(source));
      const page = pages.get(source);
      if (typeof page !== 'string') result.notOpened += 1;
      else if (isProof(quote, page)) result.proven += 1;
      else result.problems.push(`${question.id} ${id}: its proof is not in the text of the page`);
    }
  }
  return result;
}

/**
 * A proof from a register may end within a time, such as `2026-01-02T`. A person wrote it, so it may be cut; a
 * quotation in a report may not.
 * @param {string} quote @param {string} page
 */
const isProof = (quote, page) => quoteIn(quote, page) || plain(page).includes(plain(quote));
