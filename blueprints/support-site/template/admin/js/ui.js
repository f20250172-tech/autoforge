// @ts-check
/** Reusable pieces of the interface: notices, dialogs, form fields, buttons that wait, status labels. */
import { ApiError, isAbort } from './api.js';
import { h, icon } from './dom.js';

/** @typedef {import('./dom.js').Child} Child */

/* ----------------------------------------------------------------------------------------- notices */

/** @param {string} text @param {'ok' | 'error'} [kind] */
export function toast(text, kind = 'ok') {
  const area = /** @type {HTMLElement} */ (document.getElementById('toasts'));
  // A modal dialog covers and silences everything outside of it, so the notice has to be inside.
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  (dialog ?? document.body).append(area);
  for (const old of area.querySelectorAll('.toast')) if (old.textContent === text) old.remove();
  const item = h('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' },
    icon(kind === 'error' ? 'alert' : 'check'), h('p', {}, text),
    h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Dismiss', on: { click: () => item.remove() } },
      icon('close')));
  area.append(item);
  while (area.children.length > 4) area.firstElementChild?.remove();
  setTimeout(() => item.remove(), kind === 'error' ? 10_000 : 5000);
}

/** Show what went wrong, unless the page was simply left or the login appeared. @param {unknown} err */
export function report(err) {
  if (isAbort(err) || (err instanceof ApiError && err.status === 401)) return;
  if (!(err instanceof ApiError)) console.error(err);
  toast(err instanceof ApiError ? err.message : 'Something went wrong on this page. Please reload it.', 'error');
}

/**
 * Run an action from a button: no second click while it runs, and problems are shown.
 * @template T
 * @param {HTMLButtonElement | null} button @param {() => Promise<T>} action
 * @param {(err: unknown) => void} [onError]
 * @returns {Promise<T | undefined>}
 */
export async function busy(button, action, onError = report) {
  if (button?.getAttribute('aria-busy') === 'true') return undefined;
  // Not `disabled`: that would throw the keyboard focus away.
  button?.setAttribute('aria-busy', 'true');
  try {
    return await action();
  } catch (err) {
    onError(err);
    return undefined;
  } finally {
    button?.removeAttribute('aria-busy');
  }
}

/* ----------------------------------------------------------------------------------------- buttons */

/**
 * @param {Child} label
 * @param {{ onClick?: (button: HTMLButtonElement) => void, kind?: 'primary' | 'plain' | 'danger' | 'quiet',
 *   type?: 'button' | 'submit', icon?: string, small?: boolean, title?: string }} [options]
 */
export function button(label, { onClick, kind = 'plain', type = 'button', icon: name, small, title } = {}) {
  const element = h('button', { type, class: `button button-${kind}${small ? ' button-small' : ''}`, title },
    name ? icon(name) : null, h('span', {}, label));
  if (onClick) element.addEventListener('click', () => onClick(element));
  return element;
}

/** @param {string} href @param {Child} label */
export const externalLink = (href, label) => (
  h('a', { href, target: '_blank', rel: 'noopener noreferrer', class: 'external' }, label, icon('external')));

/** @param {string} text @returns {Promise<void>} */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Without https the clipboard interface does not exist.
    const area = h('textarea', { class: 'visually-hidden', readOnly: true, value: text });
    (document.querySelector('dialog[open]') ?? document.body).append(area);
    area.select();
    const done = document.execCommand('copy');
    area.remove();
    if (!done) throw new ApiError(0, 'Copying is not possible in this browser. Select the text instead.');
  }
}

/** @param {string} text @param {string} label */
export const copyButton = (text, label = 'Copy') => button(label, {
  icon: 'copy', small: true,
  onClick: (element) => void busy(element, async () => {
    await copyText(text);
    toast('Copied.');
  }),
});

/* ----------------------------------------------------------------------------------------- display */

/** @type {Record<string, string>} */
const TONES = {
  new: 'accent', pending_human: 'accent', open: 'neutral', closed: 'muted', contacted: 'neutral', qualified: 'neutral',
  converted: 'ok', lost: 'muted', failed: 'danger', cancelled: 'muted', queued: 'neutral', sending: 'neutral',
  sent: 'ok', delivered: 'ok', read: 'ok', simulated: 'neutral', received: 'muted', ready: 'ok', connecting: 'accent',
  disconnected: 'danger', unconfigured: 'accent', error: 'danger',
};

