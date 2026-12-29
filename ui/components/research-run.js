// @ts-check
/** One research with its progress in numbers, and its report when it is done. */
import { path } from '../api.js';
import { append, h, replace } from '../dom.js';
import { formatNumber, plural, shorten } from '../format.js';
import { href } from '../router.js';
import { runOutcome } from '../run-outcome.js';
import { isFinished } from '../status.js';
import { answerView } from './citations.js';
import { runDetail } from './run-row.js';
import { badge, facts, linkButton, notice, pageHeader, progressBar, section, skeleton } from './ui.js';

/** @typedef {import('../../src/research/deep/progress.js').Progress} Progress */
/** @typedef {import('../../src/research/deep/shapes.js').Report} Report */

/** A question may be a whole page of text; more than this is no heading. */
const HEADING_LENGTH = 160;

/** The page of one research. @param {string} id of its run */
export const researchHref = (id) => href(['research'], { run: id });

/**
 * @param {Progress | null} progress null for a research that is not deep
 * @param {Report} [report] when it is done
 * @returns {Array<[string, string]>} for `facts`
 */
export function progressFacts(progress, report) {
  if (!progress) return [];
  const { pagesRead, points, calls } = progress;
  const found = report ? report.points.filter(({ state }) => state !== 'empty').length : points?.found;
  const unsure = report?.points.filter(({ state }) => state === 'thin').length ?? 0;
  const asked = report ? report.points.length : points?.asked;
  return [
    ['Pages read', formatNumber(pagesRead)],
    [
      report ? 'Points answered' : 'Points with something found',
      asked === undefined ? 'Not planned yet' : `${found} of ${asked}${unsure > 0 ? ` (${unsure} not certain)` : ''}`,
    ],
    ['Questions to the language model', `${calls.used} of at most ${calls.most}`],
  ];
}

/** @param {import('../context.js').Ctx} ctx @param {string} id */
export function researchRun(ctx, id) {
  const back = { href: '#/research', text: 'Research' };
  const runHref = href(['runs', id]);
  const header = h('div', null, pageHeader('Research', { back }));
  const state = h('div', { class: 'stack' });
  // The step stays the same element: a screen reader only announces a change inside one that it knows.
  const step = h('p', { class: 'active-step', 'aria-live': 'polite' });
  const numbers = h('div', { class: 'stack' });
  const card = h('div', { class: 'card stack', hidden: true }, step, numbers);
  const answer = h('div', null);
  const loading = h('div', null);
  append(ctx.root, [header, loading, state, card, answer]);

  ctx.live(loading, {
    skeleton: skeleton(3, 'text'),
    topics: ['run.status', 'run.progress'],
    when: (payload) => payload?.runId === id,
    load: (signal) => ctx.api.get(path`/api/research/runs/${id}`, signal),
    update: draw,
  });

  /** @param {{ run: any, progress: Progress | null }} data */
  function draw({ run, progress }) {
    const question = String(run.input?.question ?? run.title);
    ctx.setTitle(run.title);
    const isDone = isFinished(run.status);
    // Drawn again only when needed: the page heading holds the focus after a page change.
    if (header.dataset.status !== run.status) {
      header.dataset.status = run.status;
      replace(header, pageHeader(shorten(question, HEADING_LENGTH), {
        back, badge: badge(runOutcome(run)),
        actions: linkButton(runHref, isDone ? 'Open the run' : 'Pause, cancel or read the log', { key: 'run' }),
      }), question.length > HEADING_LENGTH ? h('p', { class: 'request' }, question) : null);
    }
    const report = run.status === 'succeeded' ? run.output?.report : undefined;
    const atEnd = isDone && progress ? h('div', { class: 'card' }, facts(progressFacts(progress, report))) : null;
    replace(state, stopped(run), atEnd, missing(report));
    card.hidden = isDone;
    if (!isDone) drawWork(run, progress);
    if (run.status === 'succeeded' && !answer.hasChildNodes()) {
      append(answer, [section('Report', {}, h('div', { class: 'card' }, answerView(run.output ?? {}, id)))]);
    }
  }

  /** @param {any} run @param {Progress | null} progress */
  function drawWork(run, progress) {
    const percent = Math.round(run.progress?.percent ?? 0);
    const text = runDetail(run) || 'Getting started';
    if (step.textContent !== text) step.textContent = text;
    // While it waits for models, the notice above says the same.
    step.hidden = run.status === 'waiting_quota';
    replace(numbers,
      h('div', { class: 'progress-row' },
        progressBar(percent, 'Progress'), h('span', { class: 'meta' }, `${percent}%`)),
      progress ? facts(progressFacts(progress)) : null,
      h('p', { class: 'hint' }, 'You can leave this page. The research goes on, and its report is kept under "Research".'));
  }

  /** Why it does not go on. @param {any} run */
  function stopped(run) {
    const what = (/** @type {string} */ text) => h('p', null, h('strong', null, `${text} `), runDetail(run));
    if (run.status === 'waiting_quota') {
      return notice('warn', what('Waiting for models.'), h('p', null, 'You do not have to do anything.'));
    }
    if (run.status !== 'failed' && run.status !== 'cancelled') return null;
    const isFailed = run.status === 'failed';
    const needsSetup = isFailed && ctx.status()?.llm?.configured === false;
    return notice(isFailed ? 'bad' : 'neutral',
      what(isFailed ? 'This research failed.' : 'This research was cancelled.'),
      needsSetup ? h('p', null, h('a', { href: '#/setup' }, 'Set up a language model'), ' first.') : null,
      h('p', null, 'What it has done so far is kept. ', h('a', { href: runHref }, 'Open the run'),
        ' and press "Try again" to go on.'));
  }
}

/** @param {Report} [report] */
function missing(report) {
  if (!report || report.open.length === 0) return null;
  return notice('warn',
    h('p', null, h('strong', null, `Not found: ${plural(report.open.length, 'point')}. `),
      'The report says where AutoForge looked.'),
    h('ul', null, report.open.map((ask) => h('li', null, ask))));
}
