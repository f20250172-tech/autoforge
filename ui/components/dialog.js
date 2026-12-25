// @ts-check
/** Modal questions, built on <dialog>: focus stays inside, Escape cancels, and focus returns to where it was. */
import { h, uid } from '../dom.js';
import { button } from './ui.js';

/** @typedef {import('../dom.js').Child} Child */

/**
 * @param {{ title: string, body?: Child, confirm: string, cancel?: string, danger?: boolean, wide?: boolean,
 *   onConfirm?: () => boolean | Promise<boolean> }} options `onConfirm` returns false to keep the dialog open
 * @returns {Promise<boolean>} whether the person confirmed
 */
export function askDialog(options) {
  return new Promise((resolve) => {
    const titleId = uid('dialog');
    const returnTo = /** @type {HTMLElement | null} */ (document.activeElement);
    let confirmed = false;
    const submit = button(options.confirm, { variant: options.danger ? 'danger' : 'primary', type: 'submit' });
    const form = h(
      'form',
      { method: 'dialog', novalidate: true },
      h('h2', { id: titleId }, options.title),
      h('div', { class: 'dialog-body' }, options.body),
      h('div', { class: 'dialog-actions' }, button(options.cancel ?? 'Cancel', { onClick: () => dialog.close() }), submit),
    );
    const dialog = h('dialog', { 'aria-labelledby': titleId, class: options.wide ? 'wide' : '' }, form);
    form.addEventListener('submit', async (/** @type {Event} */ event) => {
      event.preventDefault();
      if (submit.getAttribute('aria-disabled') === 'true') return;
      submit.setAttribute('aria-disabled', 'true');
      submit.classList.add('is-busy');
      try {
        confirmed = options.onConfirm ? await options.onConfirm() : true;
      } finally {
        submit.removeAttribute('aria-disabled');
        submit.classList.remove('is-busy');
      }
      if (confirmed) dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (returnTo?.isConnected) returnTo.focus();
      resolve(confirmed);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}
