// @ts-check
/**
 * Two made-up versions of the bot, measured and compared very often with the real `compareSides`. It shows how often a
 * gain is found and how often two equal versions are called different. The numbers in docs/MEASURING.md come from it.
 *
 * A report about a hard question succeeds less often than one about an easy one; a judge is wrong in 8 of 100 cases.
 */
import { MANY_MORE, compareSides, mean, seededRandom } from '../../../../src/research/measure/compare.js';
import { CHECKS } from '../../../../src/research/measure/result.js';

const QUESTIONS = 24;
const POINTS = 4;
const JUDGE_IS_WRONG = 0.08;
/** How often a point is met in a good report and in a bad one. */
const [GOOD, BAD] = [0.95, 0.35];
/** Questions differ much more than two reports about the same one. Both numbers make the difficulty of a question. */
const [AVERAGE, NARROW] = [0.5, 0.5625];

/**
 * @param {{ lift: number, times: number, runs?: number, lost?: number[], falseQuotes?: number[], flips?: number,
 *   seed?: number }} options `lift`: part of the failures that the second version no longer has; `lost` and
 *   `falseQuotes`: share of the reports, for the first and the second version
 * @returns {{ better: number, worse: number, difference: number }} shares of all comparisons, and the average gain
 */
export function simulate({ lift, times, runs = 3, lost = [0, 0], falseQuotes = [0, 0], flips = 500, seed = 12_345 }) {
  const random = seededRandom(seed);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  /** Marsaglia and Tsang, 2000. @param {number} shape @returns {number} */
  const gamma = (shape) => {
    if (shape < 1) return gamma(shape + 1) * (1 - random()) ** (1 / shape);
    const d = shape - 1 / 3;
    for (;;) {
      const x = normal();
      const v = (1 + x / Math.sqrt(9 * d)) ** 3;
      if (v > 0 && Math.log(1 - random()) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
    }
  };
  const easiness = () => {
    const [x, y] = [gamma(AVERAGE * NARROW), gamma((1 - AVERAGE) * NARROW)];
    return x / (x + y);
  };
  const report = (/** @type {number} */ chance) => {
    const isGood = random() < chance;
    return mean(Array.from({ length: POINTS }, () => {
      const isMet = random() < (isGood ? GOOD : BAD);
      return Number(random() < JUDGE_IS_WRONG ? !isMet : isMet);
    }));
  };
  const measure = (/** @type {number[]} */ chances, /** @type {number} */ version) => {
    const values = { scores: {}, report: {}, quotes: {} };
    chances.forEach((chance, i) => {
      const cameOut = Array.from({ length: runs }, () => random() >= lost[version]);
      Object.assign(values.scores, { [`q${i}`]: cameOut.map((isThere) => (isThere ? report(chance) : 0)) });
      Object.assign(values.report, { [`q${i}`]: cameOut.map(Number) });
      const real = cameOut.filter(Boolean).map(() => Number(random() >= falseQuotes[version]));
      Object.assign(values.quotes, { [`q${i}`]: real });
    });
    return {
      scores: values.scores,
      checks: {
        [CHECKS.report]: { isStrict: true, manyMore: MANY_MORE.lost, values: values.report },
        [CHECKS.quotes]: { isStrict: true, manyMore: MANY_MORE.falseQuotes, values: values.quotes },
      },
    };
  };
  const found = Array.from({ length: times }, (_, i) => {
    const before = Array.from({ length: QUESTIONS }, easiness);
    const after = before.map((chance) => chance + (1 - chance) * lift);
    return compareSides(measure(before, 0), measure(after, 1), { flips, seed: i + 1 });
  });
  const share = (/** @type {string} */ name) => found.filter(({ verdict }) => verdict === name).length / times;
  const difference = mean(found.map((comparison) => comparison.difference));
  return { better: share('better'), worse: share('worse'), difference };
}
