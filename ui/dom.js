// @ts-check
/**
 * Small DOM helpers. Text always becomes a text node; there is no way to pass HTML, inline styles or inline event
 * handlers through `h`, so untrusted values can be used anywhere a string is expected.
 */
import { safeHref } from './markdown.js';

/** Something that can be put into an element; lists may be nested. @typedef {Node | string | number | null | undefined | false | any[]} Child */

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [props] attributes; also `class`, `dataset` (object), `on` (event → listener),
 *   and the live properties `value`, `checked`, `disabled`, `selected`, `open`, `indeterminate`
 * @param {...Child} children
 * @returns {any} the element; `any`, because the tag decides which properties it has
 */
export function h(tag, props, ...children) {
  const node = document.createElement(tag);
  append(node, children);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null) continue;
    if (name === 'on') for (const [event, listener] of Object.entries(value)) node.addEventListener(event, listener);
    else if (name === 'dataset') Object.assign(node.dataset, value);
    else if (name === 'class') node.className = value;
    else if (['value', 'checked', 'disabled', 'selected', 'open'].includes(name)) /** @type {any} */ (node)[name] = value;
    else if (/^on|^style$|^srcdoc$|^src$/i.test(name)) throw new TypeError(`h() does not accept the attribute "${name}"`);
    else if (name === 'href') {
      const url = internalOrSafe(value);
      if (url !== null) node.setAttribute('href', url);
    } else if (value === true) node.setAttribute(name, '');
    else if (value !== false || name.startsWith('aria-')) node.setAttribute(name, String(value));
  }
  return node;
}

/** @param {string} url @returns {string | null} dashboard links (`#/…`), the API, and http(s) */
function internalOrSafe(url) {
  return /^#/.test(url) || /^\/api\/[\w%./-]+$/.test(url) ? url : safeHref(url);
}

/** @param {Element} node @param {Child[]} children */
export function append(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(node, child);
    else node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';

/**
 * Replace the content of a container without losing the keyboard focus or closing what the person opened.
 * Elements are recognised by `data-key`, or by position when they have none.
 * @param {Element} container @param {...Child} children
 */
export function replace(container, ...children) {
  const active = document.activeElement;
  const hadFocus = active !== null && active !== container && container.contains(active);
  const key = hadFocus ? /** @type {HTMLElement} */ (active).dataset?.key : undefined;
  const index = hadFocus ? [...container.querySelectorAll(FOCUSABLE)].indexOf(/** @type {Element} */ (active)) : -1;
  const open = new Set([...container.querySelectorAll('details[open][data-key]')].map((d) => /** @type {HTMLElement} */ (d).dataset.key));
  container.replaceChildren();
  append(container, children);
  for (const d of container.querySelectorAll('details[data-key]')) {
    if (open.has(/** @type {HTMLElement} */ (d).dataset.key)) /** @type {HTMLDetailsElement} */ (d).open = true;
  }
  if (!hadFocus) return;
  const all = /** @type {HTMLElement[]} */ ([...container.querySelectorAll(FOCUSABLE)]);
  const target = (key !== undefined && all.find((n) => n.dataset.key === key)) || all[Math.min(index, all.length - 1)];
  target?.focus({ preventScroll: true });
}

/**
 * Keep a list in sync while leaving unchanged entries (and what is being typed into them) alone.
 * @template T
 * @param {Element} container @param {T[]} items
 * @param {{ key: (item: T) => string, signature?: (item: T) => string, render: (item: T) => Element }} options
 *   an entry is rendered again only when its signature changes
 */
export function syncList(container, items, { key, signature = (item) => JSON.stringify(item), render }) {
  const existing = new Map([...container.children].map((n) => [/** @type {HTMLElement} */ (n).dataset.itemKey, n]));
  /** @type {Element | null} */
  let previous = null;
  for (const item of items) {
    const k = key(item);
    const s = signature(item);
    let node = /** @type {HTMLElement | undefined} */ (existing.get(k));
    existing.delete(k);
    if (!node || node.dataset.itemSignature !== s) {
      const fresh = /** @type {HTMLElement} */ (render(item));
      fresh.dataset.itemKey = k;
      fresh.dataset.itemSignature = s;
      if (node) {
        const focused = node.contains(document.activeElement);
        node.replaceWith(fresh);
        if (focused) /** @type {HTMLElement | null} */ (fresh.querySelector(FOCUSABLE))?.focus({ preventScroll: true });
      }
      node = fresh;
    }
    /** @type {Element | null} */
    const expected = previous ? previous.nextElementSibling : container.firstElementChild;
    if (expected !== node) container.insertBefore(node, expected);
    previous = node;
  }
  for (const node of existing.values()) node.remove();
}

let counter = 0;
/** @param {string} prefix @returns {string} an id that is unique on this page */
export const uid = (prefix) => `${prefix}-${++counter}`;
