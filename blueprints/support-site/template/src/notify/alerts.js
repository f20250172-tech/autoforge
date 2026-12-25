// @ts-check
/**
 * How many alerts may go to the owner (SPEC §7 "Flood guard").
 *
 * A message storm must not make the phone useless nor use up the month's free WhatsApp messages. But whatever a visitor
 * can do without effort, such as opening chats, must never use up the allowance of what the owner has to know. So there
 * are three separate budgets, with a hard bound for the messages of any 24 hours:
 *
 * - news about chats: held back for a while when there are too many; this is announced, and enquiries that were noted
 *   in a chat meanwhile are listed when the pause is over. At most CHAT_ALERTS_PER_DAY (200) alerts, and one notice and
 *   one list per pause; before every pause come 12 alerts or 12 expire, so there are at most 34 pauses: 268 messages.
 * - people who wait for a person: never held back for good; what is too much comes together in bundles, and while the
 *   flood lasts they come less often. At most HANDOFFS_PER_DAY (60) single alerts and 40 bundles: 100 messages.
 *   (Bundles after 0, 10, 20, 30, 60, 90, 120 minutes, then every 60; only 3 quiet hours start this again. The most is
 *   five such starts in a day with 37 bundles.)
 * - orders and enquiries from the form: at most LEAD_ALERTS_PER_DAY (200) alerts and 24 bundles: 224 messages.
 *
 * Bundles are written for the length that arrives in one piece now. What does not fit follows with the next one, and
 * counts as announced only when its message was handed over.
 *
 * The state lives in the settings table, so that it survives a restart. It holds times and record numbers only.
 */
import { formatCode } from '../orders.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {'order' | 'interest'} LeadType */
/** @typedef {{ text: string, subject: string }} Bundle */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const CHAT_ALERTS_PER_WINDOW = 12;
export const CHAT_ALERT_WINDOW_MS = 10 * MINUTE_MS;
export const CHAT_ALERT_PAUSE_MS = 30 * MINUTE_MS;
/** Somebody patient could stay below the limit above all day long. */
export const CHAT_ALERTS_PER_DAY = 200;
/** The longest pause: until enough of the alerts of a day are older than a day. */
const MAX_PAUSE_MS = DAY_MS;
export const CHAT_MESSAGES_PER_DAY = 268;

/** Conversations in which somebody waits for a person; one conversation counts once within the window. */
export const HANDOFFS_PER_WINDOW = 12;
export const HANDOFF_WINDOW_MS = 10 * MINUTE_MS;
/** Single alerts, whichever conversation they are about. */
export const HANDOFFS_PER_DAY = 60;
/** Pauses between bundles; each one is used three times before the next longer one. */
export const HANDOFF_BUNDLE_STEPS_MS = Object.freeze([10 * MINUTE_MS, 30 * MINUTE_MS, HOUR_MS]);
const BUNDLES_PER_STEP = 3;
/** Without a bundle for so long the flood is over. */
const FLOOD_OVER_MS = 3 * HOUR_MS;
export const HANDOFF_MESSAGES_PER_DAY = 100;

export const LEAD_ALERTS_PER_DAY = 200;
export const LEAD_BUNDLE_MS = HOUR_MS;
export const LEAD_MESSAGES_PER_DAY = LEAD_ALERTS_PER_DAY + DAY_MS / LEAD_BUNDLE_MS;

/** Often enough for a bundle to be on time. */
export const BUNDLE_CHECK_MS = 30 * 1000;

const FLOOD_KEY = 'internal.notify.flood';
/** Nobody reads more than this at once, however much WhatsApp allows. */
const MAX_BUNDLE_CHARS = 3500;

/** @param {number} count @param {string} one @param {string} many */
const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * A message with as many of the lines as fit.
 * @param {{ head: string[], lines: string[], tail?: string[], room: number }} parts
 * @returns {{ text: string, shown: number }}
 */
function compose({ head, lines, tail = [], room }) {
  const more = (/** @type {number} */ count) => `${count} more follow in the next message.`;
  /** @param {number} shown */
  const text = (shown) => [
    ...head, ...lines.slice(0, shown), ...(shown < lines.length ? [more(lines.length - shown)] : []), ...tail,
  ].filter(Boolean).join('\n');
  if (text(lines.length).length <= room) return { text: text(lines.length), shown: lines.length };
  let left = room - text(0).length;
  const end = lines.findIndex((line) => (left -= line.length + 1) < 0);
  const shown = Math.max(1, end < 0 ? lines.length : end);
  return { text: text(shown), shown };
}

