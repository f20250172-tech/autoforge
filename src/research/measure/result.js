// @ts-check
/** What came out of a measurement: read from its folder each time, so that nothing is ever counted twice. */
import { isEvidenceReal } from './code-checks.js';
import { MANY_MORE, mean, seededRandom } from './compare.js';
import { joinDecisions, marksByValues, marksFor } from './judge.js';
import { questionsFor, tasksFor } from './measure.js';
import { withLiveValues } from './questions.js';

/**
 * @typedef {import('./compare.js').Side} Side
 * @typedef {import('./folder.js').Folder} Folder
 * @typedef {import('./folder.js').Plan} Plan
 * @typedef {import('./folder.js').RunRecord} RunRecord
 * @typedef {import('./folder.js').Task} Task
 * @typedef {import('./judge.js').Judgement} Judgement
 * @typedef {import('./questions.js').QuestionSet} QuestionSet
 *
 * @typedef {object} Marked one report with its marks
 * @property {Task} task
 * @property {RunRecord} record
 * @property {number | null} score null: no marks yet, or no point of the question has a hard value
 * @property {boolean | null} right null without a judge
 * @property {string[]} disputed ids of the lines about which the judges do not agree
 *
 * @typedef {object} Result
 * @property {Plan} plan
 * @property {'judges' | 'values'} markedBy
 * @property {{ planned: number, finished: number, broken: number, disturbed: number, notMeasured: number,
 *   missing: number, repeated: number, foundNothing: number, openedNothing: number, withoutMarks: number }} reports
 *   `disturbed`: to be tried once more; `repeated`: researches that were thrown away, because the web or the models did
 *   not work
 * @property {number | null} score average of the averages per question, from 0 to 1
 * @property {{ good: number, of: number } | null} right every key point, no mistake, all evidence real
 * @property {Array<{ id: string, score: number, runs: number }>} perQuestion only those that may be looked at
 * @property {{ questions: number, score: number } | null} heldBack the others, together
 * @property {number} disputed
 * @property {string[]} foundTheTest reports whose pages hold the question itself. Like the next three lists, it holds
 *   only the number of those whose questions are kept back
 * @property {string[]} foundNothing reports for which no search on the web had a result
 * @property {string[]} openedNothing reports for which no page could be opened, although a search had results
 * @property {string[]} notMeasured reports that will not come, see `RunRecord`
 * @property {string[]} whyNotMeasured each reason once
 * @property {{ research: number, judges: number }} calls
 * @property {number} minutes of research
 * @property {Record<string, number>} models that answered, with the number of reports
 * @property {Record<string, number>} silentSources sources that did not work, with the number of reports
 * @property {Side} side for a comparison
 */

/** Shown to a person, and the key in a comparison. */
export const CHECKS = Object.freeze({
  report: 'a report came out',
  quotes: 'all quotations are real',
  sources: 'enough independent sources',
  numbers: 'numbers that stand in a quotation',
});

/**
 * @param {Folder} folder
 * @param {QuestionSet} set
 * @returns {Result}
 */
