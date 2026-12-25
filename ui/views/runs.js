// @ts-check
import { append, h } from '../dom.js';
import { query } from '../api.js';
import { href } from '../router.js';
import { RUN_FILTERS } from '../status.js';
import { runRow } from '../components/run-row.js';
import { button, emptyState, linkButton, pageHeader, select, skeleton } from '../components/ui.js';

const PAGE = 50;

/** @param {import('../context.js').Ctx} ctx */
export function runsView(ctx) {
  const filter = RUN_FILTERS.find((f) => f.id === ctx.query.show) ?? RUN_FILTERS[0];
  const kind = ['build', 'research', 'workflow'].includes(ctx.query.kind) ? ctx.query.kind : '';
  let limit = PAGE;
  const list = h('div', { class: 'min-list' });
  const kinds = select(
    [{ value: '', label: 'All kinds' }, { value: 'build', label: 'Builds' }, { value: 'research', label: 'Research' }, { value: 'workflow', label: 'Workflows' }],
    kind,
    { 'aria-label': 'Kind of run' },
  );
  kinds.addEventListener('change', () => ctx.navigate(href(['runs'], { show: ctx.query.show, kind: kinds.value })));
  append(ctx.root, [
    pageHeader('Runs', { intro: 'Every piece of work AutoForge did or is doing. Open one to see its steps and its log.' }),
    h(
      'div',
      { class: 'filters' },
      h('nav', { class: 'tabs', 'aria-label': 'Filter runs' }, RUN_FILTERS.map((f) =>
        h('a', { href: href(['runs'], { show: f.id === 'all' ? '' : f.id, kind }), 'aria-current': f.id === filter.id ? 'true' : undefined }, f.label))),
      kinds,
    ),
    list,
  ]);
  /** @type {{ refresh: () => Promise<void> }} */
  const live = ctx.live(list, {
    skeleton: skeleton(8),
    topics: ['run.status'],
    load: (signal) => ctx.api.get('/api/runs' + query({ status: filter.statuses.join(','), kind, limit: limit + 1 }), signal),
    render({ runs }) {
      if (runs.length === 0) {
        return filter.id === 'all' && !kind
          ? emptyState('Nothing has run yet', 'Go to Home and describe what you want to build.', linkButton('#/', 'Build something', { variant: 'primary' }))
          : emptyState('No runs here', 'No run matches this filter.', linkButton('#/runs', 'Show all runs'));
      }
      return [
        h('ul', { class: 'rows' }, runs.slice(0, limit).map(runRow)),
        runs.length > limit ? h('div', { class: 'actions centered' }, button('Show more', { key: 'more', onClick: () => { limit = Math.min(limit + PAGE, 450); return live.refresh(); } })) : null,
      ];
    },
  });
}
