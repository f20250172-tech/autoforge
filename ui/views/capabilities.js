// @ts-check
/** What AutoForge can use: installed capabilities, all tools, and the blueprints. */
import { path } from '../api.js';
import { append, h } from '../dom.js';
import { capabilityStatus } from '../status.js';
import { askDialog } from '../components/dialog.js';
import { badge, button, emptyState, pageHeader, section, skeleton, time } from '../components/ui.js';

const RISKS = /** @type {Record<string, string>} */ ({ safe: 'Only reads', write: 'Changes files', exec: 'Runs programs', network: 'Uses the internet' });

/** One entry per name: the version in use, and the older ones it could go back to. @param {any[]} records */
export function groupCapabilities(records) {
  /** @type {Map<string, any[]>} */
  const byName = new Map();
  for (const r of records) byName.set(r.name, [...(byName.get(r.name) ?? []), r]);
  return [...byName.values()].map((versions) => ({
    current: versions.find((v) => v.status === 'active') ?? versions.find((v) => v.status === 'disabled') ?? versions[0],
    older: versions.filter((v) => v.status === 'superseded'),
  }));
}

/** @param {import('../context.js').Ctx} ctx */
export function capabilitiesView(ctx) {
  const body = h('div', { class: 'stack-large' });
  append(ctx.root, [
    pageHeader('Capabilities', { intro: 'Tools, blueprints and workflows that AutoForge can use while it works. Projects you built can be added here.' }),
    body,
  ]);
  const live = ctx.live(body, {
    skeleton: skeleton(3, 'card'),
    topics: ['run.status'],
    load: (signal) => ctx.api.get('/api/capabilities', signal),
    render: ({ capabilities, tools, blueprints }) => [
      section('Installed', {}, capabilities.length === 0
        ? emptyState('Nothing installed yet', 'Ask for "a tool that AutoForge can use itself" when you build something, or open a finished project and add it.')
        : h('ul', { class: 'card-list' }, groupCapabilities(capabilities).map((g) => h('li', null, capabilityCard(g.current, g.older))))),
      section('Blueprints', { intro: 'Complete, tested projects that AutoForge adapts to your request.' }, blueprints.length === 0
        ? h('p', { class: 'hint' }, 'No blueprints.')
        : h('ul', { class: 'card-list' }, blueprints.map((/** @type {any} */ b) => h('li', null, h('article', { class: 'card' },
            h('div', { class: 'card-head' }, h('h3', null, b.title || b.name), h('span', { class: 'chip' }, `version ${b.version}`)), h('p', { class: 'card-text' }, b.description)))))),
      section('All tools', { intro: 'What agents and workflow steps can use.' }, h('ul', { class: 'tool-list' }, tools.map((/** @type {any} */ t) =>
        h('li', null, h('p', null, h('code', null, t.name), h('span', { class: `chip risk-${t.risk}` }, RISKS[t.risk] ?? t.risk)), h('p', { class: 'meta' }, t.description))))),
    ],
  });

  /** @param {any} c @param {any[]} older */
  function capabilityCard(c, older) {
    const failed = (c.validation?.checks ?? []).filter((/** @type {any} */ x) => !x.ok);
    const toolNames = (c.manifest?.tools ?? []).map((/** @type {any} */ t) => t.name);
    /** @param {'enable' | 'disable' | 'rollback'} action @param {string} done */
    const send = (action, done) => ctx.attempt(async () => {
      await ctx.api.post(path`/api/capabilities/${c.name}/${action}`);
      ctx.toast(done);
      await live.refresh();
    });
    return h('article', { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', null, c.manifest?.title || c.name), h('span', { class: 'card-badges' }, h('span', { class: 'chip' }, `version ${c.version}`), badge(capabilityStatus(c.status)))),
      h('p', { class: 'card-text' }, c.manifest?.description ?? ''),
      h('p', { class: 'meta' }, c.origin?.builtIn ? 'Comes with AutoForge' : 'Added ', c.origin?.builtIn ? null : time(c.installedAt), toolNames.length > 0 ? ` · tools: ${toolNames.join(', ')}` : ''),
      failed.length > 0 ? h('ul', { class: 'field-error' }, failed.map((/** @type {any} */ x) => h('li', null, `${x.name}: ${x.detail}`))) : null,
      h('div', { class: 'actions' },
        c.status === 'active' ? button('Switch off', { small: true, label: `Switch off ${c.name}`, key: `power-${c.name}`, onClick: () => send('disable', `${c.name} is off.`) }) : null,
        c.status === 'disabled' ? button('Switch on', { small: true, variant: 'primary', label: `Switch on ${c.name}`, key: `power-${c.name}`, onClick: () => send('enable', `${c.name} is on.`) }) : null,
        older.length > 0 ? button(`Go back to version ${older[0].version}`, { small: true, key: `back-${c.name}`, onClick: () => rollback(c, older[0], send) }) : null,
        button('Remove', { small: true, variant: 'quiet', icon: 'trash', label: `Remove ${c.name}`, key: `remove-${c.name}`, onClick: () => remove(c) })));
  }

  /** @param {any} c @param {any} target @param {(action: 'rollback', done: string) => Promise<unknown>} send */
  async function rollback(c, target, send) {
    const sure = await askDialog({ title: `Go back to version ${target.version}?`, confirm: 'Go back', body: h('p', null, `Version ${c.version} of ${c.name} is replaced by the earlier version.`) });
    if (sure) await send('rollback', `${c.name} ${target.version} is in use again.`);
  }

  /** @param {any} c */
  async function remove(c) {
    const sure = await askDialog({
      title: `Remove ${c.name}?`, confirm: 'Remove', danger: true,
      body: h('p', null, 'All versions are deleted. Workflows that use its tools will fail until you change them.'),
      onConfirm: async () => Boolean(await ctx.attempt(() => ctx.api.del(path`/api/capabilities/${c.name}`))),
    });
    if (!sure) return;
    ctx.toast(`${c.name} was removed.`);
    await live.refresh();
  }
}
