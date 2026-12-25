// @ts-check
/**
 * Turns bus events into WhatsApp messages and e-mails for the owner and for customers (SPEC §7).
 *
 * Nothing here may disturb the request that caused an event: messages are only queued, and every problem ends in the
 * log. What was announced already is remembered in the settings table (`internal.notify.*`), without personal data,
 * so that a repeated event or a restart never produces the same message twice.
 */
import { repeatsStop } from '../chat/limits.js';
import { detectIntent } from '../chat/rules.js';
import { isWaiting } from '../chat/waiting.js';
import { formatCode } from '../orders.js';
import { errorMessage, isPlainObject, newId, sha256, validationError } from '../util.js';
import { BUNDLE_CHECK_MS, createAlertBudgets } from './alerts.js';
import { createConfirmationLimit } from './confirmations.js';
import { createDigest, DIGEST_CHECK_MS } from './digest.js';
import { executeOwnerCommand, parseOwnerCommand } from './owner-commands.js';
import { recipientsOf } from './recipients.js';
import { renderCustomer, renderOwner, renderSubject } from './templates.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {{ type: 'order' | 'interest' | 'conversation', id: number }} Related */

/**
 * @typedef {object} NotifyService
 * @property {() => Promise<Record<string, any>>} sendTest   queue a test message for the owner; rejects with a
 *   validation error when no owner number is configured
 * @property {(eventType: string, payload?: unknown) => { owner?: string, customer?: string }} preview
 * @property {(message: { text: string, reply?: (text: string) => unknown }) => Promise<string>} handleOwnerCommand
 *   carries out a command and resolves to the answer, which is also passed to `reply` when given; never rejects. ''
 *   (and no reply) after too many messages in a row that are no commands
 * @property {() => boolean} mayExplain   whether one more message of the owner that is no command (a picture, a voice
 *   message) may be answered; counts it
 * @property {(orderId: number) => boolean} isConfirmationWaiting   the confirmation of this order had to wait for room
 *   (SPEC §7): the page that shows its code says that the message may arrive later
 * @property {(fromId: number, intoId: number) => void} mergeCustomer
 *   for `customers.merge`: waiting e-mails of the merged record now belong to the remaining one
 * @property {(customerId: number, scrub: (text: string) => string, options?: { addresses?: string[] }) => void}
 *   forgetCustomer   for `customers.anonymize`: remove a person from the e-mails that are still waiting. `addresses`:
 *   e-mail addresses that belonged only to this person; what waits for them goes, whatever record it names
 */

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** One reminder about a waiting visitor per conversation in this time. */
export const REMINDER_INTERVAL_MS = 10 * MINUTE_MS;

/** No reminder about a message right after an alert about the same conversation: it comes when this time is over. */
const REMINDER_GRACE_MS = 30 * 1000;

/** A second hand-off within this time is the same one; later the visitor asked again after the bot had taken over. */
const SAME_HANDOFF_MS = MINUTE_MS;

export const VISITOR_ALERTS_PER_DAY = 30;

/** Answers to what is no command. The owner's phone may have an away message of its own, and each answer to it would
 * bring the next one. */
export const MISUNDERSTOOD_PER_HOUR = 10;
export const MISUNDERSTOOD_PER_DAY = 40;

