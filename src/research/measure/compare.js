// @ts-check
/**
 * Is one version better than another, or was it chance?
 *
 * The same version gives different reports to the same question, so two equal versions differ by up to 9 points with 24
 * questions and three runs each. The answer is therefore "better" only when chance hardly ever gives as much.
 */
import { ConfigError } from '../../core/errors.js';

export const CHANCE = 0.05;
export const LEAST_GAIN = 0.05;
export const FLIPS = 10_000;

/**
 * When a version with more points has so many more lost reports, or reports with a false quotation, it is not called
 * better. Every bot loses a report now and then: when a single one counted, a real gain of 15 points was found in only
 * 31 of 100 cases. A lost report costs points as well, a false quotation costs none, so fewer of those are enough.
 * Chosen by simulation, see docs/MEASURING.md.
 */
export const MANY_MORE = Object.freeze({ lost: 4, falseQuotes: 3, share: 0.04 });
/** With more questions missing on one side, the easy ones may be all that is left. */
export const MOST_MISSING = 0.1;

/** @typedef {'better' | 'worse' | 'no difference seen' | 'cannot be said'} Verdict */

/** @param {number[]} values */
export const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * A generator that gives the same numbers for the same seed, so that a result can be repeated (mulberry32).
 * @param {number} seed
 * @returns {() => number} from 0 to below 1
 */
export function seededRandom(seed) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * If both versions were equal, each difference could as well have the other sign. How often do random signs give a
 * difference at least as large as the real one, in either direction?
 * @param {number[]} differences one per question
 * @param {{ flips?: number, seed?: number }} [options]
 * @returns {number} from just above 0 (hardly ever) to 1 (always)
 */
export function signFlipTest(differences, { flips = FLIPS, seed = 1 } = {}) {
  if (differences.length === 0) return 1;
  const random = seededRandom(seed);
  const real = Math.abs(mean(differences));
  let atLeast = 1;
  for (let i = 0; i < flips; i += 1) {
    let sum = 0;
    for (const difference of differences) sum += random() < 0.5 ? difference : -difference;
    if (Math.abs(sum / differences.length) >= real - 1e-12) atLeast += 1;
  }
  return atLeast / (flips + 1);
}

/**
 * @typedef {Record<string, number[]>} ByQuestion values from 0 to 1, one per run, by the id of the question
 *
 * @typedef {object} Check
 * @property {boolean} isStrict each value is 0 or 1, and so many more zeros as `manyMore` are clearly more. Without it,
 *   only what chance hardly ever gives, like for the points
 * @property {number} [manyMore]
 * @property {ByQuestion} values more is better
 *
 * @typedef {object} Side one measured version
 * @property {string[]} [questions] all that should have points; without it, those that have some on either side
 * @property {ByQuestion} scores
 * @property {Record<string, Check>} checks by name
 *
 * @typedef {object} Comparison
 * @property {Verdict} verdict
 * @property {number} difference average of the differences per question; more than 0: the second is higher
 * @property {number} chance result of the sign-flip test
 * @property {number} questions that both sides have
 * @property {string[]} missing questions that not both sides have; they are left out
 * @property {string[]} worseChecks
 * @property {string[]} betterChecks
 * @property {string} why in one sentence
 */

/**
 * @param {Side} before
 * @param {Side} after
 * @param {{ flips?: number, seed?: number }} [options]
 * @returns {Comparison}
 */
export function compareSides(before, after, options) {
  const { difference, chance, both } = compareValues(before.scores, after.scores, options);
  if (both.length === 0) throw new ConfigError('There is no question for which both measurements have points.');
  /** @type {string[]} */
  const worseChecks = [];
  /** @type {string[]} */
  const betterChecks = [];
  for (const [name, { isStrict, manyMore = MANY_MORE.lost, values }] of Object.entries(before.checks)) {
    if (!after.checks[name]) continue;
    const change = isStrict ? clearChange(values, after.checks[name].values, manyMore)
      : clearDifference(compareValues(values, after.checks[name].values, options));
    if (change < 0) worseChecks.push(name);
    if (change > 0) betterChecks.push(name);
  }
  const sides = [before, after];
  const asked = [...new Set(sides.flatMap(({ questions = [], scores }) => [...questions, ...Object.keys(scores)]))];
  const mostMissing = Math.max(...sides.map(({ scores }) => asked.filter((id) => !(scores[id]?.length > 0)).length));
  return {
    ...decide({ difference, chance, worseChecks, betterChecks, mostMissing, asked: asked.length }),
    difference, chance, questions: both.length, missing: asked.filter((id) => !both.includes(id)).sort(), worseChecks,
    betterChecks,
  };
}

