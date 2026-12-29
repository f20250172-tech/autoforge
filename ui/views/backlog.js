// @ts-check
/** The queue for continuous production: what AutoForge builds next when it has nothing else to do. */
import { errorText, isAbort, path } from '../api.js';
import { moveItem, sortQueue } from '../backlog-order.js';
import { append, h, replace } from '../dom.js';
import { formatUntil, shorten } from '../format.js';
import { href } from '../router.js';
import { backlogStatus } from '../status.js';
import { askDialog } from '../components/dialog.js';
import { roadmapCard } from '../components/roadmap-card.js';
import { badge, button, emptyState, field, input, linkButton, notice, pageHeader, section, select, skeleton, textarea, time } from '../components/ui.js';

/** @param {import('../context.js').Ctx} ctx */
export function backlogView(ctx) {
  const hours = h('div');
  const queue = h('div', { class: 'min-list' });
  const roadmaps = h('div');
  const others = h('div');
  const request = textarea({ rows: 3, maxlength: '20000' });
  const requestField = field('What should be built?', request);
  const title = input({ maxlength: '120' });
  const mode = select([{ value: 'auto', label: 'Decide for me' }, { value: 'blueprint', label: 'Blueprint' }, { value: 'scratch', label: 'From scratch' }], 'auto');
  const place = select([{ value: 'last', label: 'At the end' }, { value: 'first', label: 'At the front' }], 'last');
  /** What waits and is listed under "Queue". @type {any[]} */
  let pending = [];
  /** The priorities of everything that waits, tools of a roadmap included. @type {number[]} */
  let priorities = [];

  const addItem = async () => {
    const text = request.value.trim();
    requestField.setError(text === '' ? 'Describe what should be built first.' : '');
    if (text === '') {
      request.focus();
      return;
    }
    const priority = priorities.length === 0 ? 0 : place.value === 'first' ? Math.max(...priorities) + 1 : Math.min(...priorities);
    const answer = await ctx.attempt(() => ctx.api.post('/api/backlog', { request: text, mode: mode.value, priority, ...(title.value.trim() ? { title: title.value.trim() } : {}) }));
    if (!answer) return;
    request.value = '';
    title.value = '';
    ctx.toast(`"${shorten(answer.item.title, 60)}" is in the queue.`);
    ctx.refreshStatus();
    await live.refresh();
  };

  append(ctx.root, [
    pageHeader('Backlog', { intro: 'Ideas that AutoForge builds one after the other. It takes the first item whenever it has nothing else to do.' }),
    hours,
    h('form', { class: 'card stack', novalidate: true, on: { submit: (/** @type {Event} */ e) => e.preventDefault() } },
      h('h2', null, 'Add to the queue'), requestField,
      h('div', { class: 'columns' }, field('Title', title, { optional: true }), field('How to build it', mode), field('Position', place)),
      h('div', { class: 'actions' }, button('Add', { variant: 'primary', type: 'submit', onClick: addItem }))),
    section('Queue', {}, queue),
    roadmaps,
    others,
  ]);

  let hoursShown = '';
  ctx.watchStatus((status) => {
    const s = status?.scheduler;
    const text = !s ? '' : s.nextWindowStart === null && s.windowEndsAt === null
      ? 'Items start by themselves at any time. Set production hours if you want to limit that.'
      : s.withinWindow
        ? `Items start by themselves now, inside your production hours${s.windowEndsAt ? ` (until ${formatUntil(s.windowEndsAt)})` : ''}.`
        : `Items start by themselves inside your production hours. The next one begins ${s.nextWindowStart ? `at ${formatUntil(s.nextWindowStart)}` : 'later'}.`;
    if (text === hoursShown) return;
    hoursShown = text;
    replace(hours, text ? notice('info', h('p', null, text, ' ', h('a', { href: '#/settings/hours' }, 'Change the hours'))) : null);
  });

  const live = ctx.live(queue, {
    skeleton: skeleton(3),
    topics: ['run.status'],
    async load(signal) {
      const [{ items }, plans] = await Promise.all([ctx.api.get('/api/backlog', signal), loadRoadmaps(signal)]);
      return { all: items, plans };
    },
    render({ all, plans }) {
      priorities = all.filter((/** @type {any} */ i) => i.status === 'pending').map((/** @type {any} */ i) => i.priority);
      const inCard = new Set(plans.roadmaps.flatMap((r) => r.items.map(({ key }) => `${r.name}/${key}`)));
      // What no card shows stays in the lists: nothing may be built that this page does not name.
      const items = all.filter((/** @type {any} */ i) => !i.roadmap || !inCard.has(`${i.roadmap.name}/${i.roadmap.key}`));
      drawRoadmaps(plans);
      pending = sortQueue(items.filter((/** @type {any} */ i) => i.status === 'pending'));
      const skipped = items.filter((/** @type {any} */ i) => i.status === 'skipped');
      const taken = items.filter((/** @type {any} */ i) => !['pending', 'skipped'].includes(i.status)).sort((/** @type {any} */ a, /** @type {any} */ b) => b.updatedAt - a.updatedAt).slice(0, 20);
      replace(others,
        skipped.length > 0 ? section('Skipped', {}, h('ul', { class: 'rows' }, skipped.map(otherRow))) : null,
        taken.length > 0 ? section('Already started', {}, h('ul', { class: 'rows' }, taken.map(otherRow))) : null);
      return pending.length === 0
        ? emptyState('The queue is empty', 'Add a few ideas, and AutoForge works through them by itself.')
        : h('ol', { class: 'rows queue' }, pending.map(queueRow));
    },
  });

  /**
   * A roadmap that cannot be read must not take the queue with it.
   * @param {AbortSignal} signal
   * @returns {Promise<{ roadmaps: Array<import('../../src/types.js').RoadmapStatus>, problem: string }>}
   */
  async function loadRoadmaps(signal) {
    try {
      return { roadmaps: (await ctx.api.get('/api/roadmaps', signal)).roadmaps, problem: '' };
    } catch (err) {
      if (isAbort(err)) throw err;
      return { roadmaps: [], problem: errorText(err) };
    }
  }

  // The tools stand below the queue. Who comes for them from the research page should not have to look for them.
  let isAtTools = ctx.query.show !== 'tools';

  /** @param {Awaited<ReturnType<typeof loadRoadmaps>>} plans */
  function drawRoadmaps({ roadmaps: list, problem }) {
    const shown = problem ? notice('bad', h('p', null, problem)) : list.map((roadmap) => roadmapCard(ctx, roadmap, () => live.refresh()));
    replace(roadmaps, problem || list.length > 0
      ? section('Tools for AutoForge itself', { intro: 'Small programs that AutoForge builds, tests and then uses itself. After "Start" they wait for their turn like the items of the queue. One that does not get finished is tried again later and holds up none of the others.' }, shown)
      : null);
    if (isAtTools) return;
    isAtTools = true;
    requestAnimationFrame(() => roadmaps.scrollIntoView({ block: 'start' }));
  }

  /** @param {any} item @param {number} index */
  function queueRow(item, index) {
    const text = item.input?.request ?? '';
    const id = item.id;
    return h('li', { class: 'row' },
      h('span', { class: 'queue-number', 'aria-hidden': 'true' }, String(index + 1)),
      h('div', { class: 'row-main' }, h('span', { class: 'row-title' }, item.title), text && text !== item.title ? h('span', { class: 'row-detail' }, shorten(text, 160)) : null, h('span', { class: 'meta' }, 'added ', time(item.createdAt))),
      h('div', { class: 'row-actions' },
        button('Move up', { small: true, variant: 'quiet', icon: 'up', iconOnly: true, label: `Move ${item.title} up`, key: `up-${id}`, disabled: index === 0, onClick: () => move(id, -1) }),
        button('Move down', { small: true, variant: 'quiet', icon: 'down', iconOnly: true, label: `Move ${item.title} down`, key: `down-${id}`, disabled: index === pending.length - 1, onClick: () => move(id, 1) }),
        button('Skip', { small: true, label: `Skip ${item.title}`, key: `skip-${id}`, onClick: () => change(id, { status: 'skipped' }, 'Skipped. You can put it back below.') }),
        button('Remove', { small: true, variant: 'quiet', icon: 'trash', iconOnly: true, label: `Remove ${item.title}`, key: `remove-${id}`, onClick: () => remove(item) })));
  }

  /** @param {any} item */
  function otherRow(item) {
    return h('li', { class: 'row' },
      h('div', { class: 'row-main' }, h('span', { class: 'row-title' }, item.title), item.note ? h('span', { class: 'row-detail' }, item.note) : null, h('span', { class: 'meta' }, time(item.updatedAt))),
      badge(backlogStatus(item.status)),
      h('div', { class: 'row-actions' },
        item.status === 'skipped' ? button('Put back', { small: true, label: `Put ${item.title} back`, onClick: () => change(item.id, { status: 'pending' }, 'It is in the queue again.') }) : null,
        item.runId ? linkButton(href(['runs', item.runId]), 'Open run', { small: true, variant: 'quiet' }) : null,
        button('Remove', { small: true, variant: 'quiet', icon: 'trash', iconOnly: true, label: `Remove ${item.title}`, onClick: () => remove(item) })));
  }

  /** @param {string} id @param {-1 | 1} direction */
  async function move(id, direction) {
    await ctx.attempt(async () => {
      for (const c of moveItem(pending, id, direction)) await ctx.api.patch(path`/api/backlog/${c.id}`, { priority: c.priority });
    });
    await live.refresh();
    // At the end of the list the pressed button is disabled now, which would drop the focus.
    const pressed = /** @type {HTMLButtonElement | null} */ ([...queue.querySelectorAll('button')].find((b) => b.dataset.key === `${direction < 0 ? 'up' : 'down'}-${id}`) ?? null);
    const other = [...queue.querySelectorAll('button')].find((b) => b.dataset.key === `${direction < 0 ? 'down' : 'up'}-${id}`);
    (pressed?.disabled ? other : pressed)?.focus();
  }

  /** @param {string} id @param {any} patch @param {string} done */
  async function change(id, patch, done) {
    const answer = await ctx.attempt(() => ctx.api.patch(path`/api/backlog/${id}`, patch));
    if (answer) ctx.toast(done);
    ctx.refreshStatus();
    await live.refresh();
  }

  /** @param {any} item */
  async function remove(item) {
    const sure = await askDialog({
      title: 'Remove this item?', confirm: 'Remove', danger: true, body: h('p', null, `"${item.title}" is removed from the backlog. Work that was already started from it goes on.`),
      onConfirm: async () => Boolean(await ctx.attempt(() => ctx.api.del(path`/api/backlog/${item.id}`))),
    });
    if (sure) await live.refresh();
  }
}
