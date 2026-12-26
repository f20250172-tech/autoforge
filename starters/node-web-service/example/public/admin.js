import { api, el } from './lib/api.js';
import { ownerReady } from './lib/site.js';

const list = document.querySelector('#list');
const message = document.querySelector('#message');
const previous = document.querySelector('#previous');
const next = document.querySelector('#next');
let page = 1;

/** Run an action of the owner and say what went wrong. */
async function attempt(action) {
  message.textContent = '';
  try {
    await action();
  } catch (error) {
    message.textContent = error.message;
  }
}

function item(request) {
  const setDone = () => attempt(async () => {
    await api('PATCH', `/api/admin/appointments/${request.id}`, { done: !request.done });
    await load();
  });
  return el('li', { class: request.done ? 'done' : 'open' },
    el('h2', request.name),
    el('p', { class: 'reach' },
      request.phone && el('a', { href: `tel:${request.phone}` }, request.phone),
      request.email && el('a', { href: `mailto:${request.email}` }, request.email),
      el('time', { datetime: new Date(request.created_at).toISOString() },
        new Date(request.created_at).toLocaleString())),
    el('p', { class: 'wish' }, request.wish),
    el('button', { type: 'button', onclick: setDone }, request.done ? 'Open again' : 'Mark as done'));
}

async function load() {
  const { appointments, total, pages } = await api('GET', `/api/admin/appointments?page=${page}`);
  list.replaceChildren(...appointments.map(item));
  if (total === 0) list.append(el('li', 'Nobody has asked for an appointment yet.'));
  document.querySelector('#position').textContent = `Page ${page} of ${pages}`;
  previous.disabled = page <= 1;
  next.disabled = page >= pages;
}

function turn(step) {
  page += step;
  return attempt(load);
}

previous.addEventListener('click', () => turn(-1));
next.addEventListener('click', () => turn(1));

attempt(async () => {
  await ownerReady(); // the page shows the sign-in form until then
  await load();
});
