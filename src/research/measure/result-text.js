// @ts-check
/** The words in which a person reads a result. */
import { inPoints, mean } from './compare.js';
import { CHECKS } from './result.js';

/** @typedef {import('./result.js').Result} Result */
/** @typedef {import('./compare.js').Comparison} Comparison */
/** @typedef {import('./calibrate.js').Calibration} Calibration */

/**
 * How far two equal versions lie apart by chance, in 95 of 100 cases, in points: calculated for 6 questions with one
 * run, 24 with one, 24 with three. For other sizes nothing is said.
 * @type {Record<string, number>}
 */
const CHANCE_POINTS = { '6x1': 29, '24x1': 16, '24x3': 9 };

/** @param {number} share from 0 to 1 */
const points = (share) => String(Math.round(share * 100));
/** @param {number} n @param {string} one @param {string} [many] */
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * For the file with the result: a person who looks at it months later may want to know exactly what was measured.
 * @param {Result} result @returns {string}
 */
export const exactVersions = ({ plan: { bot, measuring } }) => (
  `Exact versions: research ${bot.code || 'not known'}, measuring ${measuring || 'not known'}`);

/** @param {Pick<Result, 'reports'>} result @returns {boolean} whether there is anything to give points for */
export const isMeasured = ({ reports }) => reports.finished + reports.broken > 0;

/**
 * Whether a judge was chosen and not one report has marks. Then nothing of what was asked for is known, although there
 * are reports.
 * @param {Pick<Result, 'plan' | 'reports'>} result @returns {boolean}
 */
export const lacksAllMarks = ({ plan, reports }) => (
  plan.judges.length > 0 && reports.finished > 0 && reports.withoutMarks === reports.finished);

/** @param {Result} result @returns {string} */
export function resultText(result) {
  const { plan, reports, score, right, perQuestion, heldBack, calls } = result;
  const questions = reports.planned / plan.runs;
  const size = `${count(questions, 'question')}, ${count(plan.runs, 'run')} each, size "${plan.size}"`;
  if (!isMeasured(result)) {
    return [size, '', 'No report could be measured, so this says nothing about the bot.', '', ...notes(result),
      'Look whether this computer reaches the internet, and whether "forge doctor" finds a problem. Then start a new '
      + 'measurement.'].join('\n');
  }
  const noneRight = plan.judges.length > 0 ? 'not known yet' : 'not known without a judge';
  /** @type {Array<[string, string]>} */
  const rows = [
    ['Points', score === null ? 'none yet' : `${points(score)} of 100`],
    ['Completely right', right ? `${right.good} of ${count(right.of, 'report')}` : noneRight],
    ...checkRows([result]),
    ['Model calls', `${count(calls.research, 'call')} for research, ${calls.judges} for judges`],
    ['Models that answered', listed(result.models) || 'not known'],
    ['Measured', `AutoForge ${plan.bot.version}`],
  ];
  return [
    size, '', ...rows.map(row), '',
    ...notes(result),
    perQuestion.length > 0 && 'By question. This helps to look for causes; no single line is a result:',
    ...perQuestion.map(({ id, score: own, runs }) => `  ${points(own).padStart(3)}  ${id} (${count(runs, 'report')})`),
    heldBack && `  ${points(heldBack.score).padStart(3)}  the ${count(heldBack.questions, 'question')} kept back, `
      + 'together. Nobody looks at them one by one, or the bot would be made for these questions.',
  ].filter((line) => line !== false && line !== null).join('\n');
}

/** @param {[string, string]} row */
const row = ([name, value]) => `${name.padEnd(35)}${value}`;

/**
 * @param {Result[]} results one, or two to compare
 * @returns {Array<[string, string]>}
 */
