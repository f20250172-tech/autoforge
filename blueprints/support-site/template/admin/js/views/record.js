// @ts-check
/** Frame of the pages that show one record: loading, heading, two columns, live refresh. */
import { isAbort } from '../api.js';
import { debounce, fill, h, icon } from '../dom.js';
import { phone } from '../format.js';
import { live } from '../live.js';
import { button, controlValue, empty, report } from '../ui.js';

/** @typedef {import('../dom.js').Child} Child */

/** Name in lists whose rows carry the customer's columns. @param {any} row */
export const recordName = (row) => row.customer_name || phone(row.customer_phone) || row.customer_email
  || `Deleted customer #${row.customer_id}`;

/**
 * @param {object} options
 * @param {{ href: string, label: string }} options.back
 * @param {string} options.missing
 * @param {AbortSignal} options.signal
 * @param {() => Promise<any>} options.load
 * @param {(type: string, data: any) => boolean} options.refreshOn   live events that change this record
 * @param {(data: any, reload: () => Promise<void>) => { title: string, subtitle?: Child, actions?: Child,
 *   main: Child, side?: Child }} options.draw
 * @returns {HTMLElement}
 */
export function detailPage({ back, missing, signal, load, refreshOn, draw }) {
  const heading = h('h1', { tabindex: '-1' }, 'Loading …');
  const body = h('div', { class: 'detail' });
  const subtitle = h('p', { class: 'page-sub' });
  const actions = h('div', { class: 'page-actions' });
  const el = h('div', { class: 'page' },
    h('a', { href: back.href, class: 'back-link' }, icon('back'), back.label),
    h('header', { class: 'page-head' }, h('div', {}, heading, subtitle), actions), body);
  let shown = '';

  /** @returns {any[]} */
  const controls = () => [...body.querySelectorAll('input, textarea, select')];
  /** Fields somebody has typed into without saving. */
  const edited = () => controls().filter((control) => controlValue(control) !== control.firstValue);
  /** @param {any} control */
  const nameOf = (control) => control.labels?.[0]?.textContent ?? '';

  const reload = async () => {
    const data = await load();
    const key = JSON.stringify(data);
    if (key === shown) return;
    shown = key;
    const typed = new Map(edited().map((control) => [nameOf(control), controlValue(control)]));
    const hadFocus = body.contains(document.activeElement);
    const parts = draw(data, reload);
    heading.textContent = parts.title;
    fill(subtitle, parts.subtitle);
    fill(actions, parts.actions);
    fill(body, h('div', { class: 'stack' }, parts.main), parts.side ? h('div', { class: 'stack' }, parts.side) : null);
    for (const control of controls()) {
      control.firstValue = controlValue(control);
      const value = typed.get(nameOf(control));
      if (value === undefined || control.disabled) continue;
      if (control.type === 'checkbox') control.checked = value;
      else control.value = value;
    }
    // The button that was pressed is gone; the heading is the nearest place that makes sense.
    if (hadFocus) heading.focus({ preventScroll: true });
  };
  const refresh = debounce(() => {
    // Whoever is typing is not interrupted; the next event or saving brings the news.
    if (edited().length > 0) return;
    reload().catch((err) => {
      if (!isAbort(err)) console.warn(err);
    });
  }, 300, signal);

  /** @param {any} err */
  const failed = (err) => {
    if (isAbort(err)) return;
    heading.textContent = err.status === 404 ? missing : 'This page could not be loaded';
    if (err.status !== 404) report(err);
    fill(body, empty('', null, err.status === 404 ? h('a', { href: back.href }, back.label)
      : button('Try again', { onClick: () => void reload().catch(failed) })));
  };
  reload().catch(failed);
  live.on((type, data) => {
    if (type === 'poll' || (type !== 'connection' && refreshOn(type, data))) refresh();
  }, signal);
  return el;
}