/** @param {string} key decides the colour @param {string} text */
export const pill = (key, text) => h('span', { class: `pill pill-${TONES[key] ?? 'neutral'}` }, text);

/** @param {string} title @param {Child} [text] @param {Child} [action] */
export const empty = (title, text, action) => h('div', { class: 'empty' },
  h('p', { class: 'empty-title' }, title), text ? h('p', {}, text) : null, action);

/** @param {'info' | 'warning'} kind @param {...Child} content */
export const notice = (kind, ...content) => h('div', { class: `notice notice-${kind}` },
  icon(kind === 'warning' ? 'alert' : 'info'), h('div', {}, content));

/** Definition list; entries without a value are left out. @param {[string, Child][]} entries */
export const facts = (entries) => h('dl', { class: 'facts' }, entries
  .filter(([, value]) => value !== null && value !== undefined && value !== '' && value !== false)
  .map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, value))));

/** @param {string} title @param {{ actions?: Child, id?: string, class?: string }} options @param {...Child} content */
export const card = (title, { actions, class: extra = '' }, ...content) => h('section', { class: `card ${extra}` },
  title || actions ? h('header', { class: 'card-head' }, h('h2', {}, title), actions) : null, content);

/* ------------------------------------------------------------------------------------------- forms */

let lastId = 0;

/**
 * @typedef {object} Field
 * @property {HTMLElement} el
 * @property {any} input                       the input, textarea or select
 * @property {() => any} value                 text, or true/false for a checkbox
 * @property {(message: string) => void} setError   '' removes it
 */

/**
 * A labelled control with hint and error text.
 * @param {string} label
 * @param {{ type?: string, value?: any, hint?: Child, options?: [value: string, label: string][], rows?: number,
 *   disabled?: boolean, required?: boolean, [attribute: string]: any }} [options]
 *   `type`: any input type, `textarea`, `select` or `switch`
 * @returns {Field}
 */
export function field(label, { type = 'text', value = '', hint, options, ...attributes } = {}) {
  const id = `field-${++lastId}`;
  const isSwitch = type === 'switch' || type === 'checkbox';
  const hintElement = hint ? h('p', { class: 'hint', id: `${id}-hint` }, hint) : null;
  const error = h('p', { class: 'field-error', id: `${id}-error`, hidden: true });
  const common = { id, 'aria-describedby': `${hint ? `${id}-hint ` : ''}${id}-error`, ...attributes };
  /** @type {any} */
  let input;
  if (type === 'textarea') input = h('textarea', { rows: 3, ...common, value });
  else if (type === 'select') {
    input = h('select', { ...common, value }, options?.map(([key, text]) => h('option', { value: key }, text)));
  } else if (isSwitch) {
    input = h('input', {
      type: 'checkbox', ...common, checked: Boolean(value), ...(type === 'switch' ? { role: 'switch' } : {}),
    });
  } else input = h('input', { type, ...common, value: value ?? '' });
  const name = h('label', { for: id }, label);
  const el = isSwitch
    ? h('div', { class: `field field-check${type === 'switch' ? ' field-switch' : ''}` }, input,
      h('div', {}, name, hintElement, error))
    : h('div', { class: 'field' }, name, input, hintElement, error);
  return {
    el,
    input,
    value: () => (isSwitch ? input.checked : input.value),
    setError(message) {
      error.textContent = message;
      error.hidden = message === '';
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    },
  };
}

/**
 * Show the server's messages at the fields they belong to; everything else becomes a notice.
 * @param {Record<string, Field>} fields by the names the server uses @param {unknown} err
 */
export function showErrors(fields, err) {
  const problems = err instanceof ApiError ? { ...err.fields } : {};
  /** @type {Field | null} */
  let first = null;
  for (const [name, item] of Object.entries(fields)) {
    item.setError(problems[name] ?? '');
    if (problems[name]) first ??= item;
    delete problems[name];
  }
  first?.input.focus();
  const rest = Object.values(problems);
  if (rest.length > 0) toast(rest.join(' '), 'error');
  else if (!first) report(err);
}

