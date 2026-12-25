// @ts-check
/** A page of records with filters, search, paging and live refresh; used by leads, orders, customers and the outbox. */
import { get, withQuery } from './api.js';
import { debounce, fill, h, icon } from './dom.js';
import { count } from './format.js';
import { live } from './live.js';
import { button, empty, report } from './ui.js';

/** @typedef {import('./dom.js').Child} Child */

/**
 * @template T
 * @typedef {{ name: string, cell: (item: T) => Child, class?: string }} Column
 *   the first column holds the link of the row
 */

/** Filters stay as they were when somebody comes back from a record. @type {Map<string, Record<string, any>>} */
const remembered = new Map();

const PAGE = 25;

/**
 * @param {object} options
 * @param {string} options.path                     API path of the list
 * @param {string} options.label                    what the table shows, for screen readers
 * @param {Column<any>[]} options.columns
 * @param {{ name: string, label: string, options: [string, string][] }[]} [options.filters]
 * @param {string | false} options.search           label of the search field
 * @param {{ title: string, text: string }} options.empty   when there is nothing at all
 * @param {(type: string) => boolean} options.refreshOn    which live events change this list
 * @param {AbortSignal} options.signal
 * @returns {{ el: HTMLElement, reload: () => void }}
 */
export function recordList({ path, label, columns, filters = [], search, empty: none, refreshOn, signal }) {
  const state = remembered.get(path) ?? { offset: 0, q: '' };
  remembered.set(path, state);
  const body = h('div', { class: 'list-body' }, h('p', { class: 'loading' }, 'Loading …'));
  const summary = h('p', { class: 'list-count', role: 'status' });
  const filtered = () => state.q !== '' || filters.some(({ name }) => state[name]);
  let shown = '';
  let run = 0;

  /** @param {{ keepQuiet?: boolean }} [options] */
  const load = async ({ keepQuiet = false } = {}) => {
    const mine = ++run;
    try {
      const data = await get(withQuery(path, { ...state, limit: PAGE }), { signal });
      if (mine !== run) return;
      if (data.items.length === 0 && state.offset > 0) {
        state.offset = Math.max(0, Math.floor((data.total - 1) / PAGE) * PAGE);
        void load();
        return;
      }
      const key = JSON.stringify(data);
      // Drawing the same rows again would take the keyboard focus away from them.
      if (key === shown) return;
      shown = key;
      draw(data);
    } catch (err) {
      if (!keepQuiet) report(err);
      if (mine === run && shown === '' && !signal.aborted) {
        fill(body, empty('This list could not be loaded', null, button('Try again', { onClick: () => void load() })));
      }
    }
  };

  /** @param {{ items: any[], total: number }} data */
  const draw = ({ items, total }) => {
    const { offset } = state;
    summary.textContent = total === 0 ? '' : total <= PAGE ? `${count(total)} in this list`
      : `${count(offset + 1)}–${count(offset + items.length)} of ${count(total)}`;
    if (items.length === 0) {
      fill(body, filtered() ? empty('Nothing matches', 'Try another search or filter.', button('Show everything', {
        onClick: reset,
      })) : empty(none.title, none.text));
      return;
    }
    const focused = /** @type {HTMLElement | null} */ (document.activeElement)?.closest('tr')?.dataset.id;
    const rows = items.map((item) => h('tr', { data: { id: item.id } }, columns.map((column) => (
      h('td', { class: column.class, 'data-label': column.name }, column.cell(item))))));
    fill(body,
      h('table', { class: 'records' },
        h('caption', { class: 'visually-hidden' }, label),
        h('thead', {}, h('tr', {}, columns.map(({ name, class: extra }) => h('th', { scope: 'col', class: extra },
          name)))),
        h('tbody', {}, rows)),
      total <= PAGE ? null : h('nav', { class: 'pager', 'aria-label': 'Pages' },
        pageButton('Newer', 'back', offset - PAGE, offset > 0),
        pageButton('Older', 'next', offset + PAGE, offset + PAGE < total)));
    const row = focused && rows.find((candidate) => candidate.dataset.id === focused);
    if (row) row.querySelector('a')?.focus({ preventScroll: true });
  };

  /** @param {string} text @param {string} name @param {number} offset @param {boolean} possible */
  const pageButton = (text, name, offset, possible) => {
    const element = button(text, {
      icon: name, small: true,
      onClick: () => {
        state.offset = Math.max(0, offset);
        void load().then(() => el.scrollIntoView({ block: 'start' }));
      },
    });
    element.disabled = !possible;
    return element;
  };

  /** @type {Record<string, HTMLSelectElement>} */
  const selects = {};
  const searchInput = h('input', {
    type: 'search', value: state.q, placeholder: search || '', 'aria-label': search || 'Search',
    on: {
      input: debounce(() => {
        state.q = searchInput.value.trim();
        state.offset = 0;
        void load();
      }, 250, signal),
    },
  });
  const reset = () => {
    state.q = '';
    state.offset = 0;
    searchInput.value = '';
    for (const { name } of filters) {
      state[name] = '';
      selects[name].value = '';
    }
    void load();
  };

  const el = h('div', { class: 'list' },
    h('div', { class: 'toolbar' },
      search ? h('div', { class: 'search' }, icon('search'), searchInput) : null,
      filters.map(({ name, label: text, options }) => {
        selects[name] = h('select', {
          'aria-label': text,
          value: state[name] ?? '',
          on: {
            change: () => {
              state[name] = selects[name].value;
              state.offset = 0;
              void load();
            },
          },
        }, h('option', { value: '' }, `${text}: all`), options.map(([value, name_]) => h('option', { value }, name_)));
        return selects[name];
      }),
      summary),
    body);

  const refresh = debounce(() => void load({ keepQuiet: true }), 300, signal);
  live.on((type) => {
    if (type === 'poll' || refreshOn(type)) refresh();
  }, signal);
  void load();
  return { el, reload: () => void load() };
}
