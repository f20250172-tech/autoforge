// @ts-check
/**
 * Live log of a run: older events page by page from the API, new ones from the stream. Lines are matched by their
 * id, so an event that arrives both ways appears once, and a reconnect continues after the last known line.
 */
import { path, query } from '../api.js';
import { h, uid } from '../dom.js';
import { formatClockSeconds, plural } from '../format.js';
import { button, select } from './ui.js';

const PAGE = 500;
/** Lines kept on the page; a long build has thousands and the browser has to stay responsive. */
const MAX_LINES = 2_000;
const LEVELS = ['debug', 'info', 'warn', 'error'];
const LEVEL_WORDS = /** @type {Record<string, string>} */ ({ debug: 'detail', info: 'info', warn: 'warning', error: 'error' });

/**
 * @param {import('../context.js').Ctx} ctx @param {string} runId
 * @returns {HTMLElement}
 */
export function logView(ctx, runId) {
  /** @type {Map<number, any>} */
  const events = new Map();
  let lastId = 0;
  let minLevel = 'info';
  let following = true;
  let dropped = 0;
  /** Lines up to this id were removed from the page and must not come back. */
  let droppedTo = 0;
  let loading = false;
  let loadAgain = false;

  const headingId = uid('log');
  const lines = h('ol', { class: 'log-lines', tabindex: '0', role: 'log', 'aria-live': 'off', 'aria-labelledby': headingId });
  const empty = h('p', { class: 'log-empty' }, 'Loading the log…');
  const note = h('p', { class: 'hint', hidden: true });
  const follow = button('Pause scrolling', { small: true, icon: 'pause', onClick: () => setFollowing(!following) });
  const level = select(
    [{ value: 'debug', label: 'Everything' }, { value: 'info', label: 'Normal' }, { value: 'warn', label: 'Warnings and errors' }, { value: 'error', label: 'Errors only' }],
    minLevel,
    { 'aria-label': 'Which log lines to show' },
  );
  level.addEventListener('change', () => {
    minLevel = level.value;
    redraw();
  });

  /** @param {boolean} value */
  function setFollowing(value) {
    following = value;
    const label = follow.querySelector('span');
    if (label) label.textContent = value ? 'Pause scrolling' : 'Follow new lines';
    if (value) toEnd();
  }
  const toEnd = () => {
    if (following) lines.scrollTop = lines.scrollHeight;
  };
  lines.addEventListener('wheel', (/** @type {WheelEvent} */ e) => {
    if (e.deltaY < 0 && following && lines.scrollHeight > lines.clientHeight) setFollowing(false);
  }, { passive: true });

  /** @param {any} event */
  const visible = (event) => Math.max(0, LEVELS.indexOf(event.level)) >= LEVELS.indexOf(minLevel);
  /** @param {any} event */
  const line = (event) =>
    h(
      'li',
      { class: `log-line level-${LEVELS.includes(event.level) ? event.level : 'info'}`, dataset: { id: String(event.id) } },
      h('span', { class: 'log-time' }, formatClockSeconds(event.ts)),
      event.level === 'info' ? null : h('span', { class: 'log-level' }, LEVEL_WORDS[event.level] ?? String(event.level)),
      h('span', { class: 'log-text' }, String(event.message ?? '')),
    );

  /** @param {any[]} incoming in any order */
  function add(incoming) {
    const fresh = incoming.filter((e) => typeof e?.id === 'number' && e.id > droppedTo && !events.has(e.id));
    if (fresh.length === 0) return;
    fresh.sort((a, b) => a.id - b.id);
    const inOrder = fresh[0].id > lastId;
    for (const e of fresh) events.set(e.id, e);
    lastId = Math.max(lastId, fresh[fresh.length - 1].id);
    if (events.size > MAX_LINES) {
      const surplus = [...events.keys()].sort((a, b) => a - b).slice(0, events.size - MAX_LINES);
      for (const id of surplus) events.delete(id);
      dropped += surplus.length;
      droppedTo = surplus[surplus.length - 1];
    }
    if (!inOrder) {
      redraw();
      return;
    }
    lines.append(...fresh.filter((e) => events.has(e.id) && visible(e)).map(line));
    while (lines.children.length > events.size) lines.firstElementChild?.remove();
    settle();
  }
  function redraw() {
    lines.replaceChildren(...[...events.values()].sort((a, b) => a.id - b.id).filter(visible).map(line));
    settle();
  }
  function settle() {
    empty.hidden = lines.children.length > 0;
    empty.textContent = events.size === 0 ? 'Nothing was logged yet. Lines appear here as the work goes on.' : 'No lines of this kind.';
    note.hidden = dropped === 0;
    note.textContent = `${plural(dropped, 'older line is', 'older lines are')} not shown, to keep this page fast.`;
    toEnd();
  }

  /** Everything after the last line that was loaded without a gap. */
  let loadedTo = 0;
  let ready = false;
  async function catchUp() {
    if (loading) {
      loadAgain = true;
      return;
    }
    loading = true;
    try {
      do {
        loadAgain = false;
        for (;;) {
          const { events: page } = await ctx.api.get(path`/api/runs/${runId}/events` + query({ after: loadedTo, limit: PAGE }), ctx.signal);
          add(page);
          if (page.length > 0) loadedTo = page[page.length - 1].id;
          if (page.length < PAGE) break;
        }
      } while (loadAgain);
      ready = true;
      settle();
    } catch (err) {
      ready = false;
      ctx.report(err);
      if (events.size === 0 && !ctx.signal.aborted) empty.textContent = 'The log could not be loaded.';
    } finally {
      loading = false;
    }
  }

  ctx.on('run.event', (event) => {
    if (event.runId !== runId) return;
    add([event]);
    // Without a load in progress there is no gap before this line, so a later reconnect may continue from here.
    if (!loading && ready) loadedTo = Math.max(loadedTo, event.id);
  });
  ctx.on('reconnected', catchUp);
  catchUp();

  return h(
    'section',
    { class: 'section', 'aria-labelledby': headingId },
    h('div', { class: 'section-head' }, h('h2', { id: headingId }, 'Live log'), h('div', { class: 'actions' }, level, follow)),
    note,
    h('div', { class: 'log' }, lines, empty),
  );
}
