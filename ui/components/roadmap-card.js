// @ts-check
/** A roadmap on the backlog page: tools that AutoForge builds for itself, how far each is, and what a person can do. */
import { path } from '../api.js';
import { h } from '../dom.js';
import { formatUntil } from '../format.js';
import { href } from '../router.js';
import { badge, button, linkButton, progressBar } from './ui.js';

/** @typedef {import('../../src/types.js').RoadmapStatus} RoadmapStatus */
/** @typedef {RoadmapStatus['items'][number]} Item */
/** @typedef {import('../status.js').StatusLabel} StatusLabel */

/** @type {Record<Item['state'], StatusLabel>} */
const STATES = {
  'not started': { label: 'Not started', tone: 'neutral' },
  waiting: { label: 'Waiting', tone: 'neutral' },
  building: { label: 'Building', tone: 'info' },
  installed: { label: 'Installed', tone: 'ok' },
  'given up': { label: 'Given up', tone: 'bad' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};

/** A person can ask for more attempts than there are. @param {number} attempt @param {number} of */
const countText = (attempt, of) => (attempt > of ? `${attempt}` : `${attempt} of ${of}`);

/** @param {Item} item @param {number} now @returns {string} what its badge does not say */
function detailOf({ state, attempts, maxAttempts, notBefore, why }, now) {
  if (state === 'building') return `Attempt ${countText(attempts, maxAttempts)}.`;
  if (state !== 'waiting') return why;
  const when = notBefore !== null && notBefore > now ? `until ${formatUntil(notBefore, now)}` : 'for its turn';
  return `Waits ${when} (attempt ${countText(attempts + 1, maxAttempts)}).${why ? ` Last time: ${why}` : ''}`;
}

/** @param {Item} item @param {number} [now] @returns {{ badge: StatusLabel, detail: string }} */
export const itemView = (item, now = Date.now()) => ({ badge: STATES[item.state], detail: detailOf(item, now) });

/** Something is missing that "Start" puts into the queue: what has used up its attempts needs "Try again". @param {RoadmapStatus} roadmap */
export const canStart = ({ items }) => items.some(({ state, attempts, maxAttempts }) => state === 'not started' || (state === 'skipped' && attempts < maxAttempts));

/** @param {RoadmapStatus} roadmap */
export const canStop = ({ items }) => items.some(({ state }) => state === 'waiting');

/**
 * @param {import('../context.js').Ctx} ctx @param {RoadmapStatus} roadmap
 * @param {() => unknown} changed draws the page again
 */
export function roadmapCard(ctx, roadmap, changed) {
  const { name, title, installed, total, items } = roadmap;
  const progress = `${installed} of ${total} tools installed`;

  /** @param {string} url @param {string} done */
  async function send(url, done) {
    if (await ctx.attempt(() => ctx.api.post(url))) ctx.toast(done);
    ctx.refreshStatus();
    await changed();
  }
  const start = () => send(path`/api/roadmaps/${name}/start`, 'What is missing is in the queue.');
  const stop = () => send(path`/api/roadmaps/${name}/stop`, 'What was waiting is out of the queue. A build that is going goes on.');

  /** @param {Item} item */
  function row(item) {
    const view = itemView(item);
    const retry = () => send(path`/api/roadmaps/${name}/items/${item.key}/retry`, `"${item.title}" is in the queue again.`);
    const actions = [
      item.state === 'given up' || item.state === 'skipped' ? button('Try again', { small: true, icon: 'retry', label: `Try ${item.title} again`, key: `retry-${name}-${item.key}`, onClick: retry }) : null,
      item.runId ? linkButton(href(['runs', item.runId]), 'Run', { small: true, variant: 'quiet' }) : null,
      item.projectId ? linkButton(href(['projects', item.projectId]), 'Project', { small: true, variant: 'quiet' }) : null,
    ].filter(Boolean);
    return h('li', { class: 'row' },
      h('div', { class: 'row-main' }, h('span', { class: 'row-title' }, item.title), view.detail ? h('span', { class: 'meta' }, view.detail) : null),
      badge(view.badge),
      actions.length > 0 ? h('div', { class: 'row-actions' }, actions) : null);
  }

  return h('article', { class: 'card stack' },
    h('div', { class: 'card-head' }, h('h3', null, title), h('div', { class: 'row-actions' },
      canStart(roadmap) ? button('Start', { small: true, variant: 'primary', label: `Start ${title}`, key: `start-${name}`, onClick: start }) : null,
      canStop(roadmap) ? button('Stop', { small: true, label: `Stop ${title}`, key: `stop-${name}`, onClick: stop }) : null)),
    h('div', null, h('p', { class: 'meta' }, progress), progressBar((installed / Math.max(1, total)) * 100, `${title}: ${progress}`)),
    h('ul', { class: 'rows' }, items.map(row)));
}
