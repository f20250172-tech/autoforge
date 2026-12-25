// @ts-check
/**
 * The second opinion about code that looks fitted to a test (`fitted.js`). The shape of such code is certain, but not
 * what it is for: an irregular plural is a special case too, and right. So the program only finds such a case, and an
 * independent model decides what follows:
 *
 *  - it holds that the case is right: a note;
 *  - it calls it a defect: that blocks the project, and the code is repaired;
 *  - nobody can judge it: a note as well, and the project counts as not reviewed. No model is asked to remove it.
 *
 * A model that is away is waited for once in a build. A case without an answer is asked about again before the last check.
 *
 * Cost for each file with such code (not counting repeats of malformed answers): one more version while it is written,
 * and one or two opinions, at most `MAX_OPINIONS` answers in a build. That is all for honest code. What is confirmed gets
 * at most two repair rounds (`repair.js`): two versions of the file in each, or nine requests when the model holds that
 * the test is wrong. So a suspicion costs 2 requests when it is cleared and never more than 21.
 */
import { MAX_VERDICTS_PER_FINDING, ReviewerAwayError, judgeFinding } from './findings.js';
import { describeFitted } from './fitted.js';
import { findFittedFiles, readProjectFile, specialCaseKey } from './generate.js';

/** @typedef {import('./generate.js').BuildEnv} BuildEnv */
/** @typedef {import('./fitted.js').SpecialCase} SpecialCase */
/**
 * What earlier calls have asked. It is rebuilt from the results of the steps when a run is resumed.
 * @typedef {{ confirmed: Set<string>, asked: number, calls: number, waited: boolean }} OpinionMemory
 *   `confirmed`: special cases that were called a defect; `asked`: opinions that were given
 */

export const MAX_OPINIONS = 3;
const NO_ANSWER = 'no model gave a usable opinion';

/** @returns {OpinionMemory} */
export const newOpinionMemory = () => ({ confirmed: new Set(), asked: 0, calls: 0, waited: false });

/**
 * Ask about every strong special case that nobody has judged yet. Notes in `env.cleared` those that are honest, and in
 * `env.unjudged` those that nobody could judge.
 * @param {import('../types.js').RunContext} ctx @param {BuildEnv} env
 * @returns {Promise<boolean>} whether a case no longer blocks, so that the project has to be checked again
 */
export async function askAboutSpecialCases(ctx, env) {
  const memory = env.opinions ??= newOpinionMemory();
  const key = `fitted:opinion:${++memory.calls}`;
  const confirmed = [...memory.confirmed];
  const asked = memory.asked;
  const ask = async (/** @type {boolean} */ mayWait) => {
    try {
      return { ...await askOnce({ ...env, mayWait }, confirmed, MAX_OPINIONS - asked), waitUntil: 0 };
    } catch (err) {
      if (!(err instanceof ReviewerAwayError)) throw err;
      return { cleared: {}, confirmed: [], unjudged: {}, asked: 0, waitUntil: err.retryAt };
    }
  };
  const mayWait = !memory.waited;
  let answer = await ctx.step(key, () => ask(mayWait));
  if (answer.waitUntil) {
    memory.waited = true;
    await ctx.sleepUntil(key, answer.waitUntil);
    answer = await ctx.step(`${key}:again`, () => ask(false));
  }
  for (const name of answer.confirmed) memory.confirmed.add(name);
  memory.asked += answer.asked;
  const before = env.unjudged ?? {};
  env.cleared = { ...env.cleared, ...answer.cleared };
  env.unjudged = answer.unjudged;
  return Object.keys(answer.cleared).length > 0 || Object.keys(answer.unjudged).some((name) => !Object.hasOwn(before, name));
}

/**
 * @param {BuildEnv} env @param {string[]} known cases that are confirmed @param {number} allowed opinions
 * @returns {Promise<{ cleared: Record<string, string>, confirmed: string[], unjudged: Record<string, string>, asked: number }>}
 */
async function askOnce(env, known, allowed) {
  /** @type {Record<string, string>} */
  const cleared = {};
  /** @type {string[]} */
  const confirmed = [];
  /** @type {Record<string, string>} */
  const unjudged = {};
  let asked = 0;
  let requests = 0;
  const hits = (await findFittedFiles(env)).filter((hit) => !known.includes(specialCaseKey(hit)));
  for (const file of new Set(hits.map((hit) => hit.file))) {
    const own = hits.filter((hit) => hit.file === file);
    const keys = own.map(specialCaseKey);
    // Requests without an answer do not use up the opinions of the build, but they end this attempt.
    const left = Math.min(allowed - asked, MAX_OPINIONS - requests);
    if (left <= 0) {
      for (const key of keys) unjudged[key] = allowed > asked ? NO_ANSWER : `a build asks for at most ${MAX_OPINIONS} opinions`;
      continue;
    }
    const testFile = own[0].test;
    const verdict = await judgeFinding(env, {
      severity: 'high', file, suggestion: 'Compute the result for every input.', title: 'An answer that is written into the code for a test',
      detail: `${own.map(describeFitted).join('. ')}. It is a defect when this answer, or the answer for a similar input, is not what the `
        + 'specification asks for. It is none when the subject itself has this exception.',
    }, readProjectFile(env.projectDir, file) ?? '', {
      claim: 'The special case may be a rule of the subject itself, such as an irregular plural.', salt: `fitted#${file}`,
      allowed: Math.min(left, MAX_VERDICTS_PER_FINDING), lines: own.map((hit) => hit.line),
      tests: [{ path: testFile, content: readProjectFile(env.projectDir, testFile) ?? '' }],
    });
    requests += verdict.calls;
    // An answer that names no example is still an answer: what a judge calls a defect is not let through.
    if (verdict.calledDefect) confirmed.push(...keys);
    else if (verdict.end === 'dismissed') for (const key of keys) cleared[key] = verdict.why;
    else for (const key of keys) unjudged[key] = verdict.calls === 0 ? 'the code could not be shown to a model' : NO_ANSWER;
    if (verdict.calledDefect || verdict.end === 'dismissed') asked += verdict.calls;
  }
  return { cleared, confirmed, unjudged, asked };
}

/**
 * Why the project does not count as reviewed, when nobody could judge a special case that is still in the code.
 * @param {BuildEnv} env @returns {string} '' when there is none
 */
export function unjudgedText({ unjudged = {} }) {
  const cases = Object.entries(unjudged).map(([key, why]) => ({ file: /** @type {string} */ (JSON.parse(key)[0]), why }));
  if (cases.length === 0) return '';
  const files = [...new Set(cases.map(({ file }) => `\`${file}\``))];
  return `nobody could judge whether an answer that is written into the code of ${files.join(', ')} for the input of a test is right (${cases[0].why})`;
}