/** @param {Record<string, Field>} fields */
export const clearErrors = (fields) => Object.values(fields).forEach((item) => item.setError(''));

/** @param {any} control @returns {string | boolean} */
export const controlValue = (control) => (control.type === 'checkbox' ? control.checked : control.value);

/**
 * Record pages keep what was typed into other forms when one of them is saved (see record.js); what is being saved
 * does not count as "typed" any more. @param {HTMLFormElement} element
 */
function markSettled(element) {
  const before = [...element.elements].map((control) => /** @type {const} */ ([
    /** @type {any} */ (control), /** @type {any} */ (control).firstValue]));
  for (const [control] of before) control.firstValue = controlValue(control);
  return {
    undo() {
      for (const [control, value] of before) control.firstValue = value;
    },
  };
}

/**
 * A form that sends itself through `onSubmit`, with errors shown at the fields.
 * @param {Record<string, Field>} fields
 * @param {{ submit: string, kind?: 'primary' | 'danger', class?: string, onSubmit: () => Promise<void>,
 *   extra?: Child }} options `extra`: next to the submit button
 * @param {...Child} content default: all fields in order
 */
export function form(fields, { submit, kind = 'primary', class: extraClass = '', onSubmit, extra }, ...content) {
  const send = button(submit, { type: 'submit', kind });
  return h('form', {
    class: `form ${extraClass}`,
    novalidate: true,
    on: {
      submit: (/** @type {SubmitEvent} */ event) => {
        event.preventDefault();
        void busy(send, async () => {
          clearErrors(fields);
          const settled = markSettled(/** @type {HTMLFormElement} */ (event.currentTarget ?? event.target));
          try {
            await onSubmit();
          } catch (err) {
            settled.undo();
            throw err;
          }
        }, (err) => showErrors(fields, err));
      },
    },
  }, content.length > 0 ? content : Object.values(fields).map((item) => item.el),
  h('div', { class: 'form-actions' }, send, extra));
}

/* ----------------------------------------------------------------------------------------- dialogs */

/**
 * Modal dialog. The browser keeps the focus inside, closes it with Escape and puts the focus back afterwards.
 * @param {string} title @param {(close: () => void) => Child} content @param {{ onClose?: () => void }} [options]
 */
export function dialog(title, content, { onClose } = {}) {
  const id = `dialog-${++lastId}`;
  const element = h('dialog', { class: 'dialog', 'aria-labelledby': id });
  const close = () => element.close();
  element.append(
    h('header', { class: 'dialog-head' }, h('h2', { id }, title),
      h('button', { type: 'button', class: 'icon-button', 'aria-label': 'Close', on: { click: close } },
        icon('close'))),
    h('div', { class: 'dialog-body' }, content(close)),
  );
  element.addEventListener('close', () => {
    const toasts = element.querySelector('#toasts');
    if (toasts) document.body.append(toasts);
    element.remove();
    onClose?.();
  });
  // A click on the dark area outside: the target is the dialog itself only there.
  element.addEventListener('mousedown', (event) => {
    if (event.target === element) close();
  });
  document.body.append(element);
  element.showModal();
  const start = /** @type {HTMLElement | null} */ (element.querySelector(
    '.dialog-body :is(input, textarea, select):not([disabled])'));
  start?.focus();
  return element;
}

/**
 * Ask before something that cannot be undone.
 * @param {{ title: string, text: Child, confirm: string, danger?: boolean, typed?: string,
 *   action: () => Promise<void> }} options `typed`: word the person has to type first
 */
export function confirmDialog({ title, text, confirm, danger = false, typed, action }) {
  return dialog(title, (close) => {
    const word = typed ? field(`Type ${typed} to confirm`, { autocomplete: 'off', autocapitalize: 'off' }) : null;
    return form({}, {
      submit: confirm,
      kind: danger ? 'danger' : 'primary',
      extra: button('Cancel', { onClick: close }),
      async onSubmit() {
        if (word && word.value().trim().toUpperCase() !== typed?.toUpperCase()) {
          word.setError(`Type the word ${typed}.`);
          word.input.focus();
          return;
        }
        await action();
        close();
      },
    }, h('div', { class: 'prose' }, text), word?.el);
  });
}