function checkRows(results) {
  const each = (/** @type {(result: Result) => string} */ valueOf) => results.map(valueOf).join(' and ');
  return [
    ['A report came out', each(({ reports }) => `${reports.finished} of ${reports.finished + reports.broken}`)],
    ['All quotations are real', each(({ side }) => shareOf(side.checks[CHECKS.quotes].values))],
    ['Enough independent sources', each(({ side }) => shareOf(side.checks[CHECKS.sources].values))],
    ['Numbers that stand in a quotation', each(({ side }) => averageOf(side.checks[CHECKS.numbers].values))],
  ];
}

/** @param {Result} result @returns {string[]} */
function notes({ plan, reports, markedBy, disputed, silentSources, ...lists }) {
  const chance = CHANCE_POINTS[`${reports.planned / plan.runs}x${plan.runs}`];
  const { foundNothing, openedNothing, foundTheTest, notMeasured, whyNotMeasured } = lists;
  const aboutPoints = [
    markedBy === 'values' && 'No judge was used. Only facts with a hard value (a number, a name, a date) were counted, '
      + 'and mistakes were not looked for. Never compare these points with points from a judge.',
    plan.kind === 'smoke' && 'This short test shows only whether something broke: a missing report, a false quotation.',
    chance && `Two equal versions can differ by up to ${chance} points with a measurement of this size.`,
  ];
  const lines = [
    ...isMeasured({ reports }) ? aboutPoints : [],
    reports.missing > 0 && `${count(reports.missing, 'report is', 'reports are')} still missing.`,
    reports.withoutMarks > 0 && `${count(reports.withoutMarks, 'report has', 'reports have')} no marks and `
      + `${reports.withoutMarks === 1 ? 'is' : 'are'} not in the points${
        plan.judges.length > 0 ? ', because a judge gave no answer that can be used' : ''}.`,
    reports.disturbed > 0 && `${count(reports.disturbed, 'report is', 'reports are')} left out until the next try, `
      + 'because the web or the models did not work.',
    notMeasured.length > 0 && `${count(reports.notMeasured, 'report')} could not be measured, also not at a second `
      + `try, and ${reports.notMeasured === 1 ? 'is' : 'are'} left out: ${notMeasured.join('; ')}. `
      + whyNotMeasured.slice(0, 3).join(' '),
    reports.repeated > 0 && `${count(reports.repeated, 'research was', 'researches were')} thrown away and repeated, `
      + 'because the web or the models did not work.',
    Object.keys(silentSources).length > 0 && `Sources that did not work: ${listed(silentSources)}.`,
    foundNothing.length > 0 && 'No search on the web found anything for: '
      + `${foundNothing.join('; ')}. Perhaps the search engine refused. Look before you trust this result.`,
    openedNothing.length > 0 && `No page could be opened for: ${openedNothing.join('; ')}. Perhaps the internet was `
      + 'gone, or this network blocks websites. Look before you trust this result.',
    disputed > 0 && `The judges did not agree ${disputed === 1 ? 'once' : `${disputed} times`}. Then a fact counts as `
      + 'missing, and a mistake costs half.',
    foundTheTest.length > 0 && 'A page held the question itself, so the bot may have read the answer: '
      + `${foundTheTest.join('; ')}. Look at these reports.`,
  ].filter((line) => typeof line === 'string');
  return lines.length > 0 ? [...lines.map((line) => `- ${line.trimEnd()}`), ''] : [];
}

/** @param {Record<string, number>} counts "x (3 reports), y (1 report)" */
const listed = (counts) => Object.entries(counts).sort((a, b) => b[1] - a[1])
  .map(([name, n]) => `${name} (${count(n, 'report')})`).join(', ');

/** @param {Record<string, number[]>} values each 0 or 1 */
function shareOf(values) {
  const all = Object.values(values).flat();
  return all.length === 0 ? 'none yet' : `${all.filter((value) => value === 1).length} of ${all.length}`;
}

/** @param {Record<string, number[]>} values */
function averageOf(values) {
  const all = Object.values(values).flat();
  return all.length === 0 ? 'none yet' : `${points(mean(all))} of 100`;
}

