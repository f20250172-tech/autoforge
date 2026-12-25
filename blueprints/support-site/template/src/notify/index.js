// @ts-check
/**
 * Turns bus events into WhatsApp messages and e-mails for the owner and for customers (SPEC §7).
 *
 * Nothing here may disturb the request that caused an event: messages are only queued, and every problem ends in the
 * log. What was announced already is remembered in the settings table (`internal.notify.*`), without personal data,
 * so that a repeated event or a restart never produces the same message twice.
 */
import { errorMessage, isPlainObject, newId, sha256, validationError } from '../util.js';
import { createDigest, DIGEST_CHECK_MS } from './digest.js';
import { executeOwnerCommand, parseOwnerCommand } from './owner-commands.js';
import { renderCustomer, renderOwner, renderSubject } from './templates.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {{ type: 'order' | 'interest' | 'conversation', id: number }} Related */

/**
 * @typedef {object} NotifyService
 * @property {() => Promise<Record<string, any>>} sendTest   queue a test message for the owner; rejects with a
 *   validation error when no owner number is configured
 * @property {(eventType: string, payload?: unknown) => { owner?: string, customer?: string }} preview
 * @property {(message: { text: string, reply?: (text: string) => unknown }) => Promise<string>} handleOwnerCommand
 *   carries out a command and resolves to the answer, which is also passed to `reply` when given; never rejects
 * @property {(customerId: number, scrub: (text: string) => string) => void} forgetCustomer
 *   for `customers.anonymize`: remove a person from the e-mails that are still waiting
 */

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** One reminder about a waiting visitor per conversation in this time. */
export const REMINDER_INTERVAL_MS = 10 * MINUTE_MS;

/** No reminder about a message right after an alert about the same conversation. */
const REMINDER_GRACE_MS = 30 * 1000;

/** A second hand-off within this time is the same one; later the visitor asked again after the bot had taken over. */
const SAME_HANDOFF_MS = MINUTE_MS;

export const VISITOR_ALERTS_PER_DAY = 30;

/** More alerts about chats than this within the window pause them: a bot opening chat after chat must not become a
 * message storm on the owner's phone, nor use up the month's free WhatsApp messages in an hour. */
export const CHAT_ALERTS_PER_WINDOW = 12;
export const CHAT_ALERT_WINDOW_MS = 10 * MINUTE_MS;
export const CHAT_ALERT_PAUSE_MS = 30 * MINUTE_MS;

/** Ceiling for all alerts to the owner in 24 hours, whatever they are about. */
export const OWNER_ALERTS_PER_DAY = 200;

const SENT_KEY = 'internal.notify.sent';
const VISITORS_KEY = 'internal.notify.visitors';
const FLOOD_KEY = 'internal.notify.flood';
const CHAT_ALERTS = new Set(['chat.started', 'chat.handoff', 'chat.message']);
const EMAILS_KEY = 'internal.notify.emails';
const MAX_REMEMBERED = 500;

const EMAIL_CHECK_MS = 30 * 1000;
const EMAIL_DELAYS_MS = [MINUTE_MS, 10 * MINUTE_MS];
export const EMAIL_ATTEMPTS = EMAIL_DELAYS_MS.length + 1;
const MAX_QUEUED_EMAILS = 200;

/** Like in the WhatsApp outbox: "your order is ready" must not arrive days late. */
const EMAIL_EXPIRE_MS = DAY_MS;

/* ------------------------------------------------------------------------------------ what was sent */

/**
 * @typedef {{ hash: string, at: number, waId: number | null }} SentEntry
 * @typedef {(entry: SentEntry, hash: string, now: number) => boolean} SameEvent
 */

/** @type {SameEvent} The event happens once in the life of its record. */
const once = () => true;

/** @param {number} ms @returns {SameEvent} */
const within = (ms) => (entry, _hash, now) => now >= entry.at && now - entry.at < ms;

/** @type {SameEvent} Going back to an earlier stage is news again; repeating the last announcement is not. */
const unchanged = (entry, hash) => entry.hash === hash;

