// @ts-check
/** Compares two measurements, after a look at whether they can be compared at all. */
import path from 'node:path';
import { ConfigError, ConflictError } from '../../core/errors.js';
import { compareSides } from './compare.js';
import { isMeasurement, openFolder } from './folder.js';
import { readResult } from './result.js';

/** @typedef {import('./result.js').Result} Result */
/** @typedef {import('./questions.js').QuestionSet} QuestionSet */
/** @typedef {'' | 'version' | 'version and models'} Same what both have in common */

/** Free models are changed without notice, and so are the pages: what is further apart has two reasons to differ. */
const MOST_DAYS_APART = 3;
const DAY_MS = 24 * 60 * 60_000;

/**
 * @param {string} beforeDir
 * @param {string} afterDir
 * @param {QuestionSet} set
 * @param {string} measuring fingerprint of this program, see `describeMeasuring`
 * @returns {{ comparison: import('./compare.js').Comparison, before: Result, after: Result, folders: string[],
 *   same: Same, warnings: string[] }}
 */
export function compareFolders(beforeDir, afterDir, set, measuring) {
  if (path.resolve(beforeDir) === path.resolve(afterDir)) {
    throw new ConfigError('These are the same folder. Measure twice to see how much chance does.');
  }
  const [before, after] = [beforeDir, afterDir].map((dir) => {
    if (!isMeasurement(dir)) throw new ConfigError(`There is no measurement in ${dir}.`);
    return readResult(openFolder(dir), set);
  });
  for (const { plan } of [before, after]) {
    if (plan.set !== set.fingerprint) {
      throw new ConflictError('One of them was made with other questions than this version of AutoForge has.');
    }
  }
  checkMeasuring(before.plan.measuring, after.plan.measuring, measuring);
  const differs = /** @type {const} */ (['kind', 'runs', 'size', 'judges'])
    .filter((name) => String(before.plan[name]) !== String(after.plan[name]));
  if (differs.length > 0) {
    throw new ConflictError(`They were not made in the same way. Different are: ${differs.map((name) => NAMES[name])
      .join(', ')}.`);
  }
  const sides = compareSides(before.side, after.side);
  const comparison = { ...sides, ...(sides.verdict !== 'cannot be said' && whenTheWebWasGone(before, after)) };
  return {
    comparison: { ...comparison, missing: openNames(set, comparison.missing) }, before, after,
    folders: [beforeDir, afterDir], same: whatIsSame(before, after), warnings: warningsFor(before, after),
  };
}

/**
 * Another prompt for the judge or another price of a mistake gives other points for the same report.
 * @param {string | undefined} before
 * @param {string | undefined} after
 * @param {string} own of this program
 */
function checkMeasuring(before, after, own) {
  if (before !== after) {
    throw new ConflictError('They were measured by different versions of the measuring program, so their points have '
      + 'different meanings. Measure both again with the same one: copy the folder src/research/measure of the newer '
      + 'AutoForge into the older one before you start.');
  }
  if (before !== own) {
    throw new ConflictError('Both were measured by another version of the measuring program than this one. Compare '
      + 'them with the AutoForge that made them, or measure both again.');
  }
}

/** With so many more such reports on one side the web decides and not the bot: one in ten, and more than two. */
const MOST_EMPTY = { share: 0.1, reports: 2 };

/** @param {Result} result @returns {number} reports for which the web gave nothing */
const emptyIn = ({ reports }) => reports.foundNothing + reports.openedNothing;

/**
 * Three failures in a row stop a measurement. When the web comes and goes, there are never three, and all the empty
 * reports count as wrong ones.
 * @param {Result} before @param {Result} after
 * @returns {{ verdict: import('./compare.js').Verdict, why: string } | null} null when that decides nothing
 */
function whenTheWebWasGone(before, after) {
  const [first, second] = [before, after].map(emptyIn);
  const most = MOST_EMPTY.share * Math.max(before.reports.finished, after.reports.finished);
  if (Math.abs(first - second) <= Math.max(most, MOST_EMPTY.reports)) return null;
  return {
    verdict: 'cannot be said',
    why: `In ${first} reports of the first one and ${second} of the second one no search on the web found anything, or `
      + 'no page could be opened. If the web was gone for a while, the difference comes from it: measure again. If it '
      + `was not, the ${second > first ? 'second' : 'first'} one searches worse.`,
  };
}

/** @param {QuestionSet} set @param {string[]} ids @returns {string[]} without the names of those that are kept back */
function openNames({ questions }, ids) {
  const open = ids.filter((id) => questions.some((question) => question.id === id && question.split === 'dev'));
  const hidden = ids.length - open.length;
  return hidden === 0 ? open : [...open, `${hidden} of the questions that are kept back`];
}

const NAMES = Object.freeze({
  kind: 'the questions', runs: 'the number of runs', size: 'the size of a research', judges: 'the judges',
});

/** @param {Result} result */
const models = (result) => Object.keys(result.models).sort().join(', ');

/** @param {Result} before @param {Result} after @returns {Same} */
function whatIsSame(before, after) {
  const [first, second] = [before.plan.bot, after.plan.bot];
  if (first.code !== second.code || String(first.tools) !== String(second.tools)) return '';
  const isSameModel = String(first.models) === String(second.models) && models(before) === models(after);
  return isSameModel ? 'version and models' : 'version';
}

/** @param {Result} before @param {Result} after @returns {string[]} */
function warningsFor(before, after) {
  const { plan: first } = before;
  const { plan: second } = after;
  const incomplete = [before, after].some(({ reports }) => (
    reports.missing > 0 || reports.disturbed > 0 || reports.withoutMarks > 0));
  return [
    models(before) !== models(after) && `Different models wrote the reports: ${models(before)} and ${models(after)}. `
      + 'The difference may come from them.',
    Math.abs(first.createdAt - second.createdAt) > MOST_DAYS_APART * DAY_MS && 'They were started more than '
      + `${MOST_DAYS_APART} days apart. Free models and web pages change, so measure both versions in the same days.`,
    incomplete && 'One of them is not complete, so this is only a first look. Go on with it first, with --folder.',
    first.kind === 'smoke' && 'The short test cannot tell which version is better. It only shows what broke.',
    first.judges.length === 0 && 'Without a judge only hard values were counted, and mistakes were not looked for.',
  ].filter((line) => typeof line === 'string');
}
