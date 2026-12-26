import { api, el } from './lib/api.js';

const message = document.querySelector('#message');
const workshopList = document.querySelector('#workshop-list');
const signupForm = document.querySelector('#signup-form');
const workshopSelect = document.querySelector('#workshopId');

const loadWorkshops = async () => {
  try {
    const workshops = await api('GET', '/api/workshops');
    if (!workshops || workshops.length === 0) {
      message.textContent = 'no dates are currently open.';
      signupForm.hidden = true;
      signupForm.style.display = 'none';
      workshopList.replaceChildren();
    } else {
      message.textContent = '';
      signupForm.hidden = false;
      signupForm.style.display = '';
      workshopList.replaceChildren(
        ...workshops.map((w) => el('li', `${w.label} - ${w.remaining} of ${w.capacity} available`))
      );
      workshopSelect.replaceChildren(
        el('option', { value: '' }, '-- Select a date --'),
        ...workshops.map((w) => el('option', { value: String(w.id) }, w.label))
      );
    }
  } catch (err) {
    message.textContent = err.message || 'Failed to load workshops.';
    signupForm.hidden = true;
    signupForm.style.display = 'none';
  }
};

signupForm.addEventListener('submit', (event) => {
  event.preventDefault();
});

loadWorkshops();
