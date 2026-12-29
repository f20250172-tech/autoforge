// @ts-check
/** One run: what it does, what it needs, what came out of it, and its live log. */
import { path } from '../api.js';
import { append, h, replace, syncList } from '../dom.js';
import { formatDateTime, formatDuration, humanize } from '../format.js';
import { renderMarkdown } from '../markdown.js';
import { href } from '../router.js';
import { freshStart, isOvertaken, isRefusal, movedIn, outcomeLine, runOutcome, stepHeadline, stepState, stepsOf, wishOnList } from '../run-outcome.js';
import { buildPhases, isFinished, phaseLabel, projectRemarks, projectStatus, runKind } from '../status.js';
import { askDialog } from '../components/dialog.js';
import { askStrike } from '../components/growth.js';
import { HUMAN_TOPICS, humanTaskCard } from '../components/human-task.js';
import { icon } from '../components/icons.js';
import { answerView } from '../components/citations.js';
import { logView } from '../components/log.js';
import { researchHref } from '../components/research-run.js';
import { runDetail, runRow } from '../components/run-row.js';
import { badge, button, facts, linkButton, notice, pageHeader, progressBar, section, skeleton, time } from '../components/ui.js';
import { openReasons } from './project.js';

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
  /** Why the server did not start this run again. @type {any} */
  let refused = null;

  const header = h('div', { class: 'run-header' });
  const state = h('div', { class: 'stack' });
  const again = h('div', { tabindex: '-1', role: 'status' });
  const tasks = h('div', { class: 'stack' });
  const outcome = h('div', { class: 'stack' });
  const details = h('div', { class: 'stack' });
  const loading = h('div', null);
  append(ctx.root, [loading, header, again, state, tasks, outcome, logView(ctx, id), details]);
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
      badge: badge(runOutcome(run)),
      actions: actions(run),
    }));
    header.dataset.signature = signature;
    if (!isFinished(run.status)) refused = null;
    drawAgain();
    drawState(run, steps, project);
    const pending = humanTasks.filter((/** @type {any} */ t) => t.status === 'pending');
    syncList(tasks, pending, { key: (t) => t.id, signature: (t) => t.status, render: (t) => humanTaskCard(ctx, t, { onAnswered: () => live.refresh() }) });
    replace(outcome, projectLink(project, run), notInstalled(run), overtaken(run), movedInSection(run, project), stepResults(run, project, strike) ?? checkResult(run, project) ?? strikeResult(run) ?? result(run));
    replace(details, childRuns(children), answered(humanTasks), stepList(steps), about(run));
  }

  /** All checks of the project in a run of its own. */
  const checkAgain = () => startWork('check', {}, 'The checks were started.');

  /** @param {{ unmet: number, quote: string }} wish */
  async function strike({ unmet, quote }) {
    if (await askStrike(quote)) await startWork('steps/strike', { unmet, quote }, 'The wish is being taken off the list.');
  }

  /** @param {string} what @param {any} body @param {string} done */
  async function startWork(what, body, done) {
    const answer = await ctx.attempt(() => ctx.api.post(`${path`/api/projects/${current.run.projectId}`}/${what}`, body));
    if (!answer) return live.refresh(); // something else may work on the project, or the list has changed
    ctx.toast(done);
    ctx.refreshStatus();
    ctx.navigate(href(['runs', answer.run.id]));
  }

  /** What the run has moved in before it was stopped, failed or had to wait. @param {any} run @param {any} project */
  function movedInSection(run, project) {
    const there = movedIn(run, project);
    if (!there) return null;
    const busy = !isFinished(run.status);
    return section('In the project already', {}, h('div', { class: 'card stack' },
      there.features.length > 0 ? h('ul', { class: 'plain-list' }, there.features.map((name) => h('li', null, name))) : h('p', null, 'What this run had finished before is in the project.'),
      there.open.length > 0 ? [h('p', null, h('strong', null, 'Still open in the project')), h('ul', { class: 'open-issues' }, there.open.map((issue) => h('li', null, issue)))] : null,
      h('p', { class: 'hint', id: 'moved-in-check' }, busy ? 'All checks can run again when this run is finished.' : 'A new check looks at the project as it is now and brings its status and its report up to date.'),
      h('div', { class: 'actions' }, button('Check again', { icon: 'check', key: 'check', disabled: busy, onClick: checkAgain }))));
  }

  /** The project has changed since, or another run works on it: this run cannot go on, but a new one can do the same. */
  function drawAgain() {
    const { run } = current;
    const reason = refused ?? (run.status === 'failed' && worksOnProject(run) && isRefusal(run.error) ? run.error : null);
    const signature = reason ? `${reason.message} ${reason.details?.runId ?? ''}` : '';
    if (again.dataset.shown === signature) return;
    again.dataset.shown = signature;
    const start = freshStart(run);
    const other = reason?.details?.runId;
    replace(again, reason ? notice('warn', h('p', null, h('strong', null, 'This run cannot go on. '), reason.message),
      h('div', { class: 'actions' },
        start
          ? button(start.to === 'check' ? 'Check again in a new run' : 'Start the step again as a new one', { icon: 'plus', variant: 'primary', key: 'fresh', onClick: () => startFresh(start) })
          : linkButton(href(['projects', run.projectId]), 'Choose it again on the page of the project', { variant: 'primary', key: 'fresh' }),
        other && other !== id ? linkButton(href(['runs', other]), 'Open the other run', { key: 'other' }) : null)) : null);
  }

  /** @param {{ to: 'steps' | 'check', body: any }} start */
  async function startFresh({ to, body }) {
    try {
      const { run } = await ctx.api.post(path`/api/projects/${current.run.projectId}/${to}`, body);
      ctx.toast(to === 'check' ? 'The checks were started.' : 'The work on the step was started.');
      ctx.refreshStatus();
      ctx.navigate(href(['runs', run.id]));
    } catch (err) {
      if (/** @type {any} */ (err)?.status === 409) {
        refused = err;
        drawAgain();
      } else ctx.report(err);
    }
  }

  /** @param {any} run @param {any[]} steps @param {any} project */
  function drawState(run, steps, project) {
    const phases = buildPhases(run, steps, project?.summary?.growth);
    const detail = runDetail(run);
    const working = run.status === 'running';
    replace(
      state,
      // `drawAgain` says why a run was refused, and what to do instead.
      run.status === 'failed' && !(worksOnProject(run) && isRefusal(run.error)) ? notice('bad', h('p', null, h('strong', null, 'This run failed. '), detail), h('p', null, 'Finished steps are kept, so "Try again" continues from there.')) : null,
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
    /** @param {'cancel' | 'pause' | 'resume'} action @param {string} done */
    const send = (action, done) => ctx.attempt(async () => {
      await ctx.api.post(path`/api/runs/${id}/${action}`);
      ctx.toast(done);
      ctx.refreshStatus();
      await live.refresh();
    });
    const retry = async () => {
      try {
        await ctx.api.post(path`/api/runs/${id}/retry`);
        refused = null;
        ctx.toast('The run continues where it stopped.');
        ctx.refreshStatus();
      } catch (err) {
        if (!worksOnProject(run) || /** @type {any} */ (err)?.status !== 409) return ctx.report(err);
        refused = err;
        drawAgain();
        again.focus();
      }
      await live.refresh();
    };
    const cancel = async () => {
      const sure = await askDialog({
        title: 'Cancel this run?', confirm: 'Cancel the run', cancel: 'Keep it running', danger: true,
        body: h('p', null, 'Work stops, and open questions of this run are withdrawn. What is finished is kept, so you can start it again later'
          + (worksOnProject(run) ? ', as long as nothing else has changed the project.' : '.')),
      });
      if (sure) await send('cancel', 'The run is being cancelled.');
    };
    const canPause = ['running', 'queued', 'sleeping', 'waiting_quota'].includes(run.status) && !run.pauseRequested;
    return [
      // Its own page counts the pages and points, and says what was not found.
      isDeepResearch(run) ? linkButton(researchHref(id), 'Open the research', { icon: 'research', key: 'research' }) : null,
      canPause ? button('Pause', { icon: 'pause', key: 'pause', onClick: () => send('pause', 'The run pauses after the current step.') }) : null,
      run.status === 'paused' || (run.pauseRequested && !isFinished(run.status)) ? button('Resume', { icon: 'play', variant: 'primary', key: 'resume', onClick: () => send('resume', 'The run continues.') }) : null,
      run.status === 'failed' || run.status === 'cancelled' ? button('Try again', { icon: 'retry', variant: 'primary', key: 'retry', onClick: retry }) : null,
      !isFinished(run.status) && !run.cancelRequested ? button('Cancel', { icon: 'stop', key: 'cancel', onClick: cancel }) : null,
    ];
  }
}

