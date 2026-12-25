// @ts-check
/**
 * Building page elements. Text from visitors, customers and the assistant always goes through here and always ends up
 * as a text node; nothing in this app assigns HTML.
 */

/** @typedef {any} Child  a node, text, a number, or lists of these; `null`, `undefined` and `false` are left out */

const SVG = 'http://www.w3.org/2000/svg';
/** Set as properties: the attribute of the same name means only the initial value. */
const PROPERTIES = new Set(['value', 'checked', 'disabled', 'selected', 'readOnly', 'indeterminate', 'open']);

/**
 * An address that is safe to put into a link, whatever it is made of.
 * @param {string} url
 */
export function safeUrl(url) {
  return /^(?:https?:|mailto:|tel:|blob:|#|\/|\.\.?\/|[\w-]+(?:\/|$))/i.test(url) ? url : '#';
}

/** @param {Element} element @param {Child} child */
function append(element, child) {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) for (const item of child) append(element, item);
  else element.append(child instanceof Node ? child : String(child));
}

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, any>} [props] attributes; `class`; `on: { click: fn }`; `data: { id: 1 }`; properties such as
 *   `value` and `checked`. `null`, `undefined` and `false` leave an attribute out, `true` sets it empty
 * @param {...Child} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === null || value === undefined) continue;
    if (name === 'on') {
      for (const [event, listener] of Object.entries(value)) element.addEventListener(event, listener);
    } else if (name === 'data') Object.assign(element.dataset, value);
    else if (PROPERTIES.has(name)) /** @type {any} */ (element)[name] = value;
    else if (name === 'href' || name === 'src') element.setAttribute(name, safeUrl(String(value)));
    else if (value !== false) element.setAttribute(name, value === true ? '' : String(value));
  }
  append(element, children);
  // Options do not exist before this point, so the value of a select has to be set again.
  if (tag === 'select' && 'value' in props) /** @type {any} */ (element).value = String(props.value ?? '');
  return element;
}

/** Replace the content of an element. @param {Element} element @param {...Child} children */
export function fill(element, ...children) {
  element.replaceChildren();
  append(element, children);
}

/** Outline icons on a 24-unit grid. @type {Record<string, string[]>} */
const ICONS = {
  overview: ['M4 4h7v7H4z', 'M13 4h7v4h-7z', 'M13 11h7v9h-7z', 'M4 14h7v6H4z'],
  inbox: ['M4 5h16v11H9l-5 4z', 'M8 9h8', 'M8 12h5'],
  leads: ['M12 3l2.6 5.6 6 .7-4.4 4.2 1.1 6L12 16.6 6.7 19.5l1.1-6L3.4 9.3l6-.7z'],
  orders: ['M4 8l8-4 8 4v8l-8 4-8-4z', 'M4 8l8 4 8-4', 'M12 12v8'],
  customers: ['M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7z', 'M3 20c0-3.6 2.7-6 6-6s6 2.4 6 6', 'M16 4.6a3.5 3.5 0 010 6',
    'M17.5 14.4c2 .8 3.5 2.8 3.5 5.6'],
  whatsapp: ['M12 3.5a8.5 8.5 0 00-7.4 12.7L3.5 20.5l4.4-1.1A8.5 8.5 0 1012 3.5z',
    'M9 8.5c-.4 3 3 6.6 6.200 6.500l.6-1.700-2-1.100-1 .9c-1-.5-1.700-1.200-2.200-2.200l.9-1-1-2z'],
  kb: ['M5 4h11a3 3 0 013 3v13H8a3 3 0 01-3-3z', 'M5 17a3 3 0 013-3h11', 'M9 8h6'],
  settings: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', 'M15 9.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5z',
    'M9 19.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5z'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  logout: ['M10 4H5v16h5', 'M14 8l4 4-4 4', 'M18 12H9'],
  back: ['M14 6l-6 6 6 6'],
  next: ['M10 6l6 6-6 6'],
  down: ['M6 10l6 6 6-6'],
  search: ['M11 18a7 7 0 100-14 7 7 0 000 14z', 'M20 20l-4-4'],
  check: ['M5 12.500l4.500 4.500L19 7.500'],
  alert: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17h.01'],
  info: ['M12 20a8 8 0 100-16 8 8 0 000 16z', 'M12 11v5', 'M12 8h.01'],
  copy: ['M9 9h11v11H9z', 'M5 15H4V4h11v1'],
  download: ['M12 4v11', 'M7 11l5 5 5-5', 'M5 20h14'],
  web: ['M12 20a8 8 0 100-16 8 8 0 000 16z', 'M4 12h16',
    'M12 4c2.500 2.300 3.500 5 3.500 8s-1 5.700-3.500 8c-2.500-2.300-3.500-5-3.500-8s1-5.700 3.500-8z'],
  send: ['M4 12l16-8-6 16-3-7z', 'M11 13l9-9'],
  plus: ['M12 5v14', 'M5 12h14'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v6H4V6h6'],
  person: ['M12 12a4 4 0 100-8 4 4 0 000 8z', 'M4.500 20c.4-4 3.500-6 7.500-6s7.100 2 7.500 6'],
};

/** Decorative icon; the text next to it, or an `aria-label`, carries the meaning. @param {string} name */
export function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `icon icon-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name] ?? []) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** @param {(...args: any[]) => void} fn @param {number} ms @param {AbortSignal} [signal] ends a waiting call */
export function debounce(fn, ms, signal) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  signal?.addEventListener('abort', () => clearTimeout(timer));
  return (/** @type {any[]} */ ...args) => {
    clearTimeout(timer);
    if (!signal?.aborted) timer = setTimeout(() => fn(...args), ms);
  };
}
