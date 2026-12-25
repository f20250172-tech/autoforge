// @ts-check
/** What AutoForge does now, what it needs, and the box to ask for something new. */
import { append, h, replace, syncList } from '../dom.js';
import { formatCompact, formatNumber, plural } from '../format.js';
import { href } from '../router.js';
import { overallStatus, phaseLabel, runStatus } from '../status.js';
import { buildForm } from '../components/build-form.js';
import { HUMAN_TOPICS, humanTaskCard } from '../components/human-task.js';
import { icon } from '../components/icons.js';
import { runDetail, runRow } from '../components/run-row.js';
import { badge, emptyState, facts, linkButton, progressBar, section, skeleton } from '../components/ui.js';
import { projectCard } from './projects.js';

/** @param {import('../context.js').Ctx} ctx */
export function homeView(ctx) {
  const headline = h('div', { class: 'headline', role: 'status' });
  const tasks = h('div', { class: 'stack' });
  const inboxLink = linkButton('#/inbox', 'Open inbox', { small: true, variant: 'quiet' });
  const more = inboxLink.querySelector('span');
  const tasksSection = section('Waiting for you', { actions: inboxLink }, tasks);
  tasksSection.hidden = true;
  const lessonsWaiting = h('div', { class: 'card lessons-waiting', role: 'status' });
  lessonsWaiting.hidden = true;
  const activeList = h('div', { class: 'stack' });
  const activeSection = section('In progress', {}, activeList);
  activeSection.hidden = true;
  const recent = h('div', { class: 'min-list' });
  const projects = h('div', { class: 'min-list' });
  const usage = h('div', { class: 'min-text' });

  append(ctx.root, [
    h('h1', { tabindex: '-1', class: 'visually-hidden' }, 'Home'),
    headline,
    tasksSection,
    lessonsWaiting,
    buildForm(ctx),
    activeSection,
    h(
      'div',
      { class: 'two-columns' },
      section('Recent runs', { actions: linkButton('#/runs', 'All runs', { small: true, variant: 'quiet' }) }, recent),
      section('Projects', { actions: linkButton('#/projects', 'All projects', { small: true, variant: 'quiet' }) }, projects),
    ),
    section('Models today', {}, usage),
  ]);

  ctx.watchStatus((status) => {
    const s = overallStatus(status);
    const signature = `${s.label}|${s.detail}`;
    if (headline.dataset.signature === signature) return;
    headline.dataset.signature = signature;
    headline.className = `headline tone-${s.tone}`;
    replace(headline, h('span', { class: `pulse${s.state === 'working' ? ' is-working' : ''}`, 'aria-hidden': 'true' }), h('div', null, h('p', { class: 'headline-title' }, s.label), h('p', { class: 'headline-detail' }, s.detail)),
      s.state === 'setup' ? linkButton('#/setup', 'Set up', { variant: 'primary' }) : null);
  });

  const inbox = ctx.live(tasks, {
    topics: HUMAN_TOPICS,
    load: (signal) => ctx.api.get('/api/human-tasks?status=pending', signal),
    /** @param {{ tasks: any[] }} data */
    update({ tasks: list }) {
      tasksSection.hidden = list.length === 0;
      more.textContent = list.length > 1 ? `Then ${list.length - 1} more in the inbox` : 'Open inbox';
      // One at a time, oldest first, so that the box below stays in reach.
      syncList(tasks, list.toSorted((a, b) => a.createdAt - b.createdAt).slice(0, 1), {
        key: (t) => t.id,
        signature: (t) => t.status,
        render: (t) => humanTaskCard(ctx, t, { showRun: true, compact: true, onAnswered: () => inbox.refresh() }),
      });
    },
  });

  ctx.live(lessonsWaiting, {
    topics: ['run.status'],
    load: async (signal) => (await ctx.api.get('/api/lessons?status=proposed', signal)).counts.proposed,
    update(/** @type {number} */ count) {
      lessonsWaiting.hidden = count === 0;
      replace(lessonsWaiting,
        h('p', null, `${plural(count, 'lesson')} from your builds ${count === 1 ? 'waits' : 'wait'} for your decision. Later builds use ${count === 1 ? 'it' : 'them'} only if you approve.`),
        linkButton('#/lessons', count === 1 ? 'Read it' : 'Read them', { small: true }));
    },
  });

  ctx.live(recent, {
    skeleton: skeleton(5),
    topics: ['run.status'],
    load: (signal) => ctx.api.get('/api/runs?limit=30', signal),
    render({ runs }) {
      const top = runs.filter((/** @type {any} */ r) => r.parentRunId === null);
      const isActive = (/** @type {any} */ r) => ['running', 'waiting_quota'].includes(r.status);
      showActive(top.filter(isActive));
      const others = top.filter((/** @type {any} */ r) => !isActive(r));
      if (others.length > 0) return h('ul', { class: 'rows' }, others.slice(0, 6).map(runRow));
      return top.length > 0
        ? h('p', { class: 'hint' }, 'Finished runs appear here.')
        : emptyState('Nothing has run yet', 'Describe something above and press Build. You can watch every step here.');
    },
  });

  /** @param {any[]} runs */
  function showActive(runs) {
    activeSection.hidden = runs.length === 0;
    syncList(activeList, runs, { key: (r) => r.id, signature: (r) => r.status + r.title, render: activeCard });
  }
  /** @param {any} run */
  function activeCard(run) {
    const step = h('p', { class: 'active-step' }, runDetail(run) || 'Getting started');
    const bar = progressBar(run.progress?.percent, `Progress of ${run.title}`);
    const percent = h('span', { class: 'meta' }, `${Math.round(run.progress?.percent ?? 0)}%`);
    const card = h(
      'article',
      { class: 'card active-run' },
      h('div', { class: 'card-head' }, h('h3', null, h('a', { href: href(['runs', run.id]) }, run.title)), badge(runStatus(run.status))),
      step,
      h('div', { class: 'progress-row' }, bar, percent),
    );
    card.dataset.runId = run.id;
    return card;
  }
  ctx.on('run.progress', ({ runId, progress }) => {
    const card = [...activeList.children].find((n) => /** @type {HTMLElement} */ (n).dataset.runId === runId);
    if (!card) return;
    const step = card.querySelector('.active-step');
    if (step) step.textContent = [phaseLabel(progress?.phase ?? ''), progress?.detail].filter(Boolean).join(': ');
    const bar = /** @type {HTMLProgressElement | null} */ (card.querySelector('progress'));
    if (bar) bar.value = progress?.percent ?? 0;
    const percent = card.querySelector('.progress-row .meta');
    if (percent) percent.textContent = `${Math.round(progress?.percent ?? 0)}%`;
  });

  ctx.live(projects, {
    skeleton: skeleton(3),
    topics: ['run.status'],
    load: (signal) => ctx.api.get('/api/projects', signal),
    render({ projects: list }) {
      const shown = list.filter((/** @type {any} */ p) => p.status !== 'archived').slice(0, 4);
      return shown.length === 0
        ? emptyState('No projects yet', 'Everything AutoForge builds for you appears here, ready to start.')
        : h('ul', { class: 'card-list' }, shown.map((/** @type {any} */ p) => h('li', null, projectCard(p, { compact: true }))));
    },
  });

  ctx.live(usage, {
    skeleton: skeleton(1, 'text'),
    topics: ['run.status'],
    load: (signal) => ctx.api.get('/api/usage?days=7', signal),
    render({ today, freellmapi }) {
      const failed = Math.max(0, (today?.calls ?? 0) - (today?.okCalls ?? 0));
      return [
        facts([
          ['Requests', formatNumber(today?.calls)],
          ['Failed and retried', formatNumber(failed)],
          ['Tokens (units of text)', formatCompact((today?.promptTokens ?? 0) + (today?.completionTokens ?? 0))],
          ['FreeLLMAPI this month', freellmapi ? `${formatNumber(freellmapi.requests)} requests` : null],
        ]),
        (today?.calls ?? 0) === 0 ? h('p', { class: 'hint' }, 'No model was used today.') : null,
        failed > 0 ? h('p', { class: 'hint' }, icon('info', 'icon icon-inline'), ' Failed requests are normal with free models. AutoForge tries another one.') : null,
      ];
    },
  });
}
