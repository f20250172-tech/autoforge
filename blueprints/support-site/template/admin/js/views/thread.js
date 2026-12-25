// @ts-check
/** One conversation: messages, reply box, take-over and closing, and the person it is with. */
import { get, isAbort, post } from '../api.js';
import { debounce, fill, h, icon } from '../dom.js';
import {
  clockTime, customerName, date, dateTime, dayName, LABELS, money, personOf, phone, plural, shortTime,
} from '../format.js';
import { busy, button, empty, facts, pill, report } from '../ui.js';

/** Text that was typed but not sent, by conversation. @type {Map<number, string>} */
const drafts = new Map();

const NEAR_END_PX = 80;

/** @param {any} message @param {string} person */
function senderName(message, person) {
  if (message.sender === 'bot') return 'Assistant';
  if (message.sender === 'system') return 'Site';
  if (message.sender === 'admin') {
    return { owner_device: 'You, on your phone', owner_whatsapp: 'You, by WhatsApp command' }[
      /** @type {string} */ (message.meta.via)] ?? 'You';
  }
  // The full "Visitor in chat #12" is in the heading already.
  return person.startsWith('Visitor in chat') ? 'Visitor' : person;
}

/** @param {any} message @param {string} person */
function bubble(message, person) {
  const { delivery, meta } = message;
  const failed = meta.deliveryError ?? (delivery?.status === 'failed' ? delivery.error || 'Not delivered.' : '');
  return h('div', { class: `message message-${message.direction} message-${message.sender}`, data: { id: message.id } },
    h('p', { class: 'message-sender' }, senderName(message, person)),
    h('p', { class: 'message-body' }, message.body),
    h('p', { class: 'message-meta' }, h('time', { title: dateTime(message.created_at) }, clockTime(message.created_at)),
      delivery && !failed ? ` · ${LABELS.delivery[delivery.status] ?? delivery.status}` : null),
    failed ? h('p', { class: 'message-failed' }, icon('alert'), h('span', {}, `Not delivered: ${failed}`)) : null);
}