/**
 * @param {Comparison} comparison
 * @param {{ before: Result, after: Result, folders: string[], warnings: string[],
 *   same: import('./compare-folders.js').Same }} context
 * @returns {string}
 */
export function comparisonText(comparison, { before, after, folders, same, warnings }) {
  const { verdict, why, difference, chance, questions, missing, worseChecks, betterChecks } = comparison;
  const change = inPoints(difference);
  const often = chance < 0.001 ? 'fewer than 1 of 1,000' : `${inPoints(chance)} of 100`;
  const both = (/** @type {(result: Result) => string | number} */ valueOf) => (
    `${valueOf(before)} and ${valueOf(after)}`);
  /** @type {Array<[string, string]>} */
  const rows = [
    ['Points', `${both(({ score }) => points(score ?? 0))} of 100`],
    ['Difference', `${change > 0 ? '+' : ''}${change} points, the average of ${count(questions, 'question')}`],
    ['Chance', `two equal versions would differ this much in ${often} comparisons`],
    ...checkRows([before, after]),
    ...worseChecks.length > 0 ? [changed('Clearly worse', worseChecks)] : [],
    ...betterChecks.length > 0 ? [changed('Clearly better', betterChecks)] : [],
    ['Reports that could not be measured', both(({ reports }) => reports.notMeasured + reports.disturbed)],
    ['Reports with no search result', both(({ reports }) => reports.foundNothing)],
    ['Reports with no page opened', both(({ reports }) => reports.openedNothing)],
  ];
  return [
    ...headlines(verdict, why, same), '',
    row(['First', folders[0]]), row(['Second', folders[1]]), '',
    ...rows.map(row), '',
    // "None" alone would leave open what was looked at.
    worseChecks.length + betterChecks.length === 0
      && 'Missing reports, false quotations, sources and numbers: no clear change.',
    verdict === 'no difference seen'
      && '"No difference seen" does not mean that there is none. A small test cannot see a small difference.',
    missing.length > 0 && `Left out, because not both have a result: ${missing.join(', ')}.`,
    ...warnings,
  ].filter((line) => line !== false).join('\n').trimEnd();
}

/** @param {string} title @param {string[]} checks @returns {[string, string]} */
const changed = (title, checks) => [title, checks.join(', ')];

/**
 * @param {import('./compare.js').Verdict} verdict
 * @param {string} why
 * @param {import('./compare-folders.js').Same} same
 * @returns {string[]}
 */
function headlines(verdict, why, same) {
  if (same === '') return [HEADLINES[verdict], why];
  const orModels = same === 'version' ? ' or comes from the models' : '';
  const first = `Both are the same version, so this difference is chance${orModels}.`;
  if (same === 'version') return [first, HEADLINES[verdict], why];
  if (verdict !== 'better' && verdict !== 'worse') return [first, HEADLINES[verdict], why];
  return [first, `Between two versions it would say: "${HEADLINES[verdict]}" With equal ones that happens in a few of `
    + '100 comparisons. If you see it more than once, something else has changed: the web, or a free model.'];
}

/** @type {Record<import('./compare.js').Verdict, string>} */
const HEADLINES = {
  better: 'The second one is better.', worse: 'The second one is worse.', 'no difference seen': 'No difference seen.',
  'cannot be said': 'It cannot be said which one is better.',
};

/** @param {string} judge @param {Calibration} calibration @returns {string} */
export function calibrationText(judge, { passes, decisions, right, wrongYes, wrongNo, calls }) {
  const wrong = [
    wrongYes.length > 0 && `"yes" where "no" is right: ${wrongYes.join('; ')}`,
    wrongNo.length > 0 && `"no" where "yes" is right: ${wrongNo.join('; ')}`,
  ].filter(Boolean);
  return [
    `${judge}: ${passes ? 'may be a judge' : 'must not be a judge'}. ${right} of ${decisions} decisions were right `
      + `(${count(calls, 'model call')}).`,
    ...wrong.map((line) => `  ${line}`),
  ].join('\n');
}