const SENT_KEY = 'internal.notify.sent';
const VISITORS_KEY = 'internal.notify.visitors';
const LATER_KEY = 'internal.notify.later';
const MISUNDERSTOOD_KEY = 'internal.notify.misunderstood';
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
 * @typedef {{ hash: string, at: number, waId: number | null, notes?: number[] }} SentEntry
 *   `notes`: for updates about an order, the numbers of the order events whose notes are in the message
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
    /** @param {string} key @param {string} text @param {number | null} [waId] @param {number[]} [notes] */
    add(key, text, waId = null, notes = []) {
      const all = load();
      all.delete(key); // moves it to the end: the map is ordered by age
      all.set(key, { hash: sha256(text), at: clock.now(), waId, ...(notes.length > 0 ? { notes } : {}) });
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
 *   createdAt: number, nextAt: number, topic?: string, bound?: boolean }} QueuedEmail
 *   `bound`: only for the address `to`, not for another one that the customer has by the time it is sent;
 *   `topic`: a newer e-mail with the same topic replaces this one while it waits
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
    // An e-mail about a request goes to the address that was typed with it, whichever record holds that address.
    if (item.bound) return customer?.anonymized_at ? null : item.to;
    return customer ? customer.email : item.to;
  };

  return {
    /** Whether an e-mail with this topic was not sent yet. @param {string} topic */
    isWaiting: (topic) => read().some((item) => item.topic === topic),

    /** @param {{ to: string, customerId?: number | null, subject: string, text: string, topic?: string,
     *   replace?: boolean, bound?: boolean }} email   `replace`: instead of the one with the same topic */
    add({ to, customerId = null, subject, text, topic, replace = true, bound = false }) {
      const now = clock.now();
      const queue = [...read().filter((item) => !replace || topic === undefined || item.topic !== topic), {
        id: newId(), to, customerId, subject, text, attempts: 0, createdAt: now, nextAt: now,
        ...(topic === undefined ? {} : { topic }), ...(bound ? { bound: true } : {}),
      }];
      const dropped = queue.splice(0, Math.max(0, queue.length - MAX_QUEUED_EMAILS));
      if (dropped.length > 0) log.warn(`Too many e-mails are waiting; ${dropped.length} of them were dropped`);
      write(queue);
      void app.jobs.runNow('notify.emails');
    },

    /**
     * Two records turned out to be one person: the waiting e-mails of the old record belong to the remaining one, so
     * that a later deletion finds them.
     * @param {number} fromId @param {number} intoId
     */
    mergeCustomer(fromId, intoId) {
      const queue = read();
      if (!queue.some((item) => item.customerId === fromId)) return;
      write(queue.map((item) => (item.customerId === fromId ? { ...item, customerId: intoId } : item)));
    },

    /**
     * A customer was anonymised: drop what was meant for them and clean the rest.
     * @param {number} customerId @param {(text: string) => string} scrub
     * @param {{ addresses?: string[] }} [options] `addresses`: belonged only to this person, so e-mails to them go,
     *   whichever customer they are filed under
     */
    forgetCustomer(customerId, scrub, { addresses = [] } = {}) {
      const queue = read();
      if (queue.length === 0) return;
      const gone = new Set(addresses.map((address) => address.trim().toLowerCase()));
      write(queue.filter((item) => item.customerId !== customerId && !gone.has(item.to.trim().toLowerCase()))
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
      const isDue = (/** @type {QueuedEmail} */ { nextAt }) => nextAt <= now || nextAt > now + longest;
      /** Who has an older e-mail waiting for its next attempt. A newer one must not overtake it. @type {Set<string>} */
      const blocked = new Set();
      for (const { id } of fresh) {
        if (signal.aborted) break;
        const item = read().find((queued) => queued.id === id);
        if (!item || blocked.has(item.to)) continue;
        if (!isDue(item)) {
          blocked.add(item.to);
          continue;
        }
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
          const final = /** @type {{ permanent?: boolean } | null} */ (err)?.permanent === true
            || attempts >= EMAIL_ATTEMPTS;
          if (final) change(id, null);
          else blocked.add(item.to);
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

/** Whether one more message that is no command may be answered; counts it. @param {App} app */
function mayExplainCommands({ settings, clock }) {
  const now = clock.now();
  const saved = settings.get(MISUNDERSTOOD_KEY, []);
  /** @type {number[]} */
  const times = Array.isArray(saved) ? saved.filter((t) => typeof t === 'number' && t <= now && t > now - DAY_MS) : [];
  const lastHour = times.filter((t) => t > now - 60 * MINUTE_MS).length;
  if (times.length >= MISUNDERSTOOD_PER_DAY || lastHour >= MISUNDERSTOOD_PER_HOUR) return false;
  settings.set(MISUNDERSTOOD_KEY, [...times, now]);
  return true;
}

/* ------------------------------------------------------------------------------------------ service */

/**
 * Attaches `app.services.notify`, listens to the bus and registers the jobs `notify.digest`, `notify.bundles`
 * and `notify.emails`.
 * @param {App} app
 */
export function install(app) {
  const { bus, jobs, log, settings } = app;
  const ledger = createLedger(app);
  const emails = createEmailQueue(app);
  const visitors = createVisitorLimit(app);
  const confirmations = createConfirmationLimit(app);

  const context = () => ({ config: app.config, publicUrl: app.publicUrl });
  const switches = () => settings.effective('notifications');
  const ownerNumber = () => settings.effective('whatsapp').ownerNumber;
  const ownerEmail = () => (app.services.email?.enabled() ? settings.effective('email').ownerEmail : '');

  /**
   * Hand a message to one channel, unless the same event was announced there already.
   * @param {string | null} key   identity of the event for this recipient; null = no check
   * @param {string} text @param {SameEvent} isSame
   * @param {() => { id?: number } | void} send
   * @param {number[]} [notes] see `SentEntry`
   * @returns {boolean} whether the channel accepted it
   */
  const deliver = (key, text, isSame, send, notes) => {
    try {
      if (key !== null && ledger.has(key, text, isSame)) return false;
      const id = send()?.id;
      if (key !== null) ledger.add(key, text, typeof id === 'number' ? id : null, notes);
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

  /** Whether the owner can be reached and was not told about this event yet, on at least one channel.
   * @param {string} key @param {string} text @param {SameEvent} isSame */
  const isNews = (key, text, isSame) => (ownerNumber() !== '' && !ledger.has(`wa:owner:${key}`, text, isSame))
    || (ownerEmail() !== '' && !ledger.has(`mail:owner:${key}`, text, isSame));

  const budgets = createAlertBudgets(app, {
    send: ({ text, subject }) => sendOwner({ text, subject: `${subject} – ${app.config.business.name}` }),
    wanted: (type) => (ownerNumber() !== '' || ownerEmail() !== '')
      && switches().owner[type === 'chat' ? 'handoff' : type],
    // Being listed counts as a reminder, so the next message of the visitor is no news for a while.
    onListed: (ids) => {
      for (const id of ids) for (const channel of ['wa', 'mail']) ledger.add(`${channel}:owner:chat.message:${id}`, '');
    },
    room: () => (ownerNumber() !== '' && app.services.whatsapp.ownerTextLength?.()) || Infinity,
  });

  /**
   * @param {string} type @param {any} payload @param {number | string} id @param {SameEvent} isSame
   * @param {(alert: () => boolean) => unknown} [budget]   decides whether and when the alert is sent
   * @param {Related} [related]
   */
  const alertOwner = (type, payload, id, isSame, budget = (alert) => alert(), related = undefined) => {
    const text = renderOwner(type, payload, context());
    const key = `${type}:${id}`;
    if (!text || !isNews(key, text, isSame)) return false;
    const subject = renderSubject('owner', type, payload, context());
    return budget(() => sendOwner({ text, subject, key, isSame, related }));
  };

  /** The team made this order itself, so nobody else decided who gets a message. @param {any} payload */
  const isByTeam = ({ order, interest }) => (interest ? interest.source_channel === 'admin'
    : ['admin', 'owner_whatsapp'].includes(app.db.get(
      'SELECT created_by FROM order_events WHERE order_id = ? ORDER BY id LIMIT 1', order.id,
    )?.created_by));

  /**
   * What becomes of an earlier update about the same order that was not sent yet. A newer one takes its place, because
   * "confirmed" must not arrive after "delivered"; but a note the customer has not got goes along, for it may hold the
   * number of the parcel.
   * @param {string} type @param {any} payload @param {string} text without earlier notes
   * @param {SentEntry | undefined} earlier @param {boolean} isWaiting
   * @returns {{ text: string, replace: boolean, notes: number[] }}
   */
  const withUnsentNotes = (type, payload, text, earlier, isWaiting) => {
    /** @param {number} id */
    const event = (id) => app.db.get('SELECT id, note FROM order_events WHERE id = ? AND is_public = 1', id);
    const current = payload.note ? app.db.get(
      'SELECT max(id) AS id FROM order_events WHERE order_id = ?', payload.order.id,
    )?.id : null;
    const own = current ? [Number(current)] : [];
    if (!isWaiting) return { text, replace: false, notes: own };
    const unsent = (earlier?.notes ?? []).map(event)
      .filter((row) => row?.note && row.note !== payload.note).map((row) => /** @type {any} */ (row));
    if (unsent.length === 0) return { text, replace: true, notes: own };
    const notes = [...unsent.map((row) => String(row.note)), payload.note].filter(Boolean);
    const all = renderCustomer(type, { ...payload, note: notes.join('\n') }, context()) ?? text;
    // Too long for one message: then the earlier one stays, and is sent first.
    if (!notes.every((note) => all.includes(note.trim()))) return { text, replace: false, notes: own };
    return { text: all, replace: true, notes: [...unsent.map((row) => Number(row.id)), ...own] };
  };

  /** @param {string} type @param {any} payload @param {SameEvent} isSame @param {Related} related
   * @param {{ phone: boolean, email: boolean }} [only] the addresses that are new, when the others were told before */
  const tellCustomer = (type, payload, isSame, related, only = { phone: true, email: true }) => {
    const { customer } = payload;
    if (!customer || customer.anonymized_at) return;
    const record = payload.order ?? payload.interest;
    const to = recipientsOf(customer, { record });
    const whatsapp = only.phone ? to.whatsapp : null;
    const email = only.email ? to.email : null;
    const text = renderCustomer(type, payload, context());
    if (!text) return;
    const key = `customer:${type}:${related.id}`;
    const isUpdate = type === 'order.status';
    /** @type {(() => boolean)[]} */
    const channels = [];
    if (whatsapp && !ledger.has(`wa:${key}`, text, isSame)) {
      const earlier = isUpdate ? ledger.get(`wa:${key}`) : undefined;
      const isWaiting = Boolean(earlier?.waId) && app.db.get(
        'SELECT status FROM wa_messages WHERE id = ?', earlier?.waId ?? null,
      )?.status === 'queued';
      const now = withUnsentNotes(type, payload, text, earlier, isWaiting);
      channels.push(() => deliver(`wa:${key}`, text, isSame, () => app.services.whatsapp.enqueue({
        ...whatsapp, text: now.text, purpose: 'customer_update', related,
        ...(now.replace && earlier ? { replaces: earlier.waId } : {}),
      }), now.notes));
    }
    if (email && app.services.email?.enabled() && !ledger.has(`mail:${key}`, text, isSame)) {
      const now = withUnsentNotes(type, payload, text, ledger.get(`mail:${key}`), isUpdate && emails.isWaiting(key));
      channels.push(() => deliver(`mail:${key}`, text, isSame, () => emails.add({
        to: email, customerId: customer.id, text: now.text, bound: Boolean(record.contact_bound),
        subject: renderSubject('customer', type, payload, context()),
        ...(isUpdate ? { topic: key, replace: now.replace } : {}),
      }), now.notes));
    }
    if (channels.length === 0) return;
    const confirms = isUpdate || isByTeam(payload) ? null : payload.order ? 'order' : 'interest';
    if (confirms !== null && !confirmations.mayConfirm(confirms, record)) {
      if (confirms === 'order') confirmations.postpone(related.id);
      else confirmations.hold();
      log.warn(confirms === 'order'
        ? 'The confirmation of an order waits: too many were sent already'
        : 'A confirmation to a customer was held back: too many were sent already', { type, id: related.id });
      return;
    }
    const sent = channels.filter((send) => send()).length;
    if (confirms !== null && sent > 0) confirmations.count(confirms, related.id);
  };

  /**
   * Whether the confirmation of an order still makes sense: no update about the order was sent in the meantime, which has
   * the code and the link as well.
   * @param {number} id
   */
  const needsConfirmation = (id) => switches().customer.orderUpdates && app.services.orders.getOrder(id) !== null
    && !['wa', 'mail'].some((channel) => ledger.get(`${channel}:customer:order.status:${id}`));

  /** Confirmations of orders that had to wait. */
  const sendPostponed = () => confirmations.sendWaiting((id) => {
    const order = app.services.orders.getOrder(id);
    const customer = order && app.services.customers.get(order.customer_id);
    if (!customer || !needsConfirmation(id)) return;
    tellCustomer('order.created', { order, customer }, once, { type: 'order', id });
  });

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

  /**
   * What somebody wants who gets no answer from the assistant.
   * @param {any} conversation @param {string} text @returns {'person' | 'order' | null}
   */
  const wishIn = (conversation, text) => {
    const { intent, buying } = detectIntent(text, { channel: conversation.channel, offerings: app.config.offerings });
    return intent === 'handoff' ? 'person' : buying ? 'order' : null;
  };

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
    alertOwner('chat.started', withCustomer(payload), related.id, once, (alert) => budgets.news(related.id, alert), related);
  });

  /**
   * Somebody waits for a person. Every such chat comes through here, whatever the reason (src/chat/waiting.js).
   * @param {'chat.handoff' | 'chat.message'} type @param {any} payload @param {string} key @param {SameEvent} isSame
   * @param {{ reminder: boolean }} options
   */
  const tellAboutWaiting = (type, payload, key, isSame, options) => {
    if (!switches().owner.handoff) return;
    const related = about('conversation', payload.conversation);
    alertOwner(type, withCustomer(payload), key, isSame,
      (alert) => budgets.event('chat', related.id, alert, options), related);
  };

  bus.on('chat.handoff', (payload) => {
    tellAboutWaiting('chat.handoff', payload, String(about('conversation', payload.conversation).id),
      within(SAME_HANDOFF_MS), { reminder: false });
  });

  /** Chats with a message that came right after an alert. @returns {number[]} */
  const remindLater = () => {
    const saved = settings.get(LATER_KEY, []);
    return Array.isArray(saved) ? saved.filter(Number.isSafeInteger) : [];
  };

  /** One reminder with the newest text about each of them that still waits. */
  const sendLater = () => {
    const all = remindLater();
    const due = all.filter((id) => !justAlerted(id));
    if (due.length === 0) return;
    settings.set(LATER_KEY, all.length > due.length ? all.filter((id) => !due.includes(id)) : null);
    for (const id of due) {
      const conversation = isWaiting(app.db, id) ? app.services.chat?.getConversation(id) : null;
      const last = conversation && app.db.get(
        "SELECT id, body FROM messages WHERE conversation_id = ? AND direction = 'in' ORDER BY id DESC LIMIT 1", id);
      if (!last) continue;
      tellAboutWaiting('chat.message', { conversation, message: last }, String(id), within(REMINDER_INTERVAL_MS),
        { reminder: true });
    }
  };

  // A message that got no answer, and none is coming (`stayUnanswered` in src/chat/engine.js, SPEC §15).
  bus.on('chat.waiting', (payload) => {
    const { conversation, message, isNew = false } = payload;
    const { id } = about('conversation', conversation);
    // Only the text that stopped the assistant, which may come from a program, is no news for a while; and a wish is not
    // kept back because of an earlier reminder.
    const urgent = conversation.state?.stopped ? wishIn(conversation, message.body) : null;
    if (urgent === null && conversation.state?.stopped && repeatsStop(app.db, conversation, message)) return;
    if (urgent === null && !conversation.state?.stopped && justAlerted(id)) {
      // The first message of a chat is the one that the alert was about; what follows it is not in any alert yet.
      const isFollowing = app.db.get("SELECT 1 AS yes FROM messages WHERE conversation_id = ? AND direction = 'in' "
        + 'AND id < ? LIMIT 1', id, message.id) !== undefined;
      if (isFollowing) settings.set(LATER_KEY, [...new Set([...remindLater(), id])]);
      return;
    }
    tellAboutWaiting('chat.message', payload, `${id}${urgent ? `:${urgent}` : ''}`, within(REMINDER_INTERVAL_MS),
      { reminder: !isNew });
  });

  /** Typed after too many others: the address may belong to anybody. @param {number | null} conversationId */
  const isDoubtful = (conversationId) => Boolean(conversationId
    && app.services.chat?.getConversation(conversationId)?.state.unconfirmed === true);

  bus.on('interest.created', (payload) => {
    const { kind, source_channel: channel, conversation_id: conversationId } = payload.interest;
    const fromChat = channel === 'web_chat' || channel === 'whatsapp';
    // The form creates the order right after the interest, and the messages about the order say it all (SPEC §14). A
    // chat only notes the wish; without this message nobody would hear about it.
    if (kind === 'order' && !fromChat) return;
    const { owner, customer } = switches();
    const related = about('interest', payload.interest);
    if (owner.interest) {
      alertOwner('interest.created', payload, related.id, once,
        (alert) => budgets.event('interest', related.id, alert), related);
    }
    if (customer.interestConfirmation && !(fromChat && isDoubtful(conversationId))) {
      tellCustomer('interest.created', payload, once, related);
    }
  });

  // The visitor typed the own details after the request was stored with those of whoever used the browser before.
  bus.on('interest.contact', (payload) => {
    if (payload.from !== null) confirmations.rebound(payload.interest.id, payload.from);
    if (!switches().customer.interestConfirmation || isDoubtful(payload.interest.conversation_id)) return;
    tellCustomer('interest.created', payload, () => false, about('interest', payload.interest), payload.changed);
  });

  bus.on('order.created', (payload) => {
    const { owner, customer } = switches();
    const related = about('order', payload.order);
    if (owner.order) {
      alertOwner('order.created', payload, related.id, once,
        (alert) => budgets.event('order', related.id, alert), related);
    }
    if (customer.orderUpdates) tellCustomer('order.created', payload, once, related);
  });

  bus.on('order.status', (payload) => {
    if (!switches().customer.orderUpdates || payload.notifyCustomer === false) return;
    tellCustomer('order.status', payload, unchanged, about('order', payload.order));
  });

  /** A reply the owner gave by command did not arrive: the answer to the command said that it was on its way. */
  bus.on('wa.status', ({ id, status }) => {
    if (status !== 'failed') return;
    // A long text consists of several rows, and the chat knows the first.
    const reply = app.db.get(
      'SELECT m.id, w.conversation_id, w.error FROM wa_messages w '
        + 'JOIN messages m ON m.conversation_id = w.conversation_id '
        + "JOIN wa_messages f ON f.id = json_extract(m.meta, '$.waMessageId') "
        + "WHERE w.id = ? AND w.purpose = 'chat_reply' AND w.id >= f.id AND w.created_at = f.created_at "
        + "AND m.sender = 'admin' AND json_extract(m.meta, '$.via') = 'owner_whatsapp' ORDER BY m.id DESC LIMIT 1", id,
    );
    if (!reply) return;
    const chat = reply.conversation_id;
    sendOwner({
      subject: `Your reply in chat ${chat} was not delivered`,
      text: `Your reply in chat ${chat} was not delivered. ${reply.error ?? ''}`.trim()
        + `\n${app.publicUrl}/admin/#/inbox/${chat}`,
      key: `reply:${reply.id}`,
      related: { type: 'conversation', id: chat },
    });
  });

  const digest = createDigest(app, {
    sendOwner: (text, subject) => sendOwner({ text, subject }),
    overflow: visitors.overflow,
    clearOverflow: visitors.clearOverflow,
    unconfirmed() {
      const { held, orders, lost } = confirmations.report(needsConfirmation);
      /** @param {number[]} ids */
      const withCode = (ids) => ids.map((id) => ({
        id, code: formatCode(String(app.db.get('SELECT code FROM orders WHERE id = ?', id)?.code ?? id)),
      }));
      return { held, orders: withCode(orders), lost: withCode(lost) };
    },
    reported: confirmations.reported,
  });
  digest.begin();
  jobs.every('notify.digest', DIGEST_CHECK_MS, () => digest.run());
  jobs.every('notify.bundles', BUNDLE_CHECK_MS, () => {
    budgets.run();
    sendLater();
    sendPostponed();
  });
  jobs.every('notify.emails', EMAIL_CHECK_MS, (job) => emails.process(job));

  /** @type {NotifyService} */
  const service = {
    isConfirmationWaiting: confirmations.isPostponed,
    forgetCustomer: emails.forgetCustomer,
    mergeCustomer: emails.mergeCustomer,
    mayExplain: () => mayExplainCommands(app),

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
      const command = parseOwnerCommand(text);
      if ((command.command === 'unknown' || command.command === 'invalid') && !mayExplainCommands(app)) {
        log.warn('The owner’s number sends many messages that are no commands; this one was not answered');
        return '';
      }
      const answer = await executeOwnerCommand(app, command);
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
