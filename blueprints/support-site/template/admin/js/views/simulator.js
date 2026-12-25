// @ts-check
/** A phone to play with in demo mode: write as a customer or as the owner and see what the site answers. */
import { ApiError, get, isAbort, post, withQuery } from '../api.js';
import { fill, h, icon } from '../dom.js';
import { clockTime, LABELS } from '../format.js';
import { busy, button, card, field, report } from '../ui.js';

/** Kept while other pages are open. */
const person = { role: 'customer', phone: '+1 555 010 0199', name: 'Sam (demo customer)' };

/** @type {Record<string, string[]>} */
const IDEAS = {
  customer: ['Hello!', 'What do you offer?', 'Where is my order?', 'I want to talk to a person', 'stop'],
  owner: ['help', 'orders', 'leads'],
};

/** @param {{ ownerNumber: string, autoReply: string }} status @param {AbortSignal} signal */
export function createSimulator({ ownerNumber, autoReply }, signal) {
  if (!ownerNumber) person.role = 'customer';
  let shown = '';
  let run = 0;
  const screen = h('div', { class: 'phone-screen', role: 'log', 'aria-live': 'polite', 'aria-label': 'Messages on '
    + 'this phone',
    tabindex: '0' });
  const hint = h('p', { class: 'hint', role: 'status' });
  const ideas = h('div', { class: 'ideas' });
  const number = field('Phone number', { type: 'tel', value: person.phone, maxlength: 60 });
  const name = field('Name', { value: person.name, maxlength: 120 });
  const from = () => (person.role === 'owner' ? ownerNumber : number.value().trim());

  const load = async () => {
    const mine = ++run;
    const phone = from();
    const { items } = phone === '' ? { items: [] }
      : await get(withQuery('whatsapp/messages', { phone, limit: 40 }), { signal });
    if (mine !== run) return;
    const key = JSON.stringify([phone, items]);
    if (key === shown) return;
    shown = key;
    fill(screen, items.length === 0 ? h('p', { class: 'phone-empty' }, 'No messages on this phone yet.')
      : items.reverse().map((/** @type {any} */ item) => h('div', {
        class: `bubble ${item.direction === 'in' ? 'bubble-own' : 'bubble-site'}`,
      }, h('p', {}, item.body), h('span', { class: 'bubble-meta' }, clockTime(item.created_at),
        item.direction === 'out' && item.status !== 'simulated' ? ` · ${LABELS.delivery[item.status]}` : ''))));
    screen.scrollTop = screen.scrollHeight;
  };
  const refresh = () => void load().catch((err) => {
    if (!isAbort(err) && shown === '') report(err);
  });

  const input = h('textarea', { rows: 1, maxlength: 4000, placeholder: 'Message', 'aria-label': 'Message from '
    + 'this phone' });
  const send = button('Send', { type: 'submit', kind: 'primary', icon: 'send', small: true });
  /** @param {string} text */
  const submit = (text) => busy(send, async () => {
    number.setError('');
    hint.textContent = 'The site is answering …';
    try {
      const { route, answered } = await post('whatsapp/simulate-inbound', {
        from: from(), text, ...(person.role === 'owner' ? {} : { name: name.value() }),
      });
      if (input.value.trim() === text) input.value = '';
      hint.textContent = route === 'owner' && person.role === 'customer'
        ? 'This is your own number, so the message was read as an owner command.'
        : answered ? '' : autoReply === 'off' ? 'No answer: automatic replies are switched off in the settings.'
          : 'No answer: this number is not a known customer yet. In the settings you can let the site answer '
            + 'everybody.';
      await load();
    } catch (err) {
      hint.textContent = '';
      if (err instanceof ApiError && err.fields.from) {
        number.setError(err.fields.from);
        number.input.focus();
      } else throw err;
    }
  });
  const reply = h('form', { class: 'reply', on: { submit: (/** @type {Event} */ event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text === '') input.focus();
    else void submit(text);
  } } }, input, send);
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    reply.requestSubmit();
  });

  const contact = h('div', { class: 'form' }, number.el, name.el);
  const title = h('p', { class: 'phone-title' });
  const drawRole = () => {
    contact.hidden = person.role === 'owner';
    title.textContent = person.role === 'owner' ? 'Your phone' : 'A customer’s phone';
    fill(ideas, IDEAS[person.role].map((text) => button(text, { small: true, kind: 'quiet',
      onClick: () => void submit(text) })));
    hint.textContent = '';
    refresh();
  };
  /** @param {string} role @param {string} label @param {string} text @param {boolean} [disabled] */
  const choice = (role, label, text, disabled = false) => h('label', { class: 'choice' }, h('input', {
    type: 'radio', name: 'simulator-role', value: role, checked: person.role === role, disabled,
    on: { change: () => {
      person.role = role;
      drawRole();
    } },
  }), h('span', {}, label, h('small', {}, text)));
  for (const [key, item] of /** @type {const} */ ([['phone', number], ['name', name]])) {
    item.input.addEventListener('change', () => {
      person[key] = item.value();
      refresh();
    });
  }
  drawRole();

  const el = card('Simulator', { class: 'simulator-card' }, h('div', { class: 'simulator' },
    h('div', { class: 'stack' },
      h('p', { class: 'muted' }, 'Try out WhatsApp without an account. What you write on this phone reaches the '
        + 'site exactly '
        + 'like a real message, and what the site sends to this number appears on it.'),
      h('fieldset', { class: 'choices' }, h('legend', {}, 'Write as'),
        choice('customer', 'A customer', 'Asks questions, follows an order'),
        choice('owner', 'You, the owner', ownerNumber ? 'Receives alerts, sends commands'
          : 'Enter your WhatsApp number in the settings first', !ownerNumber)),
      ownerNumber ? null : h('p', {}, h('a', { href: '#/settings' }, 'Enter your number')),
      contact,
      h('div', {}, h('p', { class: 'ideas-title' }, 'Try one of these'), ideas)),
    h('div', { class: 'phone' }, h('div', { class: 'phone-head' }, icon('person'), title), screen, reply, hint)));
  return { el, refresh };
}
