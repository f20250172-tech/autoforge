import { api, el, showFieldErrors } from './lib/api.js';

const form = document.querySelector('#request');
const message = document.querySelector('#message');
const button = form.querySelector('button');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  button.disabled = true;
  message.textContent = '';
  try {
    await api('POST', '/api/appointments', Object.fromEntries(new FormData(form)));
    form.replaceWith(el('p', { class: 'success', role: 'status' },
      'Thank you. Your request has arrived, and we will get in touch with you.'));
  } catch (error) {
    showFieldErrors(form, error.fields ?? {});
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
