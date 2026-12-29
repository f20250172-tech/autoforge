// @ts-check
/** Where a deep research searches: every source with its state, its work so far and who made it. */
import { path } from '../api.js';
import { h } from '../dom.js';
import { formatNumber, formatUntil, plural } from '../format.js';
import { badge, button, notice, skeleton, time } from './ui.js';

/** @typedef {import('../../src/research/deep/source-states.js').SourceState} SourceState */
/** @typedef {import('../status.js').StatusLabel} StatusLabel */

/** The list of the tools that AutoForge can build for its own research. */
const ROADMAP = 'deep-research';
/** @type {Record<SourceState['from'], string>} */
const FROM = { built: 'Built by AutoForge', added: 'Installed by you', own: 'Part of AutoForge' };

/**
 * @param {SourceState} source @param {number} [now]
 * @returns {{ badge: StatusLabel, about: string, numbers: string, rest: string }} `rest`: '' when it does not rest
 */
export function sourceView(source, now = Date.now()) {
  const { state, callsToday: calls, perDay, results } = source;
  const today = perDay === null ? plural(calls, 'request') : `${formatNumber(calls)} of ${plural(perDay, 'request')}`;
  // A statement counts for the source that found its page, not for the program that opened it.
  const work = source.role === 'research.read'
    ? [`${plural(results, 'page')} so far`]
    : [`${plural(results, 'result')} so far`, `${plural(source.claims, 'statement')} used in reports`];
  const problem = source.lastError ? `Last problem: ${source.lastError}` : '';
  const rest = [`Rests until ${formatUntil(source.restUntil, now)}.`, source.why, problem].filter(Boolean).join(' ');
  return {
    badge: state === 'resting' ? { label: 'Resting', tone: 'warn' } : { label: 'Ready', tone: 'ok' },
    about: `${FROM[source.from]}, ${source.does}`,
    // Three zeros in each row of a new installation say less than this.
    numbers: source.calls === 0 ? 'Not used yet' : [`${today} today`, ...work].join(' · '),
    rest: state === 'resting' ? rest : '',
  };
}

/**
 * What to say about tools that AutoForge can still build.
 * @param {SourceState[]} sources @param {any} [roadmap] missing when this installation has none
 * @returns {{ title: string, text: string } | null} null when all of them are there
 */
export function buildHint(sources, roadmap) {
  if (!roadmap || roadmap.installed >= roadmap.total) return null;
  const count = `${roadmap.installed} of ${plural(roadmap.total, 'tool')} installed.`;
  if (roadmap.items.some((/** @type {any} */ { state }) => state === 'waiting' || state === 'building')) {
    const text = `${count} Each one is used as soon as it has passed its checks.`;
    return { title: 'AutoForge is building search tools for you.', text };
  }
  if (sources.some(({ from }) => from === 'built')) {
    return { title: 'AutoForge can build more search tools for you.', text: count };
  }
  const text = 'Each one asks a free source, such as a list of studies, and has to pass its checks before it is used. '
    + 'A deep research finds more with them.';
  return { title: 'AutoForge can build search tools for you.', text };
}

/** @param {import('../context.js').Ctx} ctx @param {HTMLElement} container */
export function researchTools(ctx, container) {
  const live = ctx.live(container, {
    skeleton: skeleton(3),
    topics: ['run.status'],
    async load(signal) {
      const get = (/** @type {string} */ url) => ctx.api.get(url, signal);
      const [tools, { roadmaps }] = await Promise.all([get('/api/research/tools'), get('/api/roadmaps')]);
      return { ...tools, roadmap: roadmaps.find((/** @type {any} */ r) => r.name === ROADMAP) };
    },
    render({ webEnabled, sources, roadmap }) {
      const hint = webEnabled ? buildHint(sources, roadmap) : null;
      return h('div', { class: 'stack' },
        webEnabled ? null : notice('info', h('p', null,
          'Web access is turned off, so only your research base is searched. ',
          h('a', { href: '#/settings/research' }, 'Change it in the settings'), '.')),
        hint ? notice('info', h('p', null, h('strong', null, hint.title), ' ', hint.text, ' ',
          h('a', { href: '#/backlog?show=tools' }, 'See the tools'), '.')) : null,
        h('ul', { class: 'rows' }, sources.map(row)));
    },
  });

  /** @param {SourceState} source */
  function row(source) {
    const view = sourceView(source);
    const wake = async () => {
      const answer = await ctx.attempt(() => ctx.api.post(path`/api/research/tools/${source.id}/wake`));
      if (answer) ctx.toast(`${source.title} is asked again.`);
      await live.refresh();
    };
    const wakeButton = () => button('Use it now', {
      small: true, label: `Use ${source.title} now`, key: `wake-${source.id}`, onClick: wake,
    });
    return h('li', { class: 'row' },
      h('div', { class: 'row-main' },
        h('span', { class: 'row-title' }, source.title),
        h('span', { class: 'meta' }, view.about),
        h('span', { class: 'meta' }, view.numbers, source.lastOkAt ? [' · last answer ', time(source.lastOkAt)] : null),
        view.rest ? h('span', { class: 'source-rest' }, view.rest) : null),
      badge(view.badge),
      source.canWake ? h('div', { class: 'row-actions' }, wakeButton()) : null);
  }
}
