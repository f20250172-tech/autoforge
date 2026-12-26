// @ts-check
/** One run: what it does, what it needs, what came out of it, and its live log. */
import { path } from '../api.js';
import { append, h, replace, syncList } from '../dom.js';
import { formatDateTime, formatDuration, humanize } from '../format.js';
import { renderMarkdown } from '../markdown.js';
import { href } from '../router.js';
import { buildPhases, isFinished, phaseLabel, projectStatus, runKind, runStatus } from '../status.js';
import { askDialog } from '../components/dialog.js';
import { HUMAN_TOPICS, humanTaskCard } from '../components/human-task.js';
import { icon } from '../components/icons.js';
import { citationList } from '../components/citations.js';
import { logView } from '../components/log.js';
import { runDetail, runRow } from '../components/run-row.js';
import { badge, button, facts, linkButton, notice, pageHeader, progressBar, section, skeleton, time } from '../components/ui.js';

const PHASE_WORDS = { done: 'done', current: 'in progress', stopped: 'stopped here', todo: 'not started' };
const TRIGGERS = /** @type {Record<string, string>} */ ({
  manual: 'You', cli: 'The command line', schedule: 'A schedule', webhook: 'Another program', event: 'An event', backlog: 'The backlog', child: 'Another run',
});

/** @param {import('../context.js').Ctx} ctx */
export function runView(ctx) {
  const id = ctx.params.id;
  const mine = (/** @type {any} */ e) => e?.runId === id;
  /** @type {any} */
  let current = null;

  const header = h('div', { class: 'run-header' });
  const state = h('div', { class: 'stack' });
  const tasks = h('div', { class: 'stack' });
  const outcome = h('div', { class: 'stack' });
  const details = h('div', { class: 'stack' });
  const loading = h('div', null);
  append(ctx.root, [loading, header, state, tasks, outcome, logView(ctx, id), details]);
  replace(header, pageHeader('Run', { back: { href: '#/runs', text: 'All runs' } }));

  const live = ctx.live(loading, {
    skeleton: skeleton(3, 'text'),
    // Phases and finished steps change with the progress, not only with the status.
    topics: [...HUMAN_TOPICS, 'run.progress'],
    when: (payload) => mine(payload) || current?.children.some((/** @type {any} */ c) => c.id === payload?.runId),
    load: (signal) => ctx.api.get(path`/api/runs/${id}`, signal),
    update: draw,
  });

  /** @param {any} data */
  function draw(data) {
    current = data;
    const { run, steps, humanTasks, children, project } = data;
    ctx.setTitle(run.title);
    const signature = JSON.stringify([run.title, run.status, run.pauseRequested, run.cancelRequested]);
    // Drawn again only when needed: the page heading holds the focus after a page change.
    if (header.dataset.signature !== signature) replace(header, pageHeader(run.title, {
      back: run.parentRunId ? { href: href(['runs', run.parentRunId]), text: 'The run that started this one' } : { href: '#/runs', text: 'All runs' },
      badge: badge(runStatus(run.status)),
      actions: actions(run),
    }));
    header.dataset.signature = signature;
    drawState(run, steps);
    const pending = humanTasks.filter((/** @type {any} */ t) => t.status === 'pending');
    syncList(tasks, pending, { key: (t) => t.id, signature: (t) => t.status, render: (t) => humanTaskCard(ctx, t, { onAnswered: () => live.refresh() }) });
    replace(outcome, projectLink(project, run), result(run));
    replace(details, childRuns(children), answered(humanTasks), stepList(steps), about(run));
  }

  /** @param {any} run @param {any[]} steps */
  function drawState(run, steps) {
    const phases = buildPhases(run, steps);
    const detail = runDetail(run);
    const working = run.status === 'running';
    replace(
      state,
      run.status === 'failed' ? notice('bad', h('p', null, h('strong', null, 'This run failed. '), detail), h('p', null, 'Finished steps are kept, so "Try again" continues from there.')) : null,
      run.status === 'waiting_quota' ? notice('warn', h('p', null, h('strong', null, 'Waiting for models. '), detail), h('p', null, 'You do not have to do anything.')) : null,
      run.pauseRequested && working ? notice('info', 'It pauses after the current step.') : null,
      run.cancelRequested && !isFinished(run.status) ? notice('info', 'It is being cancelled.') : null,
      !isFinished(run.status)
        ? h('div', { class: 'card' },
            h('p', { class: 'active-step', 'aria-live': 'polite' }, working ? detail || 'Getting started' : run.status === 'waiting_quota' ? phaseLabel(run.progress?.phase ?? '') || 'Waiting' : detail),
            h('div', { class: 'progress-row' }, progressBar(run.progress?.percent, 'Progress'), h('span', { class: 'meta' }, `${Math.round(run.progress?.percent ?? 0)}%`)))
        : null,
      phases.length > 0
        ? h('ol', { class: 'timeline', 'aria-label': 'Phases of this build' }, phases.map((p) =>
            h('li', { class: `phase is-${p.state}`, 'aria-current': p.state === 'current' ? 'step' : undefined },
              h('span', { class: 'phase-mark', 'aria-hidden': 'true' }, p.state === 'done' ? icon('check') : p.state === 'stopped' ? icon('close') : null),
              h('span', null, p.label), h('span', { class: 'visually-hidden' }, ` (${PHASE_WORDS[p.state]})`))))
        : null,
    );
  }

  /** @param {any} run */
  function actions(run) {
    /** @param {'cancel' | 'pause' | 'resume' | 'retry'} action @param {string} done */
    const send = (action, done) => ctx.attempt(async () => {
      await ctx.api.post(path`/api/runs/${id}/${action}`);
      ctx.toast(done);
      ctx.refreshStatus();
      await live.refresh();
    });
    const cancel = async () => {
      const sure = await askDialog({
        title: 'Cancel this run?', confirm: 'Cancel the run', cancel: 'Keep it running', danger: true,
        body: h('p', null, 'Work stops, and open questions of this run are withdrawn. What is finished is kept, so you can start it again later.'),
      });
      if (sure) await send('cancel', 'The run is being cancelled.');
    };
    const canPause = ['running', 'queued', 'sleeping', 'waiting_quota'].includes(run.status) && !run.pauseRequested;
    return [
      canPause ? button('Pause', { icon: 'pause', key: 'pause', onClick: () => send('pause', 'The run pauses after the current step.') }) : null,
      run.status === 'paused' || (run.pauseRequested && !isFinished(run.status)) ? button('Resume', { icon: 'play', variant: 'primary', key: 'resume', onClick: () => send('resume', 'The run continues.') }) : null,
      run.status === 'failed' || run.status === 'cancelled' ? button('Try again', { icon: 'retry', variant: 'primary', key: 'retry', onClick: () => send('retry', 'The run continues where it stopped.') }) : null,
      !isFinished(run.status) && !run.cancelRequested ? button('Cancel', { icon: 'stop', key: 'cancel', onClick: cancel }) : null,
    ];
  }
}

