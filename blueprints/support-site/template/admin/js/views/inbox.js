// @ts-check
/** Inbox: conversations on the left, the open one with its messages, and who it is with on the right. */
import { get, isAbort, withQuery } from '../api.js';
import { debounce, fill, h, icon } from '../dom.js';
import { LABELS, personOf, shortTime } from '../format.js';
import { live } from '../live.js';
import { button, empty, report } from '../ui.js';
import { createThread } from './thread.js';

const STEP = 30;
const MOST = 100;

/** Kept while other pages are open. */
const filter = { status: '', channel: '', q: '' };

/** @param {any} item @param {number | null} openId */
function row(item, openId) {
  const last = item.last_message;
  const from = last && last.direction === 'out' ? (last.sender === 'admin' ? 'You: ' : 'Assistant: ') : '';
  const unread = item.unread_admin > 0;
  return h('li', {}, h('a', {
    href: `#/inbox/${item.id}`, class: `chat-row${unread ? ' unread' : ''}`,
      'aria-current': item.id === openId ? 'true' : null,
    data: { id: item.id },
  },
  h('span', { class: 'chat-channel', title: item.channel === 'whatsapp' ? 'WhatsApp' : 'Website chat' },
    icon(item.channel === 'whatsapp' ? 'whatsapp' : 'web'),
    h('span', { class: 'visually-hidden' }, item.channel === 'whatsapp' ? 'WhatsApp: ' : 'Website: ')),
  h('span', { class: 'chat-name' }, personOf(item)),
  h('time', {}, shortTime(item.last_message_at)),
  h('span', { class: 'chat-preview' }, last ? `${from}${last.body}` : 'No messages yet'),
  h('span', { class: 'chat-marks' },
    item.status === 'pending_human' ? h('span', { class: 'mark mark-waiting' }, 'Waiting')
      : item.status === 'closed' ? h('span', { class: 'mark' }, 'Closed') : null,
    unread ? h('span', { class: 'dot' }, h('span', { class: 'visually-hidden' }, `${item.unread_admin} `
      + `unread`)) : null)));
}

/** @param {import('../../admin.js').ViewContext} ctx @returns {import('../../admin.js').View} */
export function inboxView(ctx) {
  const { signal } = ctx;
  let openId = ctx.id;
  let limit = STEP;
  let run = 0;
  let shown = '';
  const rows = h('ul', { class: 'chat-rows' });
  const foot = h('div', { class: 'chat-foot' });
  const pane = h('section', { class: 'chat-pane', 'aria-label': 'Conversation' });
  const connection = h('p', { class: 'connection', role: 'status' });

  const load = async () => {
    const mine = ++run;
    try {
      const data = await get(withQuery('conversations', { ...filter, limit }), { signal });
      if (mine !== run) return;
      const key = JSON.stringify([data, openId]);
      if (key === shown) return;
      shown = key;
      const focused = /** @type {HTMLElement | null} */ (document.activeElement)?.closest('.chat-row');
      const focusedId = /** @type {HTMLElement | null} */ (focused)?.dataset.id;
      const top = rows.parentElement?.scrollTop ?? 0;
      fill(rows, data.items.map((/** @type {any} */ item) => row(item, openId)));
      if (rows.parentElement) rows.parentElement.scrollTop = top;
      if (focusedId) {
        /** @type {any} */ (rows.querySelector(`[data-id="${focusedId}"]`))?.focus({ preventScroll: true });
      }
      const searching = Object.values(filter).some(Boolean);
      fill(foot, data.items.length === 0 ? (searching ? empty('Nothing matches', 'Try another search or filter.')
        : empty('No conversations yet', 'Chats from your website and WhatsApp appear here as they happen.'))
        : data.total > data.items.length ? (limit < MOST ? button('Show more', {
          small: true, onClick: () => {
            limit = Math.min(MOST, limit + STEP);
            void load();
          },
        }) : h('p', { class: 'muted' }, 'Use the search to find older conversations.')) : null);
    } catch (err) {
      if (shown === '') report(err);
      else if (!isAbort(err)) console.warn(err);
    }
  };
  const reload = debounce(() => void load(), 250, signal);

  /** @type {ReturnType<typeof createThread> | null} */
  let thread = null;
  /** @param {number | null} id @param {boolean} focus */
  const show = (id, focus) => {
    openId = id;
    thread?.close();
    thread = null;
    el.classList.toggle('has-open', id !== null);
    for (const link of rows.querySelectorAll('.chat-row')) {
      if (/** @type {HTMLElement} */ (link).dataset.id === String(id)) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
    if (id === null) {
      fill(pane, h('div', { class: 'pane-empty' }, empty('Choose a conversation', 'It opens here, next to the list.')));
      if (focus) heading.focus();
      return;
    }
    thread = createThread({
      id, focus,
      onChange: () => {
        reload();
        void ctx.refreshOverview().catch(() => {});
      },
    });
    fill(pane, thread.el);
  };

  /** @param {'status' | 'channel'} name @param {string} label @param {[string, string][]} options */
  const select = (name, label, options) => {
    const element = h('select', {
      'aria-label': label, value: filter[name],
      on: { change: () => {
        filter[name] = element.value;
        limit = STEP;
        void load();
      } },
    }, options.map(([value, text]) => h('option', { value }, text)));
    return element;
  };
  const search = h('input', {
    type: 'search', value: filter.q, placeholder: 'Search names and messages', 'aria-label': 'Search names and '
      + 'messages',
    on: { input: debounce(() => {
      filter.q = search.value.trim();
      limit = STEP;
      void load();
    }, 250, signal) },
  });
  const heading = h('h1', { tabindex: '-1' }, 'Inbox');
  const el = h('div', { class: 'inbox' },
    h('section', { class: 'chat-list', 'aria-label': 'Conversations' },
      h('div', { class: 'chat-tools' },
        h('div', { class: 'chat-title' }, heading, connection),
        h('div', { class: 'search' }, icon('search'), search),
        h('div', { class: 'chat-filters' },
          select('status', 'Status', [['', 'All chats'], ...Object.entries(LABELS.conversation)]),
          select('channel', 'Channel', [['', 'All channels'], ['web', 'Website'], ['whatsapp', 'WhatsApp']]))),
      h('div', { class: 'chat-scroll' }, rows, foot)),
    pane);

  live.on((type, data) => {
    if (type === 'connection') {
      connection.textContent = data.live ? '' : 'Reconnecting … checking every 5 seconds';
      return;
    }
    if (type === 'poll' || type.startsWith('chat.') || type === 'wa.inbound') reload();
    // Delivery reports carry only the id of the WhatsApp message, so the open thread looks for itself.
    if (type === 'poll' || type === 'wa.status' || data.conversationId === openId) thread?.refresh();
  }, signal);
  signal.addEventListener('abort', () => thread?.close());

  void load();
  show(openId, false);
  return {
    title: 'Inbox',
    el,
    update(id) {
      if (id !== openId) show(id, true);
    },
  };
}