/**
 * @param {App} app
 * @param {object} deps
 * @param {(bundle: Bundle) => boolean} deps.send   whether any channel accepted the message
 * @param {(type: 'handoff' | LeadType) => boolean} deps.wanted   whether the owner wants such alerts and can get them
 * @param {(conversationIds: number[]) => void} deps.onListed     the owner was just told that these wait
 * @param {() => number} deps.room   characters that reach the owner in one piece now
 */
export function createAlertBudgets(app, { send, wanted, onListed, room }) {
  const { settings, clock, db, log } = app;

  const read = () => {
    const now = clock.now();
    const saved = settings.get(FLOOD_KEY, null) ?? {};
    /** @param {unknown} value @returns {any[]} */
    const list = (value) => (Array.isArray(value) ? value : []);
    /** @param {unknown} value @param {number} span @returns {number[]} */
    const recent = (value, span) => list(value).filter((t) => typeof t === 'number' && t <= now && t > now - span);
    /** A time in the future means that the clock was set back. @param {unknown} value */
    const past = (value) => (typeof value === 'number' && value <= now ? value : 0);
    const pausedUntil = Number.isFinite(saved.chatPausedUntil) ? Number(saved.chatPausedUntil) : 0;
    const pausedAt = Number.isFinite(saved.chatPausedAt) ? Number(saved.chatPausedAt) : 0;
    // The clock was set back: such a pause would last until the old time comes again.
    const isStale = pausedAt > now || pausedUntil > now + MAX_PAUSE_MS;
    return {
      now,
      chat: recent(saved.chat, DAY_MS),
      /** 0: no pause. An end that has passed stays here until the owner was told what the pause has hidden. */
      chatPausedUntil: isStale ? Math.min(pausedUntil, now) : pausedUntil,
      chatPausedAt: isStale ? 0 : pausedAt,
      /** Enquiries from chats that were noted during the pause. */
      chatLeads: /** @type {number[]} */ (list(saved.chatLeads).filter(Number.isSafeInteger)),
      /** Conversation and time. */
      handoffs: /** @type {[number, number][]} */ (list(saved.handoffs)
        .filter((item) => Array.isArray(item) && recent([item[1]], HANDOFF_WINDOW_MS).length > 0)),
      /** Times of the single alerts about people who wait. */
      singles: recent(saved.singles, DAY_MS),
      waiting: /** @type {number[]} */ (list(saved.waiting).filter(Number.isSafeInteger)),
      /** Times of the bundles about them. */
      bundles: recent(saved.bundles, DAY_MS),
      leads: recent(saved.leads, DAY_MS),
      held: /** @type {[LeadType, number][]} */ (list(saved.held).filter(Array.isArray)),
      heldSentAt: past(saved.heldSentAt),
    };
  };
  /** @param {Partial<ReturnType<typeof read>>} change */
  const write = (change) => {
    const { now: _, ...state } = { ...read(), ...change };
    settings.set(FLOOD_KEY, state);
  };

  const length = () => Math.min(room(), MAX_BUNDLE_CHARS);

  const inbox = `${app.publicUrl}/admin/#/inbox`;

  /** Somebody waits for a person, or wrote again after the team had taken over. */
  const WAITING = "status <> 'closed' AND (status = 'pending_human' OR (mode = 'human' AND unread_admin > 0))";

  /** @param {number} id @returns {boolean} false: somebody took care of it, or it was closed */
  const stillWaits = (id) => (
    db.get(`SELECT CASE WHEN ${WAITING} THEN 1 ELSE 0 END AS yes FROM conversations WHERE id = ?`, id)?.yes !== 0);

  /** People we know come first: a program can open any number of chats, but hardly be a customer in them.
   * @param {number[]} ids */
  const knownFirst = (ids) => {
    const known = new Set(db.all(
      "SELECT id FROM conversations WHERE id IN (SELECT value FROM json_each(?)) AND (channel = 'whatsapp' "
        + 'OR customer_id IS NOT NULL)', JSON.stringify(ids),
    ).map((row) => Number(row.id)));
    return [...ids.filter((id) => known.has(id)), ...ids.filter((id) => !known.has(id))];
  };

  /** Nobody has looked at it yet. @param {number} id */
  const isNewLead = (id) => db.get("SELECT status = 'new' AS yes FROM interests WHERE id = ?", id)?.yes === 1;

  /** @param {number} id */
  const chatLine = (id) => {
    const row = db.get('SELECT channel, state FROM conversations WHERE id = ?', id);
    return `#${id}${row?.channel === 'whatsapp' ? ' on WhatsApp' : ''}: ${inbox}/${id}`;
  };

  /** @param {[LeadType, number]} lead */
  const leadLine = ([type, id]) => {
    if (type === 'interest') return `New enquiry #${id}: ${app.publicUrl}/admin/#/leads/${id}`;
    const code = db.get('SELECT code FROM orders WHERE id = ?', id)?.code;
    return `New order ${typeof code === 'string' ? formatCode(code) : `#${id}`}: ${app.publicUrl}/admin/#/orders/${id}`;
  };

  /** Time until the next bundle about people who wait may be sent; 0 = now. @param {number[]} [bundles] */
  const bundlePause = (bundles = read().bundles) => {
    const now = clock.now();
    let run = 0;
    for (let later = now; run < bundles.length; run++) {
      const at = bundles[bundles.length - 1 - run];
      if (later - at >= FLOOD_OVER_MS) break;
      later = at;
    }
    if (run === 0) return 0;
    const step = Math.min(Math.floor((run - 1) / BUNDLES_PER_STEP), HANDOFF_BUNDLE_STEPS_MS.length - 1);
    return Math.max(0, bundles[bundles.length - 1] + HANDOFF_BUNDLE_STEPS_MS[step] - now);
  };

  /**
   * One message about enquiries from chats and people who wait. What does not fit stays for the next one.
   * @param {{ chats: number[], leads: number[], reason: string, word: 'waiting' | 'still waiting' }} what
   */
  const sendWaiting = ({ chats, leads, reason, word }) => {
    const title = [
      leads.length > 0 ? counted(leads.length, 'new enquiry from a chat', 'new enquiries from chats') : '',
      chats.length > 0 ? `${counted(chats.length, 'chat is', 'chats are')} ${word} for a person` : '',
    ].filter(Boolean).join(', ');
    const { text, shown } = compose({
      head: [`${title}: ${inbox}`, reason],
      lines: [...leads.map((id) => leadLine(['interest', id])), ...chats.map(chatLine)],
      room: length(),
    });
    const accepted = send({ subject: title, text });
    const { now, bundles } = read();
    const shownChats = Math.max(0, shown - leads.length);
    write({
      bundles: [...bundles, now],
      waiting: accepted ? chats.slice(shownChats) : chats,
      chatLeads: accepted ? leads.slice(shown) : leads,
    });
    if (accepted) onListed(chats.slice(0, shownChats));
  };

  const newChatLeads = () => (wanted('interest') ? read().chatLeads.filter(isNewLead) : []);

  /** The pause is over: which enquiries came, and who asked for a person meanwhile, or before, without an answer? */
  const endPause = () => {
    write({ chatPausedUntil: 0, chatPausedAt: 0 });
    const chats = wanted('handoff')
      ? db.all(`SELECT id FROM conversations WHERE ${WAITING} ORDER BY id`).map((row) => Number(row.id)) : [];
    const leads = newChatLeads();
    write({ chatLeads: leads });
    if (chats.length + leads.length > 0) {
      sendWaiting({
        chats: knownFirst(chats), leads, reason: 'Alerts about new chats are on again.', word: 'still waiting',
      });
    }
  };

  const sendHandoffs = () => {
    const { waiting, chatPausedUntil, chatLeads } = read();
    const chats = wanted('handoff') ? waiting.filter(stillWaits) : [];
    const leads = chatPausedUntil > 0 ? [] : newChatLeads();
    if (chats.length + leads.length === 0) {
      write({ waiting: [], ...(chatPausedUntil > 0 ? {} : { chatLeads: [] }) });
      return;
    }
    sendWaiting({
      chats: knownFirst(chats),
      leads,
      reason: chats.length === 0 ? '' : 'Many people need somebody at the same time, so these alerts come together, '
        + 'for now at most one message every '
        + `${Math.round(bundlePause([...read().bundles, clock.now()]) / MINUTE_MS)} minutes.`,
      word: 'waiting',
    });
    // Hidden by the pause, not listed: they still come when it is over.
    if (chatPausedUntil > 0) write({ chatLeads });
  };

  const sendLeads = () => {
    // An order is worth more than an enquiry, and a program can send any number of either.
    const all = read().held.filter(([type]) => wanted(type));
    const leads = [...all.filter(([type]) => type === 'order'), ...all.filter(([type]) => type !== 'order')];
    if (leads.length === 0) {
      write({ held: [] });
      return;
    }
    const title = counted(leads.length, 'more order or enquiry', 'more orders and enquiries');
    const { text, shown } = compose({
      head: [`${title}:`],
      lines: leads.map(leadLine),
      tail: ['Very many alerts were sent within 24 hours, so further ones come together, at most one message an hour.'],
      room: length(),
    });
    const accepted = send({ subject: title, text });
    write({ held: accepted ? leads.slice(shown) : leads, heldSentAt: clock.now() });
  };

  /** Send what is due now. */
  const run = () => {
    let state = read();
    if (state.chatPausedUntil > 0 && state.now >= state.chatPausedUntil) endPause();
    state = read();
    const something = state.waiting.length > 0 || (state.chatLeads.length > 0 && state.chatPausedUntil === 0);
    if (something && bundlePause() === 0) sendHandoffs();
    if (state.held.length > 0 && state.now - state.heldSentAt >= LEAD_BUNDLE_MS) sendLeads();
  };

  /** @param {LeadType} type @param {number} id */
  const holdLead = (type, id) => {
    const { held } = read();
    if (!held.some(([t, i]) => t === type && i === id)) write({ held: [...held, [type, id]] });
  };

  /**
   * An alert is left out because of the pause. The list at its end names the enquiry, and every chat that waits. A
   * pause after too many alerts in a day may last for hours; then the bundles about enquiries and waiting people are
   * sooner.
   * @param {{ lead?: number, waits?: number }} about
   */
  const hold = ({ lead, waits }) => {
    const { chatLeads, waiting, chatPausedUntil, chatPausedAt } = read();
    const isLong = chatPausedUntil - chatPausedAt > CHAT_ALERT_PAUSE_MS;
    if (lead !== undefined && isLong) holdLead('interest', lead);
    else if (lead !== undefined && !chatLeads.includes(lead)) write({ chatLeads: [...chatLeads, lead] });
    if (waits !== undefined && isLong && !waiting.includes(waits)) write({ waiting: [...waiting, waits] });
  };

  return {
    run,

    /**
     * News about chats: a new conversation, or a wish somebody mentioned in one.
     * @param {() => boolean} alert sends the alert and tells whether it was accepted
     * @param {{ lead?: number, waits?: number }} [about] what must not be forgotten in a pause: the number of an
     *   enquiry, or of a chat that waits for a person
     * @returns {boolean} whether the owner got it
     */
    chat(alert, about = {}) {
      run();
      const { now, chat, chatPausedUntil } = read();
      if (chatPausedUntil > now) {
        hold(about);
        return false;
      }
      const burst = chat.filter((t) => t > now - CHAT_ALERT_WINDOW_MS).length >= CHAT_ALERTS_PER_WINDOW;
      if (!burst && chat.length < CHAT_ALERTS_PER_DAY) {
        const accepted = alert();
        if (accepted) write({ chat: [...chat, now] });
        return accepted;
      }
      // Long enough for several new alerts, or every single one would be followed by another notice.
      const until = burst ? now + CHAT_ALERT_PAUSE_MS : Math.max(now + CHAT_ALERT_PAUSE_MS + MINUTE_MS,
        chat[chat.length - CHAT_ALERTS_PER_DAY + CHAT_ALERTS_PER_WINDOW - 1] + DAY_MS);
      write({ chatPausedUntil: until, chatPausedAt: now });
      hold(about);
      const minutes = Math.max(1, Math.round((until - now) / MINUTE_MS));
      const duration = minutes < 120 ? counted(minutes, 'minute', 'minutes') : `${Math.round(minutes / 60)} hours`;
      const why = burst ? `more than ${CHAT_ALERTS_PER_WINDOW} alerts in ${CHAT_ALERT_WINDOW_MS / MINUTE_MS} minutes`
        : `more than ${CHAT_ALERTS_PER_DAY} alerts in 24 hours`;
      send({
        subject: 'Alerts about new chats are paused',
        text: `Many new chats at once (${why}). To keep your phone usable, alerts about new chats are paused for `
          + `${duration}. You still hear about orders and about everybody who asks for a person. Nothing is lost: `
          + inbox,
      });
      log.warn('Alerts about new chats are paused', { minutes });
      return false;
    },

    /**
     * Somebody waits for a person. Never lost: what is too much is listed in the next bundle.
     * @param {number} id conversation @param {() => boolean} alert
     */
    handoff(id, alert) {
      run();
      const { now, handoffs, singles, waiting } = read();
      const isCounted = handoffs.some(([known]) => known === id);
      if (singles.length < HANDOFFS_PER_DAY && (isCounted || handoffs.length < HANDOFFS_PER_WINDOW)) {
        if (!alert()) return;
        write({
          singles: [...singles, now],
          waiting: waiting.filter((other) => other !== id),
          handoffs: isCounted ? handoffs : [...handoffs, [id, now]],
        });
        return;
      }
      if (waiting.includes(id)) return;
      write({ waiting: [...waiting, id] });
      run();
    },

    /**
     * An order, or an enquiry that did not come from a chat. Never lost, like `handoff`.
     * @param {LeadType} type @param {number} id @param {() => boolean} alert
     */
    lead(type, id, alert) {
      run();
      const { now, leads } = read();
      if (leads.length < LEAD_ALERTS_PER_DAY) {
        if (alert()) write({ leads: [...leads, now] });
        return;
      }
      holdLead(type, id);
      run();
    },
  };
}
