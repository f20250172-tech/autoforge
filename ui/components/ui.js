// @ts-check
/** Building blocks shared by all views. */
import { append, h, uid } from '../dom.js';
import { errorText } from '../api.js';
import { formatDateTime, timeAgo } from '../format.js';
import { icon } from './icons.js';

/** @typedef {import('../dom.js').Child} Child */

/**
 * @typedef {object} ButtonOptions
 * @property {'primary' | 'secondary' | 'quiet' | 'danger'} [variant]
 * @property {string} [icon]
 * @property {boolean} [small]
 * @property {'button' | 'submit'} [type]
 * @property {string} [label] accessible name when the visible text is not enough on its own ("Delete project X")
 * @property {boolean} [iconOnly] show only the icon; the text stays available to assistive technology
 * @property {string} [key] keeps the focus on this button when its list is drawn again
 * @property {boolean} [disabled]
 * @property {(event: Event) => unknown} [onClick] when it returns a promise the button shows that it is busy
 */

/** @param {string} text @param {ButtonOptions} [options] @returns {HTMLButtonElement} */
export function button(text, options = {}) {
  const node = h(
    'button',
    {
      type: options.type ?? 'button',
      class: `btn btn-${options.variant ?? 'secondary'}${options.small ? ' btn-small' : ''}${options.iconOnly ? ' btn-icon' : ''}`,
      'aria-label': options.label ?? (options.iconOnly ? text : undefined),
      title: options.iconOnly ? (options.label ?? text) : undefined,
      dataset: options.key ? { key: options.key } : {},
      disabled: options.disabled ?? false,
    },
    options.icon ? icon(options.icon) : null,
    options.iconOnly ? null : h('span', null, text),
  );
  const { onClick } = options;
  if (onClick) node.addEventListener('click', (/** @type {Event} */ event) => whileBusy(node, () => onClick(event)));
  return node;
}

/**
 * Ignore further presses until `work` is done. The button is not `disabled` meanwhile, which would lose the focus.
 * @param {HTMLElement} node @param {() => unknown} work
 */
export async function whileBusy(node, work) {
  if (node.getAttribute('aria-disabled') === 'true') return;
  const result = work();
  if (!(result instanceof Promise)) return;
  node.setAttribute('aria-disabled', 'true');
  node.classList.add('is-busy');
  try {
    await result;
  } finally {
    node.removeAttribute('aria-disabled');
    node.classList.remove('is-busy');
  }
}

/** @param {string} href @param {string} text @param {{ variant?: ButtonOptions['variant'], icon?: string, small?: boolean, external?: boolean, download?: boolean, key?: string }} [options] */
export function linkButton(href, text, options = {}) {
  return h(
    'a',
    {
      href,
      class: `btn btn-${options.variant ?? 'secondary'}${options.small ? ' btn-small' : ''}`,
      dataset: options.key ? { key: options.key } : {},
      ...(options.external ? { target: '_blank', rel: 'noopener noreferrer' } : {}),
      ...(options.download ? { download: '' } : {}),
    },
    options.icon ? icon(options.icon) : null,
    h('span', null, text),
  );
}

/** @param {string} href http(s) only @param {string} text */
export function externalLink(href, text) {
  return h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'external' }, text, icon('external', 'icon icon-inline'));
}

/** @param {import('../status.js').StatusLabel} status */
export function badge({ label, tone }) {
  return h('span', { class: `badge tone-${tone}` }, h('span', { class: 'dot', 'aria-hidden': 'true' }), label);
}

/** @param {number | null | undefined} ms */
export function time(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return h('span', null, '–');
  return h('time', { datetime: new Date(ms).toISOString(), title: formatDateTime(ms) }, timeAgo(ms));
}

/**
 * @param {string} title
 * @param {{ intro?: Child, actions?: Child, back?: { href: string, text: string }, badge?: Child }} [options]
 */
export function pageHeader(title, options = {}) {
  return h(
    'header',
    { class: 'page-header' },
    options.back ? h('a', { href: options.back.href, class: 'back-link' }, icon('left'), options.back.text) : null,
    h(
      'div',
      { class: 'page-title-row' },
      h('div', { class: 'page-title' }, h('h1', { tabindex: '-1' }, title), options.badge),
      options.actions ? h('div', { class: 'actions' }, options.actions) : null,
    ),
    options.intro ? h('p', { class: 'page-intro' }, options.intro) : null,
  );
}

/** @param {string} title @param {{ actions?: Child, intro?: Child, level?: 2 | 3, class?: string }} options @param {...Child} children */
export function section(title, options, ...children) {
  const id = uid('section');
  return h(
    'section',
    { class: `section ${options.class ?? ''}`.trim(), 'aria-labelledby': id },
    h('div', { class: 'section-head' }, h(`h${options.level ?? 2}`, { id }, title), options.actions ? h('div', { class: 'actions' }, options.actions) : null),
    options.intro ? h('p', { class: 'section-intro' }, options.intro) : null,
    children,
  );
}

/** @param {string} title @param {Child} text @param {...Child} actions */
export function emptyState(title, text, ...actions) {
  return h('div', { class: 'empty' }, h('p', { class: 'empty-title' }, title), h('p', null, text), actions.length > 0 ? h('div', { class: 'actions' }, actions) : null);
}