/** Browser and system in words. @param {string} ua */
function device(ua) {
  const system = [['iPhone', /iPhone/], ['iPad', /iPad/], ['Android', /Android/], ['Windows', /Windows/],
    ['Mac', /Mac OS/], ['Linux', /Linux/]].find(([, test]) => /** @type {RegExp} */ (test).test(ua))?.[0];
  const browser = [['Edge', /Edg\//], ['Opera', /OPR\//], ['Samsung Internet', /SamsungBrowser/],
    ['Firefox', /Firefox|FxiOS/], ['Chrome', /Chrome|CriOS/], ['Safari', /Safari/]]
    .find(([, test]) => /** @type {RegExp} */ (test).test(ua))?.[0];
  return [browser, system].filter(Boolean).join(' on ');
}

/** The panel about the person. @param {any} data */
function aside({ conversation, customer, visitor, interests, orders }) {
  /** @param {string} href @param {string} title @param {string} detail */
  const link = (href, title, detail) => h('li', {}, h('a', { href }, title), h('span', { class: 'muted' }, detail));
  return [
    h('section', {}, h('h3', {}, 'Customer'), customer
      ? [h('p', {}, h('a', { href: `#/customers/${customer.id}` }, customerName(customer))), facts([
        ['Phone', phone(customer.phone)], ['E-mail', customer.email],
        ['WhatsApp consent', customer.phone ? (customer.wa_opt_in ? 'yes' : 'no') : ''],
        ['Notes', customer.notes],
      ])]
      : h('p', { class: 'muted' }, conversation.wa_phone ? phone(conversation.wa_phone)
        : 'Not known yet. The assistant asks for contact details when somebody wants a quote.')),
    interests.length === 0 ? null : h('section', {}, h('h3', {}, 'Leads'), h('ul', { class: 'side-links' },
      interests.map((/** @type {any} */ i) => link(`#/leads/${i.id}`, i.offering_name || LABELS.kind[i.kind],
        `${LABELS.interest[i.status]}, ${date(i.created_at)}`)))),
    orders.length === 0 ? null : h('section', {}, h('h3', {}, 'Orders'), h('ul', { class: 'side-links' },
      orders.map((/** @type {any} */ o) => link(`#/orders/${o.id}`, `${o.code} ${o.title}`,
        [o.status_label, money(o.amount, o.currency)].filter(Boolean).join(', '))))),
    visitor ? h('section', {}, h('h3', {}, 'Visit'), facts([
      ['First visit', dateTime(visitor.first_seen)], ['Last seen', dateTime(visitor.last_seen)],
      ['Visits', visitor.visits], ['Came from', visitor.referrer],
      ['Campaign', [visitor.utm.source, visitor.utm.campaign].filter(Boolean).join(' / ')],
      ['Device', device(visitor.ua)],
    ]), visitor.pages.length === 0 ? null : h('h4', {}, 'Pages'), h('ul', { class: 'side-pages' },
      visitor.pages.map((/** @type {any} */ p) => (
      h('li', {}, h('span', {}, p.path), h('time', {}, shortTime(p.ts))))))) : null,
  ];
}

/**
 * @param {{ id: number, focus: boolean, onChange: () => void }} options
 *   `focus`: put the keyboard on the heading; `onChange`: the list shows something out of date now
 */
export function createThread({ id, focus, onChange }) {
  const closed = new AbortController();
  const { signal } = closed;
  /** @type {any} */
  let data = null;
  /** Drawn messages with what they were drawn from. @type {Map<number, { key: string, el: HTMLElement }>} */
  const drawn = new Map();
  let lastDay = '';
  let sideKey = '';
  let run = 0;

  const title = h('h2', { tabindex: '-1' }, `Chat #${id}`);
  const subtitle = h('p', { class: 'thread-sub' });
  const actions = h('div', { class: 'thread-actions' });
  const log = h('div', { class: 'thread-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Messages',
    tabindex: '0' });
  const jump = button('New messages', { icon: 'down', small: true, onClick: () => toEnd() });
  jump.classList.add('thread-jump');
  jump.hidden = true;
  const hint = h('p', { class: 'thread-hint', role: 'status' });
  const side = h('aside', { class: 'thread-side', id: 'thread-side', 'aria-label': 'About this person' });
  const details = button('Details', {
    icon: 'info', small: true,
    onClick: () => {
      const open = el.classList.toggle('show-side');
      details.setAttribute('aria-expanded', String(open));
    },
  });
  details.classList.add('thread-details');
  details.setAttribute('aria-expanded', 'false');
  details.setAttribute('aria-controls', 'thread-side');

  const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < NEAR_END_PX;
  const toEnd = () => {
    log.scrollTop = log.scrollHeight;
    jump.hidden = true;
  };
  log.addEventListener('scroll', () => {
    if (atEnd()) jump.hidden = true;
  });

  /* ----------------------------------------------------------------------------------- reply box */

  const input = h('textarea', {
    rows: 1, maxlength: 4000, placeholder: 'Write a reply', 'aria-label': 'Reply', enterkeyhint: 'send',
    value: drafts.get(id) ?? '',
  });
  const send = button('Send', { type: 'submit', kind: 'primary', icon: 'send' });
  const grow = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight + 2, 180)}px`;
  };
  input.addEventListener('input', () => {
    if (input.value) drafts.set(id, input.value);
    else drafts.delete(id);
    grow();
  });
  const reply = h('form', { class: 'reply' }, input, send);
  input.addEventListener('keydown', (event) => {
    // While an accent or a Chinese character is being composed, Enter belongs to the keyboard.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    reply.requestSubmit();
  });
  reply.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (text === '') {
      input.focus();
      return;
    }
    void busy(send, async () => {
      await post(`conversations/${id}/messages`, { text });
      if (input.value.trim() === text) {
        input.value = '';
        drafts.delete(id);
        grow();
      }
      await load(true);
      onChange();
    });
  });

  /* --------------------------------------------------------------------------------------- state */

  /** @param {string} route @param {unknown} body @param {HTMLButtonElement} source */
  const change = (route, body, source) => void busy(source, async () => {
    await post(`conversations/${id}/${route}`, body);
    await load();
    onChange();
    title.focus({ preventScroll: true }); // the button that was used is gone
  });

  const drawState = () => {
    const { conversation } = data;
    const { status, mode, channel } = conversation;
    title.textContent = personOf(conversation);
    fill(subtitle, pill(status, LABELS.conversation[status]), ` ${channel === 'whatsapp' ? 'WhatsApp' : 'Website chat'}`
      + ` · #${id}`);
    const key = `${status}:${mode}`;
    if (actions.dataset.key !== key) {
      actions.dataset.key = key;
      fill(actions,
        status === 'closed' ? null : mode === 'ai'
          ? button('Take over', { small: true, onClick: (b) => change('mode', { mode: 'human' }, b) })
          : button('Hand back to assistant', { small: true, onClick: (b) => change('mode', { mode: 'ai' }, b) }),
        status === 'closed' ? button('Reopen', { small: true, onClick: (b) => change('status', { status: 'open' }, b) })
          : button('Close chat', { small: true, onClick: (b) => change('status', { status: 'closed' }, b) }));
    }
    const isPromised = status === 'pending_human';
    hint.textContent = status === 'closed' ? 'This chat is closed. A reply opens it again.'
      : mode === 'human' ? (isPromised ? 'This person asked for you. The assistant stays silent.'
        : 'You are answering. The assistant stays silent until you hand back.')
        : !isPromised ? 'The assistant is answering. When you reply, you take over.'
          : data.messages.at(-1)?.direction === 'in' ? 'The assistant did not answer the last message. '
            + 'This person waits until you answer or close the chat.'
            : 'This person was promised somebody of your team. Meanwhile the assistant goes on answering.';
  };

  /** @param {boolean} stay scroll to the end whatever was visible before */
  const drawMessages = (stay) => {
    const person = personOf(data.conversation);
    const follow = stay || drawn.size === 0 || atEnd();
    let added = false;
    if (drawn.size === 0) {
      fill(log, data.messageCount > data.messages.length ? h('p', { class: 'day' },
        `The newest ${data.messages.length} of ${plural(data.messageCount, 'message')}`) : null);
    }
    for (const message of data.messages) {
      const key = JSON.stringify([message, person]);
      const known = drawn.get(message.id);
      if (known?.key === key) continue;
      const element = bubble(message, person);
      if (known) known.el.replaceWith(element);
      else {
        const day = dayName(message.created_at);
        if (day !== lastDay) log.append(h('p', { class: 'day' }, day));
        lastDay = day;
        log.append(element);
        added = true;
      }
      drawn.set(message.id, { key, el: element });
    }
    if (follow) toEnd();
    else if (added) jump.hidden = false;
  };

  const markRead = () => {
    if (document.hidden || signal.aborted || data.conversation.unread_admin === 0) return;
    data.conversation.unread_admin = 0;
    void post(`conversations/${id}/read`).then(onChange, (err) => {
      if (!isAbort(err)) console.warn(err);
    });
  };

  /** @param {boolean} [stay] */
  const load = async (stay = false) => {
    const mine = ++run;
    const answer = await get(`conversations/${id}`, { signal });
    if (mine !== run) return;
    const first = data === null;
    data = answer;
    if (first) el.classList.remove('waiting');
    drawState();
    drawMessages(stay);
    const nextSide = JSON.stringify([answer.customer, answer.visitor, answer.interests, answer.orders]);
    if (nextSide !== sideKey) fill(side, aside(answer));
    sideKey = nextSide;
    markRead();
  };
  const refresh = debounce(() => {
    load().catch((err) => {
      if (!isAbort(err)) console.warn(err);
    });
  }, 150, signal);

  const el = h('div', { class: 'thread waiting' },
    h('header', { class: 'thread-head' },
      h('a', { href: '#/inbox', class: 'icon-button thread-back', 'aria-label': 'Back to all conversations' },
        icon('back')),
      h('div', { class: 'thread-who' }, title, subtitle), details, actions),
    h('div', { class: 'thread-main' }, log, jump, h('div', { class: 'thread-foot' }, hint, reply)),
    side);

  load().then(() => {
    grow();
    if (focus) title.focus({ preventScroll: true });
  }).catch((err) => {
    if (isAbort(err)) return;
    if (err.status !== 404) report(err);
    el.classList.remove('waiting');
    fill(el, h('div', { class: 'pane-empty' }, empty(err.status === 404 ? 'This conversation does not exist'
      : 'The conversation could not be loaded', null, h('a', { href: '#/inbox' }, 'All conversations'))));
  });

  return { el, refresh, close: () => closed.abort() };
}
