// @ts-check
import { append, h } from '../dom.js';
import { shorten } from '../format.js';
import { href } from '../router.js';
import { projectRemarks, projectStatus } from '../status.js';
import { badge, emptyState, externalLink, linkButton, pageHeader, skeleton, time } from '../components/ui.js';

const KINDS = /** @type {Record<string, string>} */ ({ app: 'App', capability: 'Tool', workflow: 'Automation' });

/** @param {any} project @param {{ compact?: boolean }} [options] */
export function projectCard(project, options = {}) {
  const what = project.summary?.description || project.request;
  const remarks = projectRemarks(project.status, project.summary);
  return h(
    'article',
    { class: 'card project-card' },
    h('div', { class: 'card-head' }, h(options.compact ? 'h3' : 'h2', null, h('a', { href: href(['projects', project.id]), dataset: { key: project.id } }, project.name)), badge(projectStatus(project.status, project.summary))),
    remarks.length > 0 ? h('p', { class: 'project-remarks' }, `Also: ${remarks.join(', ')}`) : null,
    what ? h('p', { class: 'card-text' }, shorten(what, options.compact ? 110 : 220)) : null,
    h('p', { class: 'meta' }, KINDS[project.kind] ?? 'Project', ' · ', project.status === 'building' ? 'started ' : 'built ', time(project.status === 'building' ? project.createdAt : project.updatedAt)),
    project.running ? h('p', { class: 'running' }, 'Running at ', externalLink(project.running.url, project.running.url)) : null,
  );
}

/** @param {import('../context.js').Ctx} ctx */
export function projectsView(ctx) {
  const list = h('div', { class: 'min-list' });
  append(ctx.root, [
    pageHeader('Projects', {
      intro: 'What AutoForge has built. "Verified" means that every check ran and passed.',
      actions: linkButton('#/', 'Build something', { icon: 'plus' }),
    }),
    list,
  ]);
  ctx.live(list, {
    skeleton: skeleton(4, 'card'),
    topics: ['run.status'],
    load: (signal) => ctx.api.get('/api/projects', signal),
    render({ projects }) {
      const shown = projects.filter((/** @type {any} */ p) => p.status !== 'archived');
      return shown.length === 0
        ? emptyState('No projects yet', 'Describe what you want on the Home page. The finished project appears here, ready to start and to download.', linkButton('#/', 'Go to Home', { variant: 'primary' }))
        : h('ul', { class: 'card-grid' }, shown.map((/** @type {any} */ p) => h('li', null, projectCard(p))));
    },
  });
}
