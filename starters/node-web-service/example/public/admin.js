import { api, el, showFieldErrors } from './lib/api.js';

const login = document.querySelector('#login');
const choose = document.querySelector('#choose');
const area = document.querySelector('#area');
const list = document.querySelector('#list');
const message = document.querySelector('#message');
const previous = document.querySelector('#previous');
const next = document.querySelector('#next');
let page = 1;

/** @param generated whether the password that the program printed is still in use */
function show(signedIn, generated = false) {
  login.hidden = signedIn;
  area.hidden = !signedIn;
  choose.hidden = !generated;
}

/** Run an action of the owner and say what went wrong. */
async function attempt(action) {
  message.textContent = '';
  try {
    await action();
  } catch (error) {
    if (error.status === 401) show(false);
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

async function open() {
  const { generated } = await api('GET', '/api/admin/me');
  show(true, generated);
  await load();
}

function turn(step) {
  page += step;
  return attempt(load);
}

previous.addEventListener('click', () => turn(-1));
next.addEventListener('click', () => turn(1));

/** Send a form, and show what is wrong next to its fields. */
function onSubmit(form, send) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    message.textContent = '';
    try {
      showFieldErrors(form, {});
      await send(Object.fromEntries(new FormData(form)));
      form.reset();
    } catch (error) {
      showFieldErrors(form, error.fields ?? {});
      message.textContent = error.message;
    }
  });
}

onSubmit(login, async (values) => {
  await api('POST', '/api/admin/login', values);
  await open();
});

onSubmit(choose, async (values) => {
  await api('POST', '/api/admin/password', values);
  choose.hidden = true;
  message.textContent = 'Your new password is saved.';
});

document.querySelector('#logout').addEventListener('click', () => attempt(async () => {
  await api('POST', '/api/admin/logout');
  list.replaceChildren();
  show(false);
}));

// Without a session this is answered with 401, and the sign-in form appears.
attempt(open);
