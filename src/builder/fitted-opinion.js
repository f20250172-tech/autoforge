// @ts-check
/**
 * The second opinion about code that looks fitted to a test (`fitted.js`). The shape of such code is certain, but not
 * what it is for: an irregular plural is a special case too, and right. So it blocks a project only as long as no
 * independent model has cleared it.
 *
 * Cost for each file with such code (not counting repeats of malformed answers): one more version while it is written,
 * and one opinion, at most `MAX_OPINIONS` in a build. That is all for honest code. What is confirmed gets at most two
 * repair rounds (`repair.js`): two versions of the file in each, or nine requests when the model holds that the test is
 * wrong. So a suspicion costs 2 requests when it is cleared and never more than 20.
 */
import { describeFitted } from './fitted.js';
import { judgeFinding } from './findings.js';
import { findFittedFiles, readProjectFile, specialCaseKey } from './generate.js';

/** @typedef {import('./generate.js').BuildEnv} BuildEnv */

export const MAX_OPINIONS = 3;

/**
 * Ask about every strong special case that was not judged yet, and note in `env.cleared` those that are honest.
 * @param {import('../types.js').RunContext} ctx @param {BuildEnv} env
 * @param {{ judged: Set<string>, asked: number, calls: number }} memory what earlier calls have asked, changed in place
 * @returns {Promise<boolean>} whether something was cleared, so that the project has to be checked again
 */
export async function askAboutSpecialCases(ctx, env, memory) {
  const step = ++memory.calls;
  const known = [...memory.judged];
  const allowed = MAX_OPINIONS - memory.asked;
  if (allowed <= 0) return false;
  const answer = await ctx.step(`fitted:opinion:${step}`, async () => {
    /** @type {Record<string, string>} */
    const cleared = {};
    /** @type {string[]} */
    const judged = [];
    let asked = 0;
    const hits = (await findFittedFiles(env)).filter((hit) => !known.includes(specialCaseKey(hit)));
    for (const file of [...new Set(hits.map((hit) => hit.file))].slice(0, allowed)) {
      const own = hits.filter((hit) => hit.file === file);
      const source = readProjectFile(env.projectDir, file) ?? '';
      const testFile = own[0].test;
      const verdict = await judgeFinding(env, {
        severity: 'high', file, suggestion: 'Compute the result for every input.', title: 'An answer that is written into the code for a test',
        detail: `${own.map(describeFitted).join('. ')}. It is a defect when this answer, or the answer for a similar input, is not what the `
          + 'specification asks for. It is none when the subject itself has this exception.',
      }, source, {
        claim: 'The special case may be a rule of the subject itself, such as an irregular plural.', salt: `fitted#${file}`, allowed: 1,
        tests: [{ path: testFile, content: readProjectFile(env.projectDir, testFile) ?? '' }],
      });
      asked += verdict.calls;
      judged.push(...own.map(specialCaseKey));
      if (verdict.end === 'dismissed') for (const hit of own) cleared[specialCaseKey(hit)] = verdict.why;
    }
    return { cleared, judged, asked };
  });
  for (const key of answer.judged) memory.judged.add(key);
  memory.asked += answer.asked;
  env.cleared = { ...env.cleared, ...answer.cleared };
  return Object.keys(answer.cleared).length > 0;
}