export function readResult(folder, set) {
  const plan = folder.plan();
  const tasks = tasksFor(set, plan);
  const marked = tasks.flatMap((task) => markedReport(folder, plan, task) ?? []);
  const inState = (/** @type {RunRecord['state']} */ state) => marked.filter(({ record }) => record.state === state);
  const notMeasured = inState('not measured');
  const counted = marked.filter(({ record }) => COUNTED.includes(record.state));
  const finished = inState('finished');
  const foundNothing = finished.filter(({ record }) => record.output?.foundNothing);
  const openedNothing = finished.filter(({ record }) => record.output?.openedNothing);
  const scored = counted.filter(({ score }) => score !== null);
  const scores = byQuestion(scored, ({ score }) => score);
  const averages = Object.entries(scores).map(([id, values]) => ({
    id, score: mean(values), runs: values.length,
    isHeldBack: set.questions.find((question) => question.id === id)?.split === 'held-out',
  }));
  const heldBack = averages.filter(({ isHeldBack }) => isHeldBack);
  const decided = counted.filter(({ right }) => right !== null);
  return {
    plan,
    markedBy: plan.judges.length > 0 ? 'judges' : 'values',
    reports: {
      planned: tasks.length, finished: finished.length, broken: counted.length - finished.length,
      disturbed: inState('disturbed').length, notMeasured: notMeasured.length, missing: tasks.length - marked.length,
      repeated: marked.reduce((sum, { record }) => sum + record.attempt - 1, 0), foundNothing: foundNothing.length,
      openedNothing: openedNothing.length,
      withoutMarks: finished.filter(({ score }) => score === null).length,
    },
    score: averages.length > 0 ? mean(averages.map(({ score }) => score)) : null,
    right: decided.length > 0 ? { good: decided.filter(({ right }) => right).length, of: decided.length } : null,
    perQuestion: averages.filter(({ isHeldBack }) => !isHeldBack).map(({ id, score, runs }) => ({ id, score, runs })),
    heldBack: heldBack.length > 0
      ? { questions: heldBack.length, score: mean(heldBack.map(({ score }) => score)) } : null,
    disputed: marked.reduce((sum, { disputed }) => sum + disputed.length, 0),
    foundTheTest: namesOf(finished.filter(({ record }) => record.checks?.foundTheTest)),
    foundNothing: namesOf(foundNothing),
    openedNothing: namesOf(openedNothing),
    notMeasured: namesOf(notMeasured),
    whyNotMeasured: [...new Set(notMeasured.map(({ record }) => record.why))],
    calls: {
      research: finished.reduce((sum, { record }) => sum + (record.output?.calls ?? 0), 0),
      judges: judgeCalls(folder, plan, tasks),
    },
    minutes: finished.reduce((sum, { record }) => sum + (record.endedAt - record.startedAt), 0) / 60_000,
    models: count(finished.map(({ record }) => record.output?.model ?? '')),
    silentSources: count(marked.flatMap(({ record }) => record.output?.silentSources ?? [])),
    side: {
      // Without a judge, a question that asks for no hard value never has points.
      questions: questionsFor(set, plan).filter(({ points }) => (
        plan.judges.length > 0 || points.some(({ needs }) => needs.length > 0))).map(({ id }) => id),
      scores, checks: checksOf(counted, finished),
    },
  };
}

/** @type {Array<RunRecord['state']>} */
const COUNTED = ['finished', 'broken'];

/** @param {Task} task */
const nameOf = ({ question, run }) => `${question.id}, run ${run}`;

/** @param {Marked[]} reports @returns {string[]} Nobody should look at single questions that are kept back. */
function namesOf(reports) {
  const open = reports.filter(({ task }) => task.question.split === 'dev').map(({ task }) => nameOf(task));
  const hidden = reports.length - open.length;
  if (hidden === 0) return open;
  return [...open, `${hidden} ${hidden === 1 ? 'report' : 'reports'} about the questions that are kept back`];
}

/** @param {Folder} folder @param {Plan} plan @param {Task} task @returns {Marked | null} null: not done yet */
function markedReport(folder, plan, task) {
  const record = folder.report(task);
  if (!record) return null;
  const none = { task, record, disputed: [] };
  if (!COUNTED.includes(record.state)) return { ...none, score: null, right: null };
  const question = withLiveValues(task.question, record.live);
  if (plan.judges.length === 0) {
    const text = record.output ? record.output.statements ?? record.output.report : '';
    return { ...none, score: marksByValues(question, text)?.score ?? null, right: null };
  }
  if (!record.output || !record.checks) return { ...none, score: 0, right: false };
  const judgements = plan.judges.map((judge) => folder.judgement(judge, task));
  if (judgements.some((judgement) => judgement === null)) return { ...none, score: null, right: null };
  const all = /** @type {Judgement[]} */ (judgements).map(({ decisions }) => decisions);
  const { decisions, disputed } = joinDecisions(all);
  const { score, right } = marksFor(question, decisions, disputed);
  // Without any source it was a guess, even when it is true.
  const isProven = isEvidenceReal(record.checks) && record.checks.quotesReal.of > 0;
  return { task, record, score, right: right && isProven, disputed };
}

/**
 * @param {Marked[]} counted
 * @param {Marked[]} finished
 * @returns {Side['checks']}
 */
