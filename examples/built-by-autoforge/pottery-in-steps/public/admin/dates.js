import { api, el, showFieldErrors } from '../lib/api.js';
import { ownerReady } from '../lib/site.js';

const form = document.querySelector('#dates-form');
const message = document.querySelector('#message');
const tell = (text, fields = {}) => {
  message.textContent = text;
  showFieldErrors(form, fields);
};

const load = async () => {
  try {
    await ownerReady();
    const slots = await api('GET', '/api/admin/dates');
    for (const slot of slots) {
      const input = document.querySelector(`#label${slot.slot}`);
      if (input && slot.label) {
        input.value = slot.label;
      }
    }
  } catch (error) {
    if (error.status !== 401) {
      tell(error.message);
    }
  }
};

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('POST', '/api/admin/dates', Object.fromEntries(new FormData(form)));
    tell('Workshop dates saved successfully.');
    await load();
  } catch (error) {
    tell(error.message, error.fields);
  }
});

load().catch((error) => tell(error.message));