/** The latest message per recipient, event type and record. @param {App} app */
function createLedger({ db, settings, clock }) {
  /** @type {Map<string, SentEntry> | null} */
  let entries = null;
  const load = () => {
    if (entries) return entries;
    const saved = settings.get(SENT_KEY, []);
    entries = new Map(Array.isArray(saved)
      ? saved.filter((item) => Array.isArray(item) && isPlainObject(item[1])) : []);
    return entries;
  };
  return {
    /** @param {string} key @returns {SentEntry | undefined} */
    get: (key) => load().get(key),
    /** @param {string} key @param {string} text @param {SameEvent} isSame */
    has(key, text, isSame) {
      const entry = load().get(key);
      if (!entry || !isSame(entry, sha256(text), clock.now())) return false;
      // A message that could not be delivered does not stand in the way of another attempt.
      return entry.waId === null
        || db.get('SELECT status FROM wa_messages WHERE id = ?', entry.waId)?.status !== 'failed';
    },
    /** @param {string} key @param {string} text @param {number | null} [waId] */
    add(key, text, waId = null) {
      const all = load();
      all.delete(key); // moves it to the end: the map is ordered by age
      all.set(key, { hash: sha256(text), at: clock.now(), waId });
      for (const oldest of all.keys()) {
        if (all.size <= MAX_REMEMBERED) break;
        all.delete(oldest);
      }
      settings.set(SENT_KEY, [...all]);
    },
  };
}

/* ------------------------------------------------------------------------------------------- e-mail */

/**
 * @typedef {{ id: string, to: string, customerId: number | null, subject: string, text: string, attempts: number,
 *   createdAt: number, nextAt: number }} QueuedEmail
 */

