// @ts-check
/** How a run looks in lists. */
import { h } from '../dom.js';
import { formatDuration, formatUntil } from '../format.js';
import { href } from '../router.js';
import { outcomeLine, runOutcome } from '../run-outcome.js';
import { isFinished, phaseLabel, runKind } from '../status.js';
import { badge, progressBar, time } from './ui.js';

/** @param {any} run @returns {string} the current step, or why it waits, in words */
export function runDetail(run) {
  if (run.status === 'failed') return run.error?.message ?? 'It failed without a message.';
  if (run.status === 'waiting_human') return run.waitReason ?? 'Waiting for your answer.';
  if (run.status === 'waiting_quota') {
    return run.wakeAt ? `The free model limits are used up. It continues at about ${formatUntil(run.wakeAt)}.` : 'The free model limits are used up for the moment.';
  }
  if (run.status === 'paused') return 'Paused. Press Resume to continue.';
  if (run.status === 'queued') return 'Waiting for its turn.';
  if (run.status === 'sleeping') return /^waiting for child run/.test(run.waitReason ?? '') ? 'Waiting for a part of the work that runs separately.' : run.wakeAt ? `Continues at ${formatUntil(run.wakeAt)}.` : 'Waiting.';
  if (isFinished(run.status)) return '';
  const { phase = '', detail = '' } = run.progress ?? {};
  return [phaseLabel(phase), detail].filter(Boolean).join(': ');
}

/** @param {any} run */
export function runRow(run) {
  const detail = runDetail(run) || outcomeLine(run);
  const took = isFinished(run.status) && run.startedAt && run.finishedAt ? ` · took ${formatDuration(run.finishedAt - run.startedAt)}` : '';
  return h(
    'li',
    { class: 'row' },
    h(
      'a',
      { class: 'row-main', href: href(['runs', run.id]), dataset: { key: run.id } },
      h('span', { class: 'row-title' }, run.title),
      h('span', { class: 'meta' }, runKind(run.kind), ' · ', time(run.createdAt), took),
      detail && run.status !== 'queued' ? h('span', { class: `row-detail${run.status === 'failed' ? ' is-bad' : ''}` }, detail) : null,
      run.status === 'running' ? progressBar(run.progress?.percent, `Progress of ${run.title}`) : null,
    ),
    badge(runOutcome(run)),
  );
}