/** @param {any} project @param {any} run */
function projectLink(project, run) {
  if (!project) return null;
  const remarks = projectRemarks(project.status, project.summary);
  return h('div', { class: 'card project-link' }, icon('projects', 'icon icon-large'),
    h('div', null, h('p', { class: 'card-title' }, project.name), h('p', { class: 'meta' }, badge(projectStatus(project.status, project.summary))),
      remarks.length > 0 ? h('p', { class: 'project-remarks' }, `Also: ${remarks.join(', ')}`) : null),
    linkButton(href(['projects', project.id]), isFinished(run.status) ? 'Open the project' : 'See the project so far', { variant: run.status === 'succeeded' ? 'primary' : 'secondary' }));
}

/** A run that adds to a finished project or checks it, and not one that builds a whole one. @param {any} run */
const worksOnProject = (run) => Boolean(run.projectId && (run.input?.step || run.input?.check || run.input?.strike));

/** @param {any} run */
const isDeepResearch = (run) => run.kind === 'research' && run.input?.depth === 'deep';

/** @param {any} run */
function overtaken(run) {
  return isOvertaken(run) ? notice('info', h('p', null, h('strong', null, 'Another run has stored the state of this project since. '), 'So this run has changed nothing at its end. What you see is what is stored. "Check again" on the page of the project looks at it anew.')) : null;
}