/** Waiting e-mails, kept in the settings table so that they survive a restart. @param {App} app */
function createEmailQueue(app) {
  const { settings, clock, log } = app;
  /** @returns {QueuedEmail[]} */
  const read = () => {
    const saved = settings.get(EMAILS_KEY, []);
    return Array.isArray(saved) ? saved.filter((item) => isPlainObject(item) && typeof item.id === 'string') : [];
  };
  /** @param {QueuedEmail[]} queue */
  const write = (queue) => settings.set(EMAILS_KEY, queue.length > 0 ? queue : null);
  /**
   * Always changes what is stored now: an e-mail may be removed or cleaned (`forgetCustomer`) while one is being sent.
   * @param {string} id @param {Partial<QueuedEmail> | null} patch  null removes the e-mail
   */
  const change = (id, patch) => write(read().flatMap((item) => (
    item.id !== id ? item : patch === null ? [] : { ...item, ...patch })));

  /** Current address; null when the person may no longer be written to. @param {QueuedEmail} item */
  const addressOf = (item) => {
    const customer = item.customerId === null ? null : app.services.customers?.get(item.customerId);
    return customer ? customer.email : item.to;
  };

  return {
    /** @param {{ to: string, customerId?: number | null, subject: string, text: string }} email */
    add({ to, customerId = null, subject, text }) {
      const now = clock.now();
      const queue = [...read(), {
        id: newId(), to, customerId, subject, text, attempts: 0, createdAt: now, nextAt: now,
      }];
      const dropped = queue.splice(0, Math.max(0, queue.length - MAX_QUEUED_EMAILS));
      if (dropped.length > 0) log.warn(`Too many e-mails are waiting; ${dropped.length} of them were dropped`);
      write(queue);
      void app.jobs.runNow('notify.emails');
    },

    /**
     * A customer was anonymised: drop what was meant for them and clean the rest.
     * @param {number} customerId @param {(text: string) => string} scrub
     */
    forgetCustomer(customerId, scrub) {
      const queue = read();
      if (queue.length === 0) return;
      write(queue.filter((item) => item.customerId !== customerId)
        .map((item) => {
          // Together, because only the text may show whom the name in the subject belongs to.
          const [subject, ...text] = scrub(`${item.subject}\n${item.text}`).split('\n');
          return { ...item, subject, text: text.join('\n') };
        }));
    },

    /**
     * Send what is due.
     * @param {{ signal: AbortSignal }} context @returns {Promise<{ sent: number, failed: number }>}
     */
    async process({ signal }) {
      let sent = 0;
      let failed = 0;
      const now = clock.now();
      const waiting = read();
      const fresh = waiting.filter(({ createdAt }) => now - createdAt < EMAIL_EXPIRE_MS);
      if (fresh.length < waiting.length) {
        log.warn(`${waiting.length - fresh.length} e-mail(s) could not be sent within a day and were dropped`);
        write(fresh);
      }
      const { email } = app.services;
      if (fresh.length === 0 || !email?.enabled()) return { sent, failed };
      const longest = EMAIL_DELAYS_MS[EMAIL_DELAYS_MS.length - 1];
      // A time further away than any pause means that the clock was set back.
      const due = fresh.filter(({ nextAt }) => nextAt <= now || nextAt > now + longest);
      for (const { id } of due) {
        if (signal.aborted) break;
        const item = read().find((queued) => queued.id === id);
        if (!item) continue;
        const to = addressOf(item);
        if (!to) {
          change(id, null);
          continue;
        }
        const attempts = item.attempts + 1;
        const nextAt = clock.now() + (EMAIL_DELAYS_MS[attempts - 1] ?? longest);
        // Counted before sending, so that an e-mail which crashes the process is not tried forever.
        change(id, { attempts, nextAt });
        try {
          await email.send({ to, subject: item.subject, text: item.text, signal });
          if (!app.db.isOpen) break;
          change(id, null);
          sent++;
        } catch (err) {
          if (!app.db.isOpen) break;
          if (signal.aborted) {
            // Interrupted by the shutdown, not by a problem.
            change(id, { attempts: item.attempts, nextAt: item.nextAt });
            break;
          }
          failed++;
          const final = /** @type {{ permanent?: boolean } | null} */ (err)?.permanent === true || attempts >= EMAIL_ATTEMPTS;
          if (final) change(id, null);
          const next = final ? 'and was given up' : 'and will be tried again';
          log[final ? 'error' : 'warn'](`An e-mail could not be sent ${next}: ${errorMessage(err)}`, { attempts });
        }
      }
      return { sent, failed };
    },
  };
}

/* ------------------------------------------------------------------------------------ visitor alerts */

/** At most one alert per minute and VISITOR_ALERTS_PER_DAY in 24 hours; counts the others. @param {App} app */
function createVisitorLimit({ settings, clock }) {
  const read = () => {
    const now = clock.now();
    const saved = settings.get(VISITORS_KEY, null);
    /** @type {number[]} */
    const times = Array.isArray(saved?.times)
      ? saved.times.filter((/** @type {any} */ t) => typeof t === 'number' && t <= now && t > now - DAY_MS) : [];
    return { times, overflow: Number.isInteger(saved?.overflow) ? Number(saved.overflow) : 0 };
  };
  return {
    mayAlert() {
      const { times } = read();
      return times.length < VISITOR_ALERTS_PER_DAY && clock.now() - (times.at(-1) ?? -Infinity) >= MINUTE_MS;
    },
    countAlert() {
      const { times, overflow } = read();
      settings.set(VISITORS_KEY, { times: [...times, clock.now()], overflow });
    },
    countOverflow() {
      const { times, overflow } = read();
      settings.set(VISITORS_KEY, { times, overflow: overflow + 1 });
    },
    overflow: () => read().overflow,
    clearOverflow() {
      settings.set(VISITORS_KEY, { times: read().times, overflow: 0 });
    },
  };
}

/* --------------------------------------------------------------------------------------- flood guard */

/**
 * Decides whether one more alert may go to the owner. Counts survive a restart (settings table) and hold no personal
 * data, only times.
 * @param {App} app
 */