/** @param {any} project @param {any} run */
function projectLink(project, run) {
  if (!project) return null;
  return h('div', { class: 'card project-link' }, icon('projects', 'icon icon-large'),
    h('div', null, h('p', { class: 'card-title' }, project.name), h('p', { class: 'meta' }, badge(projectStatus(project.status, project.summary)))),
    linkButton(href(['projects', project.id]), isFinished(run.status) ? 'Open the project' : 'See the project so far', { variant: run.status === 'succeeded' ? 'primary' : 'secondary' }));
}

/** @param {any} run */
function result(run) {
  const output = run.output;
  if (run.status !== 'succeeded' || output === null || output === undefined || run.kind === 'build') return null;
  if (typeof output?.answerMd === 'string') {
    return section('Answer', {}, h('div', { class: 'card' }, renderMarkdown(output.answerMd), citationList(output.citations)));
  }
  const text = typeof output === 'string' ? output : null;
  return section('Result', {}, h('div', { class: 'card' }, text !== null ? renderMarkdown(text) : h('pre', { class: 'code-block', tabindex: '0' }, JSON.stringify(output, null, 2))));
}

/** @param {any[]} children */
function childRuns(children) {
  return children.length > 0 ? section('Parts that run separately', {}, h('ul', { class: 'rows' }, children.map(runRow))) : null;
}

/** @param {any[]} tasks */
function answered(tasks) {
  const done = tasks.filter((t) => t.status === 'answered');
  if (done.length === 0) return null;
  return section('Your answers', {}, h('ul', { class: 'plain-list' }, done.map((t) =>
    h('li', null, h('strong', null, t.title), ' — ', answerText(t), h('span', { class: 'meta' }, ' · ', time(t.answeredAt))))));
}

/** @param {any} task */
function answerText(task) {
  const a = task.answer ?? {};
  if (task.kind === 'approval') return `${a.approved ? 'Approved' : 'Rejected'}${a.comment ? `: ${a.comment}` : ''}`;
  if (task.kind === 'choice') return (task.options ?? []).find((/** @type {any} */ o) => o.value === a.value)?.label ?? String(a.value);
  return JSON.stringify(a);
}

const STEP_STATES = /** @type {Record<string, string>} */ ({ done: 'Done', running: 'Working', failed: 'Failed' });

/** @param {any[]} steps */
function stepList(steps) {
  if (steps.length === 0) return null;
  return h('details', { class: 'section', dataset: { key: 'steps' } },
    h('summary', null, `All steps (${steps.length})`),
    h('div', { class: 'scroll-x', tabindex: '0', role: 'group', 'aria-label': 'Steps' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Step'), h('th', null, 'State'), h('th', null, 'Time'), h('th', null, 'Attempts'))),
      h('tbody', null, steps.map((s) => h('tr', null,
        h('td', null, stepName(s.key)), h('td', null, STEP_STATES[s.status] ?? s.status),
        h('td', null, s.finishedAt ? formatDuration(s.finishedAt - s.startedAt) : '–'), h('td', null, String(s.attempt))))))));
}

/** `gen:src/app.js` → `Write src/app.js` @param {string} key */
function stepName(key) {
  const [prefix, ...rest] = String(key).split(':');
  const tail = rest.join(':');
  const words = /** @type {Record<string, string>} */ ({ gen: 'Write', unit: 'Test', gate: 'Your approval:', human: 'Your answer:', child: 'Separate run:', sleep: 'Wait:', repair: 'Repair, round', review: 'Review, round', verify: 'Checks:' });
  return tail && Object.hasOwn(words, prefix) ? `${words[prefix]} ${tail}` : humanize(key);
}

/** @param {any} run */
function about(run) {
  const request = run.input?.request ?? run.input?.question ?? run.input?.step?.wish;
  return h('details', { class: 'section', dataset: { key: 'about' } }, h('summary', null, 'About this run'),
    request ? h('blockquote', { class: 'request' }, String(request)) : null,
    facts([
      ['Kind', runKind(run.kind)], ['Started by', TRIGGERS[run.trigger] ?? run.trigger], ['Created', formatDateTime(run.createdAt)],
      ['Started', run.startedAt ? formatDateTime(run.startedAt) : null], ['Finished', run.finishedAt ? formatDateTime(run.finishedAt) : null],
      ['Production hours', run.ignoreWindow ? 'Ignored for this run' : null], ['Number', run.id],
    ]));
}