/** Placeholder with the height of the content to come. @param {number} rows @param {'row' | 'card' | 'text'} [shape] */
export function skeleton(rows, shape = 'row') {
  return h(
    'div',
    { class: `skeleton skeleton-${shape}`, role: 'status' },
    h('span', { class: 'visually-hidden' }, 'Loading'),
    Array.from({ length: rows }, () => h('div', { class: 'bone', 'aria-hidden': 'true' })),
  );
}

/** @param {unknown} err @param {() => unknown} [retry] */
export function errorPanel(err, retry) {
  return h(
    'div',
    { class: 'notice tone-bad', role: 'alert' },
    icon('alert'),
    h('div', null, h('p', null, errorText(err)), retry ? h('div', { class: 'actions' }, button('Try again', { small: true, icon: 'retry', onClick: retry })) : null),
  );
}

/** @param {'info' | 'ok' | 'warn' | 'bad' | 'neutral'} tone @param {...Child} children */
export function notice(tone, ...children) {
  return h('div', { class: `notice tone-${tone}` }, icon(tone === 'ok' ? 'check' : tone === 'info' || tone === 'neutral' ? 'info' : 'alert'), h('div', null, children));
}

/**
 * A labelled control with an optional hint and a place for its error.
 * @param {string} label @param {HTMLElement} control
 * @param {{ hint?: Child, optional?: boolean, after?: Child }} [options]
 * @returns {HTMLElement & { setError(message: string): void }}
 */
export function field(label, control, options = {}) {
  if (!control.id) control.id = uid('field');
  const hintId = `${control.id}-hint`;
  const errorId = `${control.id}-error`;
  const error = h('p', { class: 'field-error', id: errorId, hidden: true });
  const node = h(
    'div',
    { class: 'field' },
    h('label', { for: control.id }, label, options.optional ? h('span', { class: 'optional' }, ' (optional)') : null),
    options.hint ? h('p', { class: 'hint', id: hintId }, options.hint) : null,
    options.after ? h('div', { class: 'control-row' }, control, options.after) : control,
    error,
  );
  const describedBy = options.hint ? hintId : '';
  if (describedBy) control.setAttribute('aria-describedby', describedBy);
  node.setError = (/** @type {string} */ message) => {
    error.hidden = message === '';
    error.textContent = message;
    control.toggleAttribute('aria-invalid', false);
    if (message) control.setAttribute('aria-invalid', 'true');
    const ids = [describedBy, message ? errorId : ''].filter(Boolean).join(' ');
    if (ids) control.setAttribute('aria-describedby', ids);
    else control.removeAttribute('aria-describedby');
  };
  return node;
}

/** @param {Record<string, any>} [props] */
export const input = (props = {}) => h('input', { type: 'text', autocomplete: 'off', ...props });
/** @param {Record<string, any>} [props] */
export const textarea = (props = {}) => h('textarea', { rows: 4, ...props });

/** @param {Array<{ value: string, label: string }>} options @param {string} value @param {Record<string, any>} [props] */
export function select(options, value, props = {}) {
  return h('select', props, options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
}

/**
 * @param {string} label @param {boolean} checked
 * @param {{ hint?: Child, name?: string, value?: string, type?: 'checkbox' | 'radio', onChange?: (checked: boolean, input: HTMLInputElement) => unknown }} [options]
 * @returns {HTMLElement & { input: HTMLInputElement }}
 */
export function checkbox(label, checked, options = {}) {
  const id = uid('check');
  const hintId = `${id}-hint`;
  const control = h('input', {
    type: options.type ?? 'checkbox', id, checked, name: options.name, value: options.value ?? 'on',
    'aria-describedby': options.hint ? hintId : undefined,
  });
  if (options.onChange) control.addEventListener('change', () => options.onChange?.(control.checked, control));
  const node = h('div', { class: 'check' }, control, h('div', null, h('label', { for: id }, label), options.hint ? h('p', { class: 'hint', id: hintId }, options.hint) : null));
  node.input = control;
  return node;
}

/**
 * On/off switch that saves at once. When saving fails it goes back to where it was.
 * @param {string} label accessible name @param {boolean} on
 * @param {(on: boolean) => Promise<unknown>} save rejects when the change was not made
 * @param {string} [key]
 */
export function toggle(label, on, save, key) {
  const node = h('button', { type: 'button', role: 'switch', class: 'switch', 'aria-checked': String(on), 'aria-label': label, dataset: key ? { key } : {} }, h('span', { class: 'knob', 'aria-hidden': 'true' }));
  const text = h('span', { class: 'switch-text', 'aria-hidden': 'true' }, on ? 'On' : 'Off');
  /** @param {boolean} value */
  const show = (value) => {
    node.setAttribute('aria-checked', String(value));
    text.textContent = value ? 'On' : 'Off';
  };
  node.addEventListener('click', () =>
    whileBusy(node, async () => {
      const next = node.getAttribute('aria-checked') !== 'true';
      show(next);
      try {
        await save(next);
      } catch (err) {
        show(!next);
        throw err;
      }
    }),
  );
  return h('span', { class: 'switch-wrap' }, node, text);
}

/** @param {number | undefined} percent @param {string} label */
export function progressBar(percent, label) {
  const value = Math.max(0, Math.min(100, Math.round(percent ?? 0)));
  return h('progress', { max: '100', value, 'aria-label': label });
}

/** Definition list. @param {Array<[string, Child]>} rows rows without a value are left out */
export function facts(rows) {
  const list = h('dl', { class: 'facts' });
  for (const [term, value] of rows) {
    if (value === null || value === undefined || value === '') continue;
    append(list, [h('div', null, h('dt', null, term), h('dd', null, value))]);
  }
  return list;
}