function createFloodGuard({ settings, clock }) {
  const read = () => {
    const now = clock.now();
    const saved = settings.get(FLOOD_KEY, null);
    /** @param {unknown} value @param {number} span @returns {number[]} */
    const recent = (value, span) => (Array.isArray(value)
      ? value.filter((t) => typeof t === 'number' && t <= now && t > now - span) : []);
    return {
      now,
      chat: recent(saved?.chat, CHAT_ALERT_WINDOW_MS),
      all: recent(saved?.all, DAY_MS),
      chatPausedUntil: Number.isFinite(saved?.chatPausedUntil) ? Number(saved.chatPausedUntil) : 0,
      dayNoticeAt: Number.isFinite(saved?.dayNoticeAt) ? Number(saved.dayNoticeAt) : 0,
    };
  };
  /** @param {ReturnType<typeof read>} state */
  const write = ({ chat, all, chatPausedUntil, dayNoticeAt }) => {
    settings.set(FLOOD_KEY, { chat, all, chatPausedUntil, dayNoticeAt });
  };
  return {
    /**
     * @param {string} type event type of the alert
     * @returns {'send' | 'skip' | 'chat-paused' | 'day-limit'} the last two: say so once, then stay quiet
     */
    check(type) {
      const state = read();
      if (state.all.length >= OWNER_ALERTS_PER_DAY) {
        if (state.now - state.dayNoticeAt < DAY_MS) return 'skip';
        write({ ...state, dayNoticeAt: state.now });
        return 'day-limit';
      }
      if (!CHAT_ALERTS.has(type)) return 'send';
      if (state.now < state.chatPausedUntil) return 'skip';
      if (state.chat.length >= CHAT_ALERTS_PER_WINDOW) {
        write({ ...state, chatPausedUntil: state.now + CHAT_ALERT_PAUSE_MS });
        return 'chat-paused';
      }
      return 'send';
    },
    /** @param {string} type */
    count(type) {
      const state = read();
      write({ ...state, all: [...state.all, state.now], chat: CHAT_ALERTS.has(type) ? [...state.chat, state.now] : state.chat });
    },
  };
}

/* ------------------------------------------------------------------------------------------ service */

/**
 * Attaches `app.services.notify`, listens to the bus and registers the jobs `notify.digest` and `notify.emails`.
 * @param {App} app
 */