/**
 * @param {ByQuestion} before
 * @param {ByQuestion} after
 * @param {number} manyMore
 * @returns {number} below 0: clearly more zeros than before; above 0: clearly fewer; 0: about as many
 */
function clearChange(before, after, manyMore) {
  const [first, second] = [before, after].map((values) => Object.values(values).flat());
  if (first.length === 0 || second.length === 0) return 0;
  const share = mean(second) - mean(first);
  // The two hardly ever have just as many reports, so this is no whole number.
  const reports = Math.round(Math.abs(share) * Math.min(first.length, second.length));
  return reports >= manyMore && Math.abs(share) >= MANY_MORE.share ? Math.sign(share) : 0;
}

/**
 * First the average per question, then the difference per question: a question with many runs counts no more than one
 * with few, and hard questions do not hide what changed.
 * @param {ByQuestion} before
 * @param {ByQuestion} after
 * @param {{ flips?: number, seed?: number }} [options]
 */
function compareValues(before, after, options) {
  const both = Object.keys(before).filter((id) => before[id].length > 0 && after[id]?.length > 0).sort();
  const differences = both.map((id) => mean(after[id]) - mean(before[id]));
  return { both, difference: both.length > 0 ? mean(differences) : 0, chance: signFlipTest(differences, options) };
}

/** Averages of thirds are not exact in binary, so a gain of just 5 points would otherwise be missed. */
const TINY = 1e-9;

/** @param {number} share @returns {number} points with one decimal */
export const inPoints = (share) => Math.round(share * 1000) / 10;

/** @param {{ difference: number, chance: number }} found @returns {number} 0 when it is small or may be chance */
const clearDifference = ({ difference, chance }) => (
  chance <= CHANCE && Math.abs(difference) >= LEAST_GAIN - TINY ? Math.sign(difference) : 0);

/**
 * @param {Pick<Comparison, 'difference' | 'chance' | 'worseChecks' | 'betterChecks'>
 *   & { mostMissing: number, asked: number }} found
 * @returns {{ verdict: Verdict, why: string }}
 */
function decide({ difference, chance, worseChecks, betterChecks, mostMissing, asked }) {
  const none = (/** @type {string} */ why) => ({ verdict: /** @type {Verdict} */ ('no difference seen'), why });
  const way = clearDifference({ difference, chance });
  if (mostMissing > MOST_MISSING * asked) {
    // The missing questions can take away a gain, but a loss like this one has to be seen.
    const loss = way >= 0 ? '' : ' But in the questions for which both have points, the second one is clearly worse, '
      + `by ${inPoints(-difference)} points.`;
    return {
      verdict: 'cannot be said',
      why: `One of them has no result for ${mostMissing} of ${asked} questions. Those may be the hard ones, so the `
        + `points of the others say too little.${loss}`,
    };
  }
  if (chance > CHANCE) return none('Chance alone gives a difference of this size too often.');
  if (way === 0) return none('The difference is smaller than 5 points.');
  const why = 'The difference is 5 points or more, and chance hardly ever gives as much.';
  if (way < 0) {
    // Nothing makes up for lost points, so no other check is asked.
    const but = betterChecks.length > 0 ? ` Only this got better: ${betterChecks.join(', ')}.` : '';
    return { verdict: 'worse', why: `${why}${but}` };
  }
  if (worseChecks.length > 0) {
    return none(`The points went up, but this got clearly worse: ${worseChecks.join(', ')}.`);
  }
  return { verdict: 'better', why };
}