/** What became of the steps that a person asked for. @param {any} run @param {any} project @param {(wish: { unmet: number, quote: string }) => unknown} strike */
function stepResults(run, project, strike) {
  const steps = stepsOf(run);
  if (steps.length === 0) return null;
  // A project has one folder for the attempt that failed last, so an older one is not there any more.
  const newest = steps.findLast((step) => step.lastFailedDir);
  const replaced = (project?.summary?.growth?.tried ?? []).some((/** @type {any} */ t) => t?.lastFailedDir && t.at > run.finishedAt);
  /** @param {any} step */
  const item = (step) => {
    const state = stepState(step);
    const statements = Array.isArray(step.statements) ? step.statements : [];
    const wish = wishOnList(step, project);
    return h('li', { class: 'growth-item' },
      h('h3', null, stepHeadline(step)),
      state === 'declined' ? h('p', { class: 'growth-why' }, 'You said no to this step. The project was not changed.') : null,
      state === 'not kept' ? h('p', { class: 'growth-why' }, h('strong', null, 'Because: '), step.why || 'no attempt passed every check') : null,
      statements.length > 0 ? h('ol', { class: 'statements' }, statements.map((/** @type {any} */ s) => h('li', null, h('p', null, s?.text),
        state === 'kept' ? h('p', { class: 'meta' }, s?.test ? ['Checked by ', h('code', null, s.test)] : 'No test stands for this') : null))) : null,
      (Array.isArray(step.notes) ? step.notes : []).map((/** @type {string} */ note) => h('p', { class: 'meta' }, `Note: ${note}`)),
      wish ? h('div', { class: 'stack' },
        h('p', { class: 'growth-why' }, 'The wish that this step was started for stays on the list of what is not built, because ', wish.why, '. If the step covers it, take it off the list.'),
        h('blockquote', { class: 'request' }, wish.quote),
        h('div', { class: 'actions' }, button('Not needed', { icon: 'close', small: true, key: `strike-${wish.unmet}`, label: `Not needed: ${wish.quote}`, onClick: () => strike(wish) }))) : null,
      state === 'not kept' ? h('p', { class: 'meta' }, 'It changed nothing in the project.',
        step === newest && !replaced ? [' The attempt can be read in ', h('code', null, step.lastFailedDir), ' until another one fails.'] : null) : null);
  };
  return section('What came of it', {}, h('ul', { class: 'rows' }, steps.map(item)));
}

/** What a run that only checked has found. @param {any} run @param {any} project */
function checkResult(run, project) {
  const { output } = run;
  if (!run.input?.check || run.status !== 'succeeded' || !output?.status || isOvertaken(run)) return null;
  // The project knows more than the output of the run, but only as long as no later run has changed it.
  const found = project?.lastRunId === run.id ? { status: project.status, summary: project.summary } : { status: output.status, summary: output };
  const reasons = openReasons(found);
  const failures = Array.isArray(output.verify?.failures) ? output.verify.failures.slice(0, 8) : [];
  return section('What the checks found', {}, h('div', { class: 'card stack' },
    h('p', null, badge(projectStatus(found.status, found.summary))),
    reasons.length > 0 ? reasons.map((reason) => h('p', null, reason))
      : h('p', null, found.status === 'verified' ? 'Every check ran and passed.' : 'The project is not verified. Its report says why.'),
    failures.length > 0 ? h('ul', { class: 'plain-list' }, failures.map((/** @type {any} */ f) => h('li', null, h('code', null, f?.check), ' ', f?.title))) : null));
}

/** @param {any} run */
function strikeResult(run) {
  if (!run.input?.strike || run.status !== 'succeeded') return null;
  const quote = run.output?.struck?.quote;
  return section('What came of it', {}, h('div', { class: 'card stack' },
    h('p', null, 'This wish was taken off the list. It no longer counts as missing.'), quote ? h('blockquote', { class: 'request' }, quote) : null));
}

/** @param {any} run */
function result(run) {
  const output = run.output;
  if (run.status !== 'succeeded' || output === null || output === undefined || run.kind === 'build') return null;
  if (typeof output?.answerMd === 'string') {
    return section(isDeepResearch(run) ? 'Report' : 'Answer', {}, h('div', { class: 'card' }, answerView(output, run.id)));
  }
  const text = typeof output === 'string' ? output : null;
  return section('Result', {}, h('div', { class: 'card' }, text !== null ? renderMarkdown(text) : h('pre', { class: 'code-block', tabindex: '0' }, JSON.stringify(output, null, 2))));
}

/** A tool that was built but not installed: the badge alone does not say what to do. @param {any} run */
const notInstalled = (run) => (runOutcome(run).label === 'Not installed' ? notice('warn', h('p', null, outcomeLine(run))) : null);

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