export function install(app) {
  const { bus, jobs, log, settings } = app;
  const ledger = createLedger(app);
  const emails = createEmailQueue(app);
  const visitors = createVisitorLimit(app);
  const flood = createFloodGuard(app);

  const context = () => ({ config: app.config, publicUrl: app.publicUrl });
  const switches = () => settings.effective('notifications');
  const ownerNumber = () => settings.effective('whatsapp').ownerNumber;
  const ownerEmail = () => (app.services.email?.enabled() ? settings.effective('email').ownerEmail : '');

  /**
   * Hand a message to one channel, unless the same event was announced there already.
   * @param {string | null} key   identity of the event for this recipient; null = no check
   * @param {string} text @param {SameEvent} isSame
   * @param {() => { id?: number } | void} send
   * @returns {boolean} whether the channel accepted it
   */
  const deliver = (key, text, isSame, send) => {
    try {
      if (key !== null && ledger.has(key, text, isSame)) return false;
      const id = send()?.id;
      if (key !== null) ledger.add(key, text, typeof id === 'number' ? id : null);
      return true;
    } catch (err) {
      log.warn(`A notification could not be queued: ${errorMessage(err)}`, { key, err });
      return false;
    }
  };

  /**
   * @param {{ text: string, subject: string, key?: string, isSame?: SameEvent, related?: Related }} message
   * @returns {boolean} whether any channel accepted it
   */
  const sendOwner = ({ text, subject, key, isSame = once, related }) => {
    const to = ownerNumber();
    const byWhatsapp = to !== '' && deliver(key ? `wa:owner:${key}` : null, text, isSame, () => (
      app.services.whatsapp.enqueue({ to, text, purpose: 'owner_alert', ...(related ? { related } : {}) })));
    const address = ownerEmail();
    const byEmail = address !== '' && deliver(key ? `mail:owner:${key}` : null, text, isSame, () => (
      emails.add({ to: address, subject, text })));
    return byWhatsapp || byEmail;
  };

  /**
   * @param {string} type @param {any} payload @param {number | string} id @param {SameEvent} isSame
   * @param {Related} [related]
   */
  const alertOwner = (type, payload, id, isSame, related) => {
    const text = renderOwner(type, payload, context());
    if (!text) return false;
    const verdict = flood.check(type);
    if (verdict === 'skip') return false;
    if (verdict !== 'send') {
      const inbox = `${app.publicUrl}/admin/#/inbox`;
      const minutes = Math.round(CHAT_ALERT_PAUSE_MS / MINUTE_MS);
      sendOwner(verdict === 'chat-paused' ? {
        subject: 'Alerts about chats are paused',
        text: `Many chats need attention at once (more than ${CHAT_ALERTS_PER_WINDOW} alerts in `
          + `${Math.round(CHAT_ALERT_WINDOW_MS / MINUTE_MS)} minutes). To keep your phone usable, alerts about chats `
          + `are paused for ${minutes} minutes. Nothing is lost: ${inbox}`,
      } : {
        subject: 'Alerts are paused for today',
        text: `More than ${OWNER_ALERTS_PER_DAY} alerts were sent in 24 hours, so further ones are held back for now. `
          + `Nothing is lost: ${inbox}`,
      });
      log.warn(`Owner alerts held back (${verdict})`, { type });
      return false;
    }
    const subject = renderSubject('owner', type, payload, context());
    const accepted = sendOwner({ text, subject, key: `${type}:${id}`, isSame, related });
    if (accepted) flood.count(type);
    return accepted;
  };

  /** @param {string} type @param {any} payload @param {SameEvent} isSame @param {Related} related */
  const tellCustomer = (type, payload, isSame, related) => {
    const { customer } = payload;
    if (!customer || customer.anonymized_at) return;
    const text = renderCustomer(type, payload, context());
    if (!text) return;
    const key = `customer:${type}:${related.id}`;
    if (customer.wa_opt_in && (customer.phone || customer.wa_user_id)) {
      const recipient = customer.phone ? { to: customer.phone } : { userId: customer.wa_user_id };
      deliver(`wa:${key}`, text, isSame, () => (
        app.services.whatsapp.enqueue({ ...recipient, text, purpose: 'customer_update', related })));
    }
    if (customer.email && app.services.email?.enabled()) {
      deliver(`mail:${key}`, text, isSame, () => emails.add({
        to: customer.email, customerId: customer.id, text, subject: renderSubject('customer', type, payload, context()),
      }));
    }
  };

  /** Chat events carry only the conversation; the owner wants to know whose it is. @param {any} payload */
  const withCustomer = (payload) => {
    const id = payload.conversation.customer_id;
    return id ? { ...payload, customer: app.services.customers?.get(id) } : payload;
  };

  /**
   * The record a message is about; events are remembered by it, so it must exist.
   * @param {Related['type']} type @param {any} row @returns {Related}
   */
  const about = (type, row) => {
    if (!Number.isSafeInteger(row?.id)) throw new TypeError(`The event has no ${type}`);
    return { type, id: row.id };
  };

  /** Whether the owner was told about this conversation only a moment ago. @param {number} id */
  const justAlerted = (id) => ['chat.started', 'chat.handoff'].some((type) => ['wa', 'mail'].some((channel) => {
    const entry = ledger.get(`${channel}:owner:${type}:${id}`);
    return entry !== undefined && within(REMINDER_GRACE_MS)(entry, '', app.clock.now());
  }));

  // The bus logs what a listener throws and keeps it away from the emitter.
  bus.on('visitor.new', (payload) => {
    if (switches().owner.newVisitor !== 'instant' || (!ownerNumber() && !ownerEmail())) return;
    const { id } = payload.visitor;
    const counted = `overflow:${id}`;
    if (ledger.get(counted)) return;
    if (visitors.mayAlert()) {
      if (alertOwner('visitor.new', payload, id, once)) visitors.countAlert();
    } else if (!ledger.get(`wa:owner:visitor.new:${id}`) && !ledger.get(`mail:owner:visitor.new:${id}`)) {
      visitors.countOverflow();
      ledger.add(counted, '');
    }
  });

  bus.on('chat.started', (payload) => {
    if (!switches().owner.chatStarted) return;
    const related = about('conversation', payload.conversation);
    alertOwner('chat.started', withCustomer(payload), related.id, once, related);
  });

  bus.on('chat.handoff', (payload) => {
    if (!switches().owner.handoff) return;
    const related = about('conversation', payload.conversation);
    alertOwner('chat.handoff', withCustomer(payload), related.id, within(SAME_HANDOFF_MS), related);
  });

  // Nobody answers automatically in human mode, so the owner has to hear about it (SPEC §6 stage 2).
  bus.on('chat.message', (payload) => {
    const { conversation, message } = payload;
    if (conversation.mode !== 'human' || message.direction !== 'in' || !switches().owner.handoff) return;
    const related = about('conversation', conversation);
    if (justAlerted(related.id)) return;
    alertOwner('chat.message', withCustomer(payload), related.id, within(REMINDER_INTERVAL_MS), related);
  });

  bus.on('interest.created', (payload) => {
    const { kind, source_channel: channel } = payload.interest;
    // The form creates the order right after the interest, and the messages about the order say it all (SPEC §14). A
    // chat only notes the wish; without this message nobody would hear about it.
    if (kind === 'order' && channel !== 'web_chat' && channel !== 'whatsapp') return;
    const { owner, customer } = switches();
    const related = about('interest', payload.interest);
    if (owner.interest) alertOwner('interest.created', payload, related.id, once, related);
    if (customer.interestConfirmation) tellCustomer('interest.created', payload, once, related);
  });

  bus.on('order.created', (payload) => {
    const { owner, customer } = switches();
    const related = about('order', payload.order);
    if (owner.order) alertOwner('order.created', payload, related.id, once, related);
    if (customer.orderUpdates) tellCustomer('order.created', payload, once, related);
  });

  bus.on('order.status', (payload) => {
    if (!switches().customer.orderUpdates || payload.notifyCustomer === false) return;
    tellCustomer('order.status', payload, unchanged, about('order', payload.order));
  });

  const digest = createDigest(app, {
    sendOwner: (text, subject) => sendOwner({ text, subject }),
    overflow: visitors.overflow,
    clearOverflow: visitors.clearOverflow,
  });
  digest.begin();
  jobs.every('notify.digest', DIGEST_CHECK_MS, () => digest.run());
  jobs.every('notify.emails', EMAIL_CHECK_MS, (job) => emails.process(job));

  /** @type {NotifyService} */
  const service = {
    forgetCustomer: emails.forgetCustomer,

    async sendTest() {
      const to = ownerNumber();
      if (!to) throw validationError({ ownerNumber: 'Enter your WhatsApp number first.' }, 'No owner number is set.');
      return app.services.whatsapp.enqueue({
        to,
        text: `This is a test message from ${app.config.business.name}. Alerts will arrive in this chat.`,
        purpose: 'test',
      });
    },

    preview(eventType, payload = {}) {
      const owner = renderOwner(eventType, payload, context());
      const customer = renderCustomer(eventType, payload, context());
      return { ...(owner ? { owner } : {}), ...(customer ? { customer } : {}) };
    },

    async handleOwnerCommand({ text, reply }) {
      const answer = await executeOwnerCommand(app, parseOwnerCommand(text));
      try {
        await reply?.(answer);
      } catch (err) {
        log.error(`The answer to an owner command could not be sent: ${errorMessage(err)}`, { err });
      }
      return answer;
    },
  };
  app.services.notify = service;
}