function checksOf(counted, finished) {
  const share = (/** @type {{ good: number, of: number } | undefined} */ part) => (
    part && part.of > 0 ? part.good / part.of : null);
  return {
    [CHECKS.report]: {
      isStrict: true, manyMore: MANY_MORE.lost,
      values: byQuestion(counted, ({ record }) => Number(record.state === 'finished')),
    },
    [CHECKS.quotes]: {
      isStrict: true, manyMore: MANY_MORE.falseQuotes,
      values: byQuestion(finished, ({ record: { checks } }) => (
        checks && checks.quotesReal.of > 0 ? Number(isEvidenceReal(checks)) : null)),
    },
    [CHECKS.sources]: {
      isStrict: false,
      values: byQuestion(finished, ({ task, record: { checks } }) => (
        checks && Number(checks.independentSources >= task.question.min_sources))),
    },
    [CHECKS.numbers]: {
      isStrict: false, values: byQuestion(finished, ({ record }) => share(record.checks?.numbersProven)),
    },
  };
}

/**
 * @param {Marked[]} reports
 * @param {(report: Marked) => number | null} valueOf null: this report says nothing about it
 * @returns {Record<string, number[]>}
 */
function byQuestion(reports, valueOf) {
  /** @type {Record<string, number[]>} */
  const values = {};
  for (const report of reports) {
    const value = valueOf(report);
    if (value !== null) (values[report.task.question.id] ??= []).push(value);
  }
  return values;
}

/** @param {string[]} names @returns {Record<string, number>} */
function count(names) {
  /** @type {Record<string, number>} */
  const counts = {};
  for (const name of names) if (name) counts[name] = (counts[name] ?? 0) + 1;
  return counts;
}

/** @param {Folder} folder @param {Plan} plan @param {Task[]} tasks */
function judgeCalls(folder, plan, tasks) {
  return plan.judges.reduce((sum, judge) => sum + (folder.calibration(judge).result?.calls ?? 0)
    + tasks.reduce((calls, task) => calls + (folder.judgement(judge, task)?.calls ?? 0), 0), 0);
}

const LOOK_AT = 10;

/**
 * Judges are wrong too. A person looks at every dispute and at ten decisions chosen by chance.
 * @param {Folder} folder
 * @param {QuestionSet} set
 * @returns {string} Markdown; '' without a judge. The questions that nobody should look at are not in it
 */
export function decisionsToCheck(folder, set) {
  const plan = folder.plan();
  if (plan.judges.length === 0) return '';
  /** @type {Array<{ isDisputed: boolean, text: string }>} */
  const decisions = [];
  for (const task of tasksFor(set, plan).filter(({ question }) => question.split === 'dev')) {
    const record = folder.report(task);
    if (record?.state !== 'finished') continue;
    const question = withLiveValues(task.question, record.live);
    const found = plan.judges.map((judge) => ({ judge, judgement: folder.judgement(judge, task) }));
    if (found.some(({ judgement }) => !judgement)) continue;
    for (const { id, text } of [...question.points, ...question.wrong]) {
      const answers = found.map(({ judge, judgement }) => {
        const quote = judgement?.quotes[id];
        return `  - ${judge}: ${judgement?.decisions[id] ? `yes, because of "${quote}"` : 'no'}`;
      });
      decisions.push({
        isDisputed: new Set(found.map(({ judgement }) => judgement?.decisions[id])).size > 1,
        text: [`- **${nameOf(task)}, ${id}.** ${question.question}`, `  - Does the report say: ${text}`, ...answers]
          .join('\n'),
      });
    }
  }
  if (decisions.length === 0) return '';
  const disputes = decisions.filter(({ isDisputed }) => isDisputed);
  const agreed = decisions.filter(({ isDisputed }) => !isDisputed);
  const random = seededRandom(plan.createdAt);
  const chosen = agreed.map((decision) => ({ decision, order: random() })).sort((a, b) => a.order - b.order)
    .slice(0, LOOK_AT).map(({ decision }) => decision);
  const list = (/** @type {typeof decisions} */ items) => items.map(({ text }) => text).join('\n') || 'None.';
  return `# Decisions to look at

Read the report in the folder "reports" and compare. When more than one of the ten is wrong, do not use this
measurement for a comparison.

## Ten decisions chosen by chance

${list(chosen)}

## Where the judges do not agree

A disputed fact counts as "no", a disputed mistake costs half.

${list(disputes)}
`;
}
