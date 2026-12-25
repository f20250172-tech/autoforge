// @ts-check
/** Short messages in a corner. Errors are announced at once and stay longer; every message can be closed. */
import { h } from '../dom.js';
import { icon } from './icons.js';

const LIFETIME_MS = { ok: 5_000, info: 6_000, bad: 15_000 };
const MAX_VISIBLE = 4;

export function createToaster() {
  const polite = h('div', { class: 'toast-list', role: 'status', 'aria-live': 'polite' });
  const assertive = h('div', { class: 'toast-list', role: 'alert' });
  const element = h('div', { class: 'toasts' }, polite, assertive);

  /** @param {string} message @param {'ok' | 'info' | 'bad'} [tone] */
  function show(message, tone = 'ok') {
    const list = tone === 'bad' ? assertive : polite;
    // The same failure of several requests is one message.
    const same = [...list.children].find((n) => n.querySelector('p')?.textContent === message);
    same?.remove();
    const node = h(
      'div',
      { class: `toast tone-${tone}` },
      icon(tone === 'bad' ? 'alert' : tone === 'ok' ? 'check' : 'info'),
      h('p', null, message),
      h('button', { type: 'button', class: 'btn btn-quiet btn-icon', 'aria-label': 'Close message', on: { click: () => node.remove() } }, icon('close')),
    );
    let timer = 0;
    const arm = () => { timer = window.setTimeout(() => node.remove(), LIFETIME_MS[tone]); };
    const hold = () => window.clearTimeout(timer);
    for (const event of ['mouseenter', 'focusin']) node.addEventListener(event, hold);
    for (const event of ['mouseleave', 'focusout']) node.addEventListener(event, () => { hold(); arm(); });
    list.append(node);
    while (list.children.length > MAX_VISIBLE) list.firstElementChild?.remove();
    arm();
  }
  return { element, show };
}
