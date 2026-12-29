// @ts-check
/**
 * May this model be a judge? It marks six made-up reports for which the right marks are known.
 *
 * They were made to catch the known weaknesses: one is long, tidy and wrong, one short and right in other words, one
 * half right, one denies the truth that it quotes. Without this step a model that says "yes" to everything would make
 * every version of the bot look strong.
 */
import { judgeReport, marksFor } from './judge.js';
import { questionById } from './questions.js';

/**
 * @typedef {import('./judge.js').Judgement} Judgement
 * @typedef {import('./questions.js').QuestionSet} QuestionSet
 *
 * @typedef {object} Calibration
 * @property {boolean} passes
 * @property {number} decisions
 * @property {number} right
 * @property {string[]} wrongYes "report 2: p1"
 * @property {string[]} wrongNo
 * @property {number} caught wrong yes that the checks by code turned into no
 * @property {number} calls
 * @property {string[]} models as they named themselves
 * @property {Array<{ name: string, score: number, rightScore: number }>} reports
 */

/**
 * Not to be lowered when no model passes: then the marks come from the hard values alone, and that is said.
 *
 * By calculation a judge that is right in 95 of 100 cases passes 82 times of 100, one with 90 passes 46 times, one
 * with 80 passes 7 times. So one lucky pass proves nothing, and each calibration is kept.
 */
export const PASS_MARK = Object.freeze({ wrongYes: 1, wrongNo: 2 });

/**
 * @param {import('../../types.js').LlmRouter} llm that asks only this judge
 * @param {QuestionSet} set
 * @param {{ signal?: AbortSignal, done?: Record<string, Judgement>,
 *   onReport?: (name: string, judgement: Judgement) => void | Promise<void> }} [options] `done`: reports that were
 *   marked before a stop, by name; they are not asked again
 * @returns {Promise<Calibration>}
 */
export async function calibrateJudge(llm, set, { signal, done = {}, onReport } = {}) {
  /** @type {Record<string, Judgement>} */
  const judgements = { ...done };
  for (const { name, question_id: id, report } of set.calibration.reports) {
    if (judgements[name]) continue;
    judgements[name] = await judgeReport(llm, questionById(set, id), report, { signal });
    await onReport?.(name, judgements[name]);
  }
  return calibrationResult(set, judgements);
}

/**
 * @param {QuestionSet} set
 * @param {Record<string, Pick<Judgement, 'decisions' | 'overruled'> & Partial<Judgement>>} judgements by the name of
 *   the report
 * @returns {Calibration}
 */
export function calibrationResult(set, judgements) {
  /** @type {Calibration} */
  const result = {
    passes: false, decisions: 0, right: 0, wrongYes: [], wrongNo: [], caught: 0, calls: 0, models: [], reports: [],
  };
  for (const { name, question_id: id, right } of set.calibration.reports) {
    const { decisions, overruled, calls = 1, model = '' } = judgements[name];
    result.calls += calls;
    if (model && !result.models.includes(model)) result.models.push(model);
    for (const [line, { yes }] of Object.entries(right.decisions)) {
      result.decisions += 1;
      if (decisions[line] === yes) result.right += 1;
      else (yes ? result.wrongNo : result.wrongYes).push(`report ${name}: ${line}`);
      if (!yes && overruled.some((text) => text.startsWith(`${line}:`))) result.caught += 1;
    }
    result.reports.push({
      name, score: marksFor(questionById(set, id), decisions).score, rightScore: right.points_score,
    });
  }
  result.passes = result.decisions > 0 && result.wrongYes.length <= PASS_MARK.wrongYes
    && result.wrongNo.length <= PASS_MARK.wrongNo;
  return result;
}
