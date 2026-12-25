/**
 * Support chat (SPEC §10). Builds its own elements inside <div id="support-chat"> and talks to /api/chat.
 *
 * New messages arrive in up to three ways: in the answer to an own message, through the event stream and by asking
 * regularly. The stream alone is not enough: some free tunnels accept it and then hold every event back without any
 * error. So a stream counts as working only once it has delivered something, and is given up as soon as a message
 * turns up elsewhere first. Messages are recognised by their id, whichever way they come.
 *
 * Text of messages is only ever inserted as text nodes, never as HTML.
 */
(() => {
  'use strict';

  /** The visit of this page view, shared by the scripts of the page. */
  const shared = /** @type {Window & { siteVisit?: Promise<any> }} */ (window);

  const root = document.getElementById('support-chat');
  if (!root) return;

  const MAX_TEXT = 2000;
  const COUNTER_FROM = 1800;
  const TEASER_DELAY_MS = 3000;
  const POLL_MS = 4000;
  /** Slow questions beside an open stream, before and after it has delivered its first event. */
  const CHECK_UNPROVEN_MS = 15_000;
  const CHECK_PROVEN_MS = 60_000;
  const HIDDEN_POLL_MS = 60_000;
  const STREAM_OPEN_TIMEOUT_MS = 8000;
  /** The server greets every stream with an event at once. One that stays silent this long after it opened is held back. */
  const STREAM_PROOF_MS = 5000;
  const SEND_TIMEOUT_MS = 45_000;
  const OUTBOX_MAX_AGE_MS = 10 * 60 * 1000;
  const STORE_KEY = 'support-chat';

  const assistant = root.dataset.assistant || 'Assistant';
  const business = root.dataset.business || 'Our team';
  const greeting = root.dataset.greeting || '';
  const quickReplies = readList(root.dataset.replies);
  const sheet = matchMedia('(max-width: 540px), (max-height: 480px)');
  const touch = matchMedia('(pointer: coarse)');

  /** @param {string | undefined} json @returns {string[]} */
  function readList(json) {
    try {
      const list = JSON.parse(json || '[]');
      return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  /* ------------------------------------------------------------------------- memory of this browser tab */

  /**
   * `started`: the chat was opened in this tab; `lastSeen`: id of the newest message the visitor had in view;
   * `outbox`: messages without an answer from the server yet; `pollOnly`: the event stream does not work here.
   * @type {{ open: boolean, draft: string, started: boolean, lastSeen: number, pollOnly: boolean,
   *   teaser: '' | 'due' | 'done', outbox: { clientId: string, text: string, at: number }[] }}
   */
  const store = { open: false, draft: '', started: false, lastSeen: 0, pollOnly: false, teaser: '', outbox: [] };
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || '{}');
    /** @type {any} */
    const target = store;
    for (const key of Object.keys(store)) {
      if (typeof saved[key] === typeof target[key]) target[key] = saved[key];
    }
    if (!Array.isArray(store.outbox)) store.outbox = [];
  } catch { /* Storage is blocked or damaged: the chat works without it. */ }

  function persist() {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(store));
    } catch { /* see above */ }
  }

  /* ------------------------------------------------------------------------------------------ elements */

  /**
   * @param {string} tag @param {Record<string, string | boolean>} [attributes] @param {...(Node | string)} children
   * @returns {any}
   */
  function el(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (value === true) node.setAttribute(name, '');
      else if (value !== false) node.setAttribute(name, value);
    }
    node.append(...children);
    return node;
  }

  /** @param {...string} paths */
  function icon(...paths) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const attributes = { class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
    for (const [name, value] of Object.entries(attributes)) svg.setAttribute(name, value);
    for (const d of paths) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.append(path);
    }
    return svg;
  }
  const CLOSE = 'M6 6l12 12M18 6L6 18';

  const badge = el('span', { class: 'chat-badge', hidden: true, 'aria-hidden': 'true' });
  const launcher = el('button', { class: 'chat-launcher', type: 'button', 'aria-controls': 'chat-panel' },
    el('span', { class: 'chat-launcher-open' },
      icon('M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z')),
    el('span', { class: 'chat-launcher-close' }, icon('M6 9l6 6 6-6')),
    badge);

  const statusLine = el('p', { class: 'chat-status' });
  const closeButton = el('button', { class: 'chat-close', type: 'button', 'aria-label': 'Close chat' }, icon(CLOSE));
  const log = el('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite', 'aria-relevant': 'additions',
    'aria-label': 'Messages' });
  const typingBox = el('div', { class: 'chat-typing', hidden: true, 'aria-hidden': 'true' },
    el('span'), el('span'), el('span'));
  const chips = el('div', { class: 'chat-chips', role: 'group', 'aria-label': 'Suggested questions', hidden: true });
  const scroller = el('div', { class: 'chat-scroll', tabindex: '0', role: 'region', 'aria-label': 'Conversation' },
    log, typingBox, chips);
  const problem = el('p', { class: 'chat-problem', role: 'status', hidden: true });
  const input = /** @type {HTMLTextAreaElement} */ (el('textarea', { id: 'chat-input', rows: '1',
    placeholder: 'Write a message…', 'aria-label': 'Your message', 'aria-describedby': 'chat-counter',
    enterkeyhint: 'send', autocomplete: 'off' }));
  const counter = el('p', { class: 'chat-counter', id: 'chat-counter', role: 'status', hidden: true });
  const sendButton = el('button', { class: 'chat-send', type: 'submit', 'aria-label': 'Send message' },
    icon('M5 12h13M12.5 6l6 6-6 6'));
  const composer = el('form', { class: 'chat-composer' }, input, sendButton);
  const whatsapp = el('a', { class: 'chat-whatsapp', target: '_blank', rel: 'noopener noreferrer', hidden: true },
    'Prefer WhatsApp? Write to us there');
  const panel = el('section', { class: 'chat-panel', id: 'chat-panel', role: 'dialog', tabindex: '-1', hidden: true,
    'aria-label': `Chat with ${business}` },
  el('header', { class: 'chat-head' },
    el('span', { class: 'chat-avatar', 'aria-hidden': 'true' }, [...assistant][0].toLocaleUpperCase()),
    el('div', { class: 'chat-title' }, el('p', { class: 'chat-name' }, assistant), statusLine), closeButton),
  scroller, problem, composer, counter, whatsapp);
  root.append(launcher, panel);

  /* ------------------------------------------------------------------------------------------ messages */

  /**
   * One line of the conversation. `order` decides the place: the id of a stored message, slightly more than the last
   * known id for a message on its way (its answer has a higher id), infinity for one that still waits.
   * @typedef {{ kind: 'message' | 'notice', id: number | null, clientId: string | null, sender: string, text: string,
   *   order: number, seq: number, state: 'sent' | 'queued' | 'sending' | 'failed', node: HTMLElement,
   *   label: HTMLElement | null, note: HTMLElement | null }} Entry
   */

  /** @type {Entry[]} */
  const entries = [];
  /** @type {Set<number>} */
  const known = new Set();
  /** Ids that came through the event stream. @type {Set<number>} */
  const streamed = new Set();
  let maxId = 0;
  let sequence = 0;

  /** @param {string} text @param {HTMLElement} target text with http(s) addresses as links */
  function appendText(text, target) {
    let end = 0;
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
      let address = match[0].replace(/[.,;:!?*_\]}»”’]+$/, '');
      while (address.endsWith(')') && address.split('(').length < address.split(')').length) {
        address = address.slice(0, -1).replace(/[.,;:!?]+$/, '');
      }
      let url;
      try {
        url = new URL(address);
      } catch {
        continue;
      }
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
      target.append(text.slice(end, match.index),
        el('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer' }, address));
      end = match.index + address.length;
    }
    target.append(text.slice(end));
  }

  /** @param {number} at epoch milliseconds */
  function clockTime(at) {
    const date = new Date(at);
    const today = date.toDateString() === new Date().toDateString();
    try {
      return date.toLocaleString(document.documentElement.lang || undefined, today ? { timeStyle: 'short' }
        : { dateStyle: 'medium', timeStyle: 'short' });
    } catch {
      return date.toLocaleString();
    }
  }

  /**
   * @param {{ kind?: 'message' | 'notice', id?: number | null, clientId?: string | null, sender: string, text: string,
   *   at?: number, state?: Entry['state'], order: number }} data
   * @returns {Entry}
   */
  function addEntry(data) {
    const { kind = 'message', id = null, clientId = null, sender, text, at = Date.now(), state = 'sent', order } = data;
    const mine = sender === 'visitor' || sender === 'customer';
    const centred = kind === 'notice' || sender === 'system';
    const bubble = el('div', { class: 'chat-bubble' });
    appendText(text, bubble);
    const node = el('div', { class: centred ? 'chat-notice' : `chat-message ${mine ? 'chat-mine' : 'chat-theirs'}` });
    /** @type {HTMLElement | null} */
    let label = null;
    /** @type {HTMLElement | null} */
    let note = null;
    if (centred) node.append(bubble);
    else {
      label = el('p', { class: 'chat-sender' }, mine ? 'You' : sender === 'admin' ? `${business} team` : assistant);
      note = el('p', { class: 'chat-note' });
      bubble.title = clockTime(at);
      node.append(label, bubble, note);
    }
    /** @type {Entry} */
    const entry = { kind, id, clientId, sender, text, order, seq: ++sequence, state, node, label, note };
    if (id !== null) remember(id);
    entries.push(entry);
    arrange(entry);
    showState(entry);
    return entry;
  }

  /** @param {number} id */
  function remember(id) {
    known.add(id);
    maxId = Math.max(maxId, id);
  }

  /** Put an entry where it belongs. The others are not touched: moved nodes are read out again. @param {Entry} entry */
  function arrange(entry) {
    entries.sort((a, b) => (a.order === b.order ? a.seq - b.seq : a.order - b.order));
    const next = entries[entries.indexOf(entry) + 1]?.node ?? null;
    if (entry.node.parentNode !== log || entry.node.nextSibling !== next) log.insertBefore(entry.node, next);
    let previous = '';
    for (const item of entries) {
      if (item.label) item.label.classList.toggle('sr-only', item.sender === previous || item.sender === 'visitor');
      previous = item.sender;
    }
  }

  /** @param {Entry} entry @param {string} [reason] why it failed */
  function showState(entry, reason = '') {
    const { note, state, node } = entry;
    if (!note) return;
    note.textContent = '';
    node.classList.toggle('chat-failed', state === 'failed');
    node.classList.toggle('chat-pending', state === 'queued' || state === 'sending');
    if (state === 'queued' || state === 'sending') note.textContent = 'Sending…';
    if (state === 'failed') {
      const retry = el('button', { type: 'button', class: 'chat-retry' }, 'Try again');
      retry.addEventListener('click', () => {
        entry.state = 'queued';
        entry.order = Infinity;
        input.focus();
        arrange(entry);
        showState(entry);
        void pump();
      });
      note.append(`${reason || 'Not sent.'} `, retry);
    }
    note.hidden = note.textContent === '';
  }

  /** @param {string} text */
  function notice(text) {
    const last = entries.findLast((entry) => entry.order !== Infinity);
    if (last?.kind === 'notice' && last.text === text) return;
    const stick = nearEnd();
    addEntry({ kind: 'notice', sender: 'notice', text, order: maxId + 0.5 });
    if (stick) scrollToEnd();
  }

  /** @param {Entry} entry @param {number} id */
  function confirmEntry(entry, id) {
    entry.id = id;
    entry.order = id;
    entry.state = 'sent';
    remember(id);
    arrange(entry);
    showState(entry);
    store.outbox = store.outbox.filter((item) => item.clientId !== entry.clientId);
    persist();
  }

  /** @param {any} message as sent by the server @returns {boolean} whether it was new */
  function merge(message) {
    if (!message || typeof message.id !== 'number' || typeof message.body !== 'string') return false;
    if (known.has(message.id)) return false;
    const stick = nearEnd();
    const own = message.client_id ? entries.find((entry) => entry.clientId === message.client_id) : undefined;
    if (own) {
      confirmEntry(own, message.id);
      return false;
    }
    addEntry({ id: message.id, clientId: message.client_id ?? null, sender: message.sender, text: message.body,
      at: message.created_at, order: message.id });
    if (message.direction === 'out') {
      waiting = false;
      setTyping(false);
    }
    if (stick) scrollToEnd();
    return true;
  }

  function nearEnd() {
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
  }

  function scrollToEnd() {
    scroller.scrollTop = scroller.scrollHeight;
  }

  /** Unread badge, quick replies. */
  function refreshView() {
    const visible = store.open && !document.hidden;
    if (visible && maxId > store.lastSeen) {
      store.lastSeen = maxId;
      persist();
    }
    const unread = visible ? 0 : entries.filter(({ id, sender }) => (
      id !== null && id > store.lastSeen && (sender === 'bot' || sender === 'admin'))).length;
    badge.textContent = unread > 9 ? '9+' : String(unread);
    badge.hidden = unread === 0 || store.open;
    launcher.setAttribute('aria-expanded', String(store.open));
    launcher.setAttribute('aria-label', store.open ? 'Close chat'
      : unread === 0 ? 'Open chat' : `Open chat, ${unread} new ${unread === 1 ? 'message' : 'messages'}`);
    chips.hidden = quickReplies.length === 0 || !loaded || entries.some((entry) => entry.sender === 'visitor');
  }

  /* --------------------------------------------------------------------------- typing, mode, problems */

  /** The server is working on an answer to a message of ours. */
  let waiting = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let typingTimer;

  /** @param {boolean} on */
  function setTyping(on) {
    clearTimeout(typingTimer);
    if (typingBox.hidden === !on) return;
    const stick = nearEnd();
    typingBox.hidden = !on;
    // The event that ends it can get lost with the connection.
    if (on) typingTimer = setTimeout(() => setTyping(false), 30_000);
    if (on && stick) scrollToEnd();
  }

  /** @type {{ mode: string, status: string } | null} */
  let current = null;

  /** @param {{ mode?: string, status?: string } | undefined} next */
  function setMode(next) {
    if (typeof next?.mode !== 'string' || typeof next.status !== 'string') return;
    const { mode, status } = next;
    const before = current;
    current = { mode, status };
    statusLine.textContent = mode !== 'human' ? 'Automatic assistant'
      : status === 'pending_human' ? 'Waiting for a team member' : 'You are talking to our team';
    if (mode === 'human') setTyping(false);
    if (!before || (before.mode === mode && before.status === status)) return;
    if (status === 'closed') notice('This chat was closed. You can write again at any time.');
    else if (mode === 'human' && status === 'pending_human') notice('Waiting for a team member');
    else if (mode === 'human' && (before.mode !== 'human' || before.status === 'pending_human')) {
      notice('A team member joined');
    } else if (mode === 'ai' && before.mode === 'human') notice(`${assistant} answers again`);
  }

  /** @param {string} text '' hides the line */
  function setProblem(text) {
    problem.textContent = text;
    problem.hidden = text === '';
  }

  /* ----------------------------------------------------------------------------------------- requests */

  class ChatError extends Error {
    /** @param {string} message @param {number} status @param {number} [retryAfterMs] */
    constructor(message, status, retryAfterMs = 0) {
      super(message);
      this.status = status;
      this.retryAfterMs = retryAfterMs;
    }
  }

  /** @param {string} url @param {unknown} [body] @param {number} [timeoutMs] @returns {Promise<any>} */
  async function request(url, body, timeoutMs = 15_000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...(body === undefined ? {} : {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        }),
        cache: 'no-store',
        signal: controller.signal,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data === null) {
        const error = data?.error;
        const field = Object.values(error?.fields ?? {})[0];
        const text = typeof field === 'string' ? field : error?.message;
        throw new ChatError(typeof text === 'string' ? text : 'The chat is not reachable at the moment.', res.status,
          Number(res.headers.get('retry-after') ?? 0) * 1000);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  let loaded = false;
  /** @type {number | null} */
  let conversationId = null;
  let switches = 0;
  /** @type {Promise<boolean> | null} */
  let loading = null;

  /** @param {any} data answer of GET /api/chat @returns {any[]} messages that were not known */
  function applyHistory(data) {
    const id = data.conversation?.id;
    let messages = Array.isArray(data.messages) ? data.messages : [];
    if (conversationId !== null && id !== conversationId) {
      switches++;
      // The team closed the conversation and a new one was opened: no second greeting in the middle of the chat.
      if (messages.length === 1 && messages[0].direction === 'out') {
        remember(messages[0].id);
        messages = [];
      }
      current = null;
    } else switches = 0;
    conversationId = id;
    const fresh = messages.filter(merge);
    setMode(data.conversation);
    if (typeof data.whatsappLink === 'string' && data.whatsappLink.startsWith('https://wa.me/')) {
      whatsapp.href = data.whatsappLink;
      whatsapp.hidden = false;
    }
    if (switches >= 3) {
      // Every request looks like a new visitor: asking on would create conversations without end.
      stopLive();
      setProblem('Your browser does not keep the cookie of this site, so the chat may lose messages. '
        + 'Please allow cookies or use the form.');
    }
    return fresh;
  }

  /** First load of the conversation. @returns {Promise<boolean>} */
  function load() {
    loading ??= (async () => {
      // The visit creates the visitor; asking before it is finished would create a second one.
      await shared.siteVisit;
      log.setAttribute('aria-busy', 'true');
      try {
        applyHistory(await request('/api/chat'));
        loaded = true;
        // Higher than anything there is: the site was set up again with an empty database.
        store.lastSeen = Math.min(store.lastSeen, maxId);
        setProblem('');
        restoreOutbox();
      } catch (err) {
        loading = null;
        setProblem(err instanceof ChatError ? err.message
          : 'No connection to the chat. We keep trying; you can also use the form on the home page.');
        return false;
      } finally {
        log.removeAttribute('aria-busy');
      }
      refreshView();
      scrollToEnd();
      return true;
    })();
    return loading;
  }

  /* ---------------------------------------------------------------------------------------- receiving */

  /** @type {EventSource | null} */
  let stream = null;
  let streamOpen = false;
  let streamProven = false;
  let failures = 0;
  let pollFailures = 0;
  let live = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let pollTimer;
  /** When the scheduled poll is due (milliseconds since 1970); 0 while none is scheduled. */
  let pollDue = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let streamTimer;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let proofTimer;

  function pollDelay() {
    if (document.hidden) return HIDDEN_POLL_MS;
    if (!streamOpen) return POLL_MS;
    return streamProven ? CHECK_PROVEN_MS : CHECK_UNPROVEN_MS;
  }

  /** @param {number} [delay] */
  function schedulePoll(delay = pollDelay()) {
    clearTimeout(pollTimer);
    pollDue = Date.now() + delay;
    if (live) pollTimer = setTimeout(poll, delay);
  }

  /**
   * Ask soon, but never push back a poll that is already due earlier: a stream that keeps failing calls this often.
   * @param {number} delay
   */
  function pollWithin(delay) {
    if (pollDue === 0 || pollDue - Date.now() > delay) schedulePoll(delay);
  }

  async function poll() {
    if (!live) return;
    if (!loaded) {
      const ok = await load();
      schedulePoll(ok ? undefined : Math.min(30_000, POLL_MS * 2 ** pollFailures++));
      if (ok) {
        pollFailures = 0;
        openStream();
      }
      return;
    }
    let delay;
    try {
      const before = stream;
      const fresh = applyHistory(await request('/api/chat'));
      pollFailures = 0;
      if (switches < 3) setProblem('');
      refreshView();
      const missed = fresh.filter((message) => message.direction === 'out').map((message) => message.id);
      if (missed.length > 0 && before && before === stream && streamOpen) expectInStream(missed);
    } catch (err) {
      pollFailures++;
      if (pollFailures >= 2) setProblem('Connection lost. Trying to reconnect…');
      delay = Math.max(err instanceof ChatError ? err.retryAfterMs : 0, Math.min(30_000, POLL_MS * 2 ** pollFailures));
    }
    schedulePoll(delay);
  }

  /** The stream had its chance to bring these messages; if it does not, it never will. @param {number[]} ids */
  function expectInStream(ids) {
    const watched = stream;
    setTimeout(() => {
      if (!watched || watched !== stream || ids.every((id) => streamed.has(id))) return;
      closeStream();
      store.pollOnly = true;
      persist();
      schedulePoll();
    }, 1500);
  }

  function closeStream() {
    clearTimeout(streamTimer);
    clearTimeout(proofTimer);
    stream?.close();
    stream = null;
    streamOpen = false;
    streamProven = false;
  }

  function streamFailed() {
    closeStream();
    failures++;
    if (!live) return;
    // The first interruption is usually the network taking a breath; from the second on messages come by polling.
    if (failures >= 2) pollWithin(failures === 2 ? 0 : POLL_MS);
    const delay = Math.min(60_000, 1000 * 2 ** (failures - 1));
    streamTimer = setTimeout(openStream, delay * (0.8 + Math.random() * 0.4));
  }

  function openStream() {
    if (!live || stream || store.pollOnly || document.hidden || typeof EventSource !== 'function') return;
    const source = new EventSource('/api/chat/stream');
    stream = source;
    streamTimer = setTimeout(streamFailed, STREAM_OPEN_TIMEOUT_MS);
    /** @param {string} type @param {(data: any) => void} handle */
    const on = (type, handle) => source.addEventListener(type, (event) => {
      if (source !== stream) return;
      let data;
      try {
        data = JSON.parse(/** @type {MessageEvent} */ (event).data);
      } catch {
        return;
      }
      streamProven = true;
      failures = 0;
      handle(data);
    });
    source.addEventListener('open', () => {
      if (source !== stream) return;
      clearTimeout(streamTimer);
      streamOpen = true;
      // An open stream that brings nothing, not even the greeting of the server, will not bring messages either
      // (a proxy or tunnel holds its events back): from then on messages come by asking.
      clearTimeout(proofTimer);
      proofTimer = setTimeout(() => {
        if (source !== stream || streamProven) return;
        closeStream();
        store.pollOnly = true;
        persist();
        schedulePoll(0);
      }, STREAM_PROOF_MS);
      // A connection that lasts is a good one; one that breaks at once again must not reset the back-off.
      streamTimer = setTimeout(() => { failures = 0; }, 10_000);
      schedulePoll(0); // what was said while there was no stream
    });
    source.addEventListener('error', () => {
      if (source === stream) streamFailed();
    });
    on('message', (message) => {
      streamed.add(message?.id);
      merge(message);
      refreshView();
    });
    on('ready', () => {}); // the greeting: it proves the stream, see `on`
    on('typing', (data) => setTyping(data?.active === true && current?.mode !== 'human'));
    on('mode', setMode);
  }

  function startLive() {
    if (live) return;
    live = true;
    void load().then((ok) => {
      if (!live) return;
      schedulePoll(ok ? undefined : POLL_MS);
      if (ok) openStream();
    });
  }

  function stopLive() {
    live = false;
    clearTimeout(pollTimer);
    closeStream();
  }

  document.addEventListener('visibilitychange', () => {
    if (!live) return;
    if (document.hidden) {
      // Browsers allow only six connections per site; tabs in the background must not use them up.
      closeStream();
      schedulePoll();
    } else {
      refreshView();
      schedulePoll(0);
      openStream();
    }
  });
  addEventListener('online', () => {
    if (!live) return;
    failures = 0;
    schedulePoll(0);
    openStream();
  });
  addEventListener('pagehide', stopLive);
  addEventListener('pageshow', (event) => {
    if (event.persisted && store.started) startLive();
  });

  /* ------------------------------------------------------------------------------------------ sending */

  /** `crypto.randomUUID` exists only on https, and this site also runs at http://192.168.… */
  function newClientId() {
    return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  /** @param {string} raw */
  function send(raw) {
    const text = raw.trim();
    if (text === '' || [...text].length > MAX_TEXT) return false;
    const clientId = newClientId();
    store.outbox.push({ clientId, text, at: Date.now() });
    persist();
    addEntry({ sender: 'visitor', clientId, text, state: 'queued', order: Infinity });
    refreshView();
    scrollToEnd();
    void pump();
    return true;
  }

  /** Messages from the page before this one that the server may not have received. */
  function restoreOutbox() {
    for (const { clientId, text, at } of [...store.outbox]) {
      if (typeof clientId !== 'string' || typeof text !== 'string'
        || entries.some((entry) => entry.clientId === clientId && entry.id !== null)) {
        store.outbox = store.outbox.filter((item) => item.clientId !== clientId);
        continue;
      }
      if (entries.some((entry) => entry.clientId === clientId)) continue;
      const recent = Date.now() - at < OUTBOX_MAX_AGE_MS;
      addEntry({ sender: 'visitor', clientId, text, state: recent ? 'queued' : 'failed', order: Infinity });
    }
    persist();
    void pump();
  }

  let pumping = false;

  /** Send waiting messages one after the other, so that they arrive in the order they were written. */
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      for (;;) {
        if (!entries.some((entry) => entry.state === 'queued')) return;
        await shared.siteVisit;
        await loading; // the first request without a cookie decides who the visitor is
        const entry = entries.find((item) => item.state === 'queued');
        if (entry) await deliver(entry);
      }
    } finally {
      pumping = false;
    }
  }

  /** @param {Entry} entry */
  async function deliver(entry) {
    entry.state = 'sending';
    entry.order = maxId + 0.25;
    arrange(entry);
    waiting = current?.mode !== 'human';
    const typing = setTimeout(() => setTyping(waiting), 500);
    const usedStream = streamOpen ? stream : null;
    try {
      const data = await request('/api/chat/messages', { text: entry.text, clientId: entry.clientId }, SEND_TIMEOUT_MS);
      if (entry.id === null) confirmEntry(entry, data.message.id);
      if (conversationId !== null && data.conversation) conversationId = data.conversation.id;
      const replies = Array.isArray(data.replies) ? data.replies : [];
      const missed = replies.filter(merge);
      setMode(data.conversation);
      setProblem('');
      // The server sends an answer to the stream before it answers this request.
      if (usedStream && usedStream === stream && missed.length > 0) {
        expectInStream(missed.map((/** @type {any} */ reply) => reply.id));
      }
    } catch (err) {
      // It may have been stored although the answer got lost; then polling has confirmed it meanwhile.
      if (entry.id === null) {
        entry.state = 'failed';
        showState(entry, err instanceof ChatError ? err.message : 'Not sent. Please check your connection.');
        if (store.open) scrollToEnd();
        schedulePoll(500);
      }
    } finally {
      clearTimeout(typing);
      waiting = false;
      setTyping(false);
      refreshView();
    }
  }

  /* ----------------------------------------------------------------------------------------- composer */

  function resize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight + 2, 140)}px`;
  }

  function updateComposer() {
    const length = [...input.value.trim()].length;
    counter.hidden = length < COUNTER_FROM;
    counter.textContent = length > MAX_TEXT ? `${length - MAX_TEXT} characters too many`
      : `${length} of ${MAX_TEXT} characters`;
    counter.classList.toggle('chat-counter-over', length > MAX_TEXT);
    sendButton.disabled = length > MAX_TEXT;
    resize();
  }

  input.addEventListener('input', () => {
    store.draft = input.value.slice(0, 10_000);
    persist();
    updateComposer();
  });
  input.addEventListener('keydown', (event) => {
    // While a Japanese or Chinese word is being composed, Enter belongs to the input method.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    composer.requestSubmit(sendButton.disabled ? undefined : sendButton);
  });
  composer.addEventListener('submit', (/** @type {Event} */ event) => {
    event.preventDefault();
    if (!send(input.value)) return;
    input.value = '';
    store.draft = '';
    persist();
    updateComposer();
    input.focus();
  });
  for (const text of quickReplies) {
    const chip = el('button', { type: 'button', class: 'chat-chip' }, text);
    chip.addEventListener('click', () => {
      send(text);
      focusInside();
    });
    chips.append(chip);
  }

  /* ------------------------------------------------------------------------------------- open and close */

  /** On a phone the keyboard would cover the conversation at once. */
  function focusInside() {
    (touch.matches ? panel : input).focus({ preventScroll: true });
  }

  /** On small screens the chat covers the page, so nothing behind it may be reachable. */
  function applyLayout() {
    const covers = store.open && sheet.matches;
    document.documentElement.classList.toggle('chat-covers', covers);
    for (const node of document.body.children) {
      if (node !== root && node.tagName !== 'SCRIPT') node.toggleAttribute('inert', covers);
    }
    launcher.hidden = covers;
    if (covers) panel.setAttribute('aria-modal', 'true');
    else panel.removeAttribute('aria-modal');
    fitViewport();
  }

  /** Keep the text field above the keyboard of a phone: it shrinks only the visual viewport. */
  function fitViewport() {
    const view = window.visualViewport;
    const covers = store.open && sheet.matches && view && view.scale < 1.05;
    panel.style.height = covers ? `${view.height}px` : '';
    panel.style.top = covers ? `${view.offsetTop}px` : '';
  }

  /** @param {{ focus?: boolean }} [options] */
  function open({ focus = true } = {}) {
    hideTeaser(true);
    store.open = true;
    store.started = true;
    persist();
    panel.hidden = false;
    root?.classList.add('chat-open');
    applyLayout();
    updateComposer();
    refreshView();
    scrollToEnd();
    if (focus) focusInside();
    startLive();
  }

  function close() {
    store.open = false;
    persist();
    panel.hidden = true;
    root?.classList.remove('chat-open');
    applyLayout();
    refreshView();
    launcher.focus({ preventScroll: true });
  }

  launcher.addEventListener('click', () => (store.open ? close() : open()));
  closeButton.addEventListener('click', close);
  panel.addEventListener('keydown', (/** @type {KeyboardEvent} */ event) => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.stopPropagation();
      close();
    }
  });
  sheet.addEventListener('change', applyLayout);
  window.visualViewport?.addEventListener('resize', fitViewport);
  window.visualViewport?.addEventListener('scroll', fitViewport);
  for (const button of document.querySelectorAll('[data-open-chat]')) {
    button.removeAttribute('hidden');
    button.addEventListener('click', () => open());
  }

  /* ------------------------------------------------------------------------------------------- teaser */

  /** @type {HTMLElement | null} */
  let teaser = null;

  function showTeaser() {
    if (store.open || store.teaser === 'done' || teaser || greeting === '') return;
    const openIt = el('button', { type: 'button', class: 'chat-teaser-text' },
      el('strong', {}, assistant), el('span', {}, greeting));
    const dismiss = el('button', { type: 'button', class: 'chat-teaser-close', 'aria-label': 'Dismiss message' },
      icon(CLOSE));
    openIt.addEventListener('click', () => open());
    dismiss.addEventListener('click', () => {
      hideTeaser(true);
      launcher.focus({ preventScroll: true });
    });
    teaser = el('div', { class: 'chat-teaser', role: 'group', 'aria-label': `Message from ${assistant}` },
      openIt, dismiss);
    root?.insertBefore(/** @type {HTMLElement} */ (teaser), launcher);
  }

  // On a phone it would cover the field the visitor is about to fill in.
  document.addEventListener('focusin', (event) => {
    if (teaser && /** @type {Element} */ (event.target).closest('form')) hideTeaser(true);
  });

  /** @param {boolean} forGood */
  function hideTeaser(forGood) {
    teaser?.remove();
    teaser = null;
    if (forGood && store.teaser !== 'done') {
      store.teaser = 'done';
      persist();
    }
  }

  void Promise.resolve(shared.siteVisit).then((visit) => {
    if (visit?.isNew === true && store.teaser === '') {
      store.teaser = 'due';
      persist();
    }
    // Still due when the visitor went to another page before it appeared.
    if (store.teaser === 'due') setTimeout(showTeaser, TEASER_DELAY_MS);
  });

  /* -------------------------------------------------------------------------------------------- start */

  input.value = store.draft;
  statusLine.textContent = 'Automatic assistant';
  refreshView();
  if (store.open) open({ focus: false });
  else if (store.started) startLive();
})();
