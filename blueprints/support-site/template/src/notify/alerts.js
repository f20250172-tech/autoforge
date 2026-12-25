// @ts-check
/**
 * How many alerts may go to the owner (SPEC §7 "Flood guard").
 *
 * A message storm must not make the phone useless nor use up the month's free WhatsApp messages. But whatever a visitor
 * can do without effort, such as opening chats, must never use up the allowance of what the owner has to know. So there
 * are three separate budgets:
 *
 * - news about chats: held back for a while when there are too many; this is announced once;
 * - people who wait for a person: never held back for good; what is too much comes together in one message;
 * - orders and enquiries from the form: the same, with a budget of its own.
 *
 * The state lives in the settings table, so that it survives a restart. It holds times and record numbers only.
 */
import { formatCode } from '../orders.js';
import { isPlainObject } from '../util.js';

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

/** Conversations in which somebody waits for a person; one conversation counts once within the window. */
export const HANDOFFS_PER_WINDOW = 12;
export const HANDOFF_WINDOW_MS = 10 * MINUTE_MS;
export const HANDOFF_BUNDLE_MS = 10 * MINUTE_MS;

export const LEAD_ALERTS_PER_DAY = 200;
export const LEAD_BUNDLE_MS = HOUR_MS;

/** Often enough for a bundle to be on time. */
export const BUNDLE_CHECK_MS = 30 * 1000;

const FLOOD_KEY = 'internal.notify.flood';
/** Below the 4096 characters of one WhatsApp message. What does not fit follows with the next bundle. */
const MAX_BUNDLE_CHARS = 3500;

/**
 * @param {string[]} lines @returns {number} how many of them fit into one message
 */
function fitting(lines) {
  let room = MAX_BUNDLE_CHARS;
  const end = lines.findIndex((line) => (room -= line.length + 1) < 0);
  return end < 0 ? lines.length : Math.max(1, end);
}

/** @param {number} count @param {string} one @param {string} many */
const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * @param {App} app
 * @param {object} deps
 * @param {(bundle: Bundle) => boolean} deps.send   whether any channel accepted the message
 * @param {(type: 'handoff' | LeadType) => boolean} deps.wanted   whether the owner wants such alerts and can get them
 * @param {(conversationIds: number[]) => void} deps.onListed     the owner was just told that these wait
 */
export function createAlertBudgets(app, { send, wanted, onListed }) {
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
    return {
      now,
      chat: recent(saved.chat, DAY_MS),
      /** 0: no pause. An end that has passed stays here until the owner was told who is still waiting. */
      chatPausedUntil: Math.min(pausedUntil, now + DAY_MS),
      /** Conversation and time. */
      handoffs: /** @type {[number, number][]} */ (list(saved.handoffs)
        .filter((item) => Array.isArray(item) && recent([item[1]], HANDOFF_WINDOW_MS).length > 0)),
      waiting: /** @type {number[]} */ (list(saved.waiting).filter(Number.isSafeInteger)),
      waitingSentAt: past(saved.waitingSentAt),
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

  const inbox = `${app.publicUrl}/admin/#/inbox`;

  /** Somebody waits for a person, or wrote again after the team had taken over. */
  const WAITING = "status <> 'closed' AND (status = 'pending_human' OR (mode = 'human' AND unread_admin > 0))";

  /** @param {number} id @returns {boolean} false: somebody took care of it, or it was closed */
  const stillWaits = (id) => (
    db.get(`SELECT CASE WHEN ${WAITING} THEN 1 ELSE 0 END AS yes FROM conversations WHERE id = ?`, id)?.yes !== 0);

  /** @param {number} id */
  const chatLine = (id) => {
    const row = db.get('SELECT channel, state FROM conversations WHERE id = ?', id);
    return `#${id}${row?.channel === 'whatsapp' ? ' on WhatsApp' : ''}: ${inbox}/${id}`;
  };

  /**
   * One message about several conversations. What does not fit stays for the next one.
   * @param {number[]} ids @param {string} reason first sentence @param {'waiting' | 'still waiting'} word
   */
  const sendWaiting = (ids, reason, word) => {
    const lines = ids.map(chatLine);
    const shown = fitting(lines);
    const listed = ids.slice(0, shown);
    const title = `${counted(ids.length, 'chat is', 'chats are')} ${word} for a person`;
    const accepted = send({
      subject: title,
      text: [
        `${title}: ${inbox}`, reason, ...lines.slice(0, shown),
        ...(shown < ids.length ? [`${ids.length - shown} more follow in the next message.`] : []),
      ].filter(Boolean).join('\n'),
    });
    const now = clock.now();
    write({ waiting: accepted ? ids.slice(shown) : ids, waitingSentAt: now });
    if (accepted) onListed(listed);
  };

  /** The pause is over: who asked for a person in the meantime, or before, and still has no answer? */
  const endPause = () => {
    write({ chatPausedUntil: 0 });
    if (!wanted('handoff')) return;
    const ids = db.all(`SELECT id FROM conversations WHERE ${WAITING} ORDER BY id`).map((row) => Number(row.id));
    if (ids.length > 0) sendWaiting(ids, 'Alerts about new chats are on again.', 'still waiting');
  };

  const sendHandoffs = () => {
    const ids = wanted('handoff') ? read().waiting.filter(stillWaits) : [];
    if (ids.length === 0) {
      write({ waiting: [] });
      return;
    }
    sendWaiting(ids, 'Many people need somebody at the same time, so these alerts come together, at most one message '
      + `every ${HANDOFF_BUNDLE_MS / MINUTE_MS} minutes.`, 'waiting');
  };

  /** @param {[LeadType, number]} lead */
  const leadLine = ([type, id]) => {
    if (type === 'interest') return `New enquiry #${id}: ${app.publicUrl}/admin/#/leads/${id}`;
    const code = db.get('SELECT code FROM orders WHERE id = ?', id)?.code;
    return `New order ${typeof code === 'string' ? formatCode(code) : `#${id}`}: ${app.publicUrl}/admin/#/orders/${id}`;
  };

  const sendLeads = () => {
    const leads = read().held.filter(([type]) => wanted(type));
    if (leads.length === 0) {
      write({ held: [] });
      return;
    }
    const lines = leads.map(leadLine);
    const shown = fitting(lines);
    const title = counted(leads.length, 'more order or enquiry', 'more orders and enquiries');
    const accepted = send({
      subject: title,
      text: [
        `${title}:`, ...lines.slice(0, shown),
        ...(shown < leads.length ? [`${leads.length - shown} more follow in the next message.`] : []),
        `More than ${LEAD_ALERTS_PER_DAY} arrived within 24 hours, so further ones come together, at most one message `
          + 'an hour.',
      ].join('\n'),
    });
    write({ held: accepted ? leads.slice(shown) : leads, heldSentAt: clock.now() });
  };

  /** Send what is due now. */
  const run = () => {
    let state = read();
    if (state.chatPausedUntil > 0 && state.now >= state.chatPausedUntil) endPause();
    state = read();
    if (state.waiting.length > 0 && state.now - state.waitingSentAt >= HANDOFF_BUNDLE_MS) sendHandoffs();
    if (state.held.length > 0 && state.now - state.heldSentAt >= LEAD_BUNDLE_MS) sendLeads();
  };

  return {
    run,

    /**
     * News about chats: a new conversation, or a wish somebody mentioned in one.
     * @param {() => boolean} alert sends the alert and tells whether it was accepted
     * @returns {boolean} whether the owner got it
     */
    chat(alert) {
      run();
      const { now, chat, chatPausedUntil } = read();
      if (chatPausedUntil > now) return false;
      const burst = chat.filter((t) => t > now - CHAT_ALERT_WINDOW_MS).length >= CHAT_ALERTS_PER_WINDOW;
      if (!burst && chat.length < CHAT_ALERTS_PER_DAY) {
        const accepted = alert();
        if (accepted) write({ chat: [...chat, now] });
        return accepted;
      }
      const until = burst ? now + CHAT_ALERT_PAUSE_MS : chat[chat.length - CHAT_ALERTS_PER_DAY] + DAY_MS;
      write({ chatPausedUntil: until });
      const minutes = Math.max(1, Math.round((until - now) / MINUTE_MS));
      const length = minutes < 120 ? counted(minutes, 'minute', 'minutes') : `${Math.round(minutes / 60)} hours`;
      const why = burst ? `more than ${CHAT_ALERTS_PER_WINDOW} alerts in ${CHAT_ALERT_WINDOW_MS / MINUTE_MS} minutes`
        : `more than ${CHAT_ALERTS_PER_DAY} alerts in 24 hours`;
      send({
        subject: 'Alerts about new chats are paused',
        text: `Many new chats at once (${why}). To keep your phone usable, alerts about new chats are paused for `
          + `${length}. You still hear about orders and about everybody who asks for a person. Nothing is lost: `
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
      const { now, handoffs, waiting } = read();
      const isCounted = handoffs.some(([known]) => known === id);
      if (isCounted || handoffs.length < HANDOFFS_PER_WINDOW) {
        const accepted = alert();
        if (accepted) write({ waiting: waiting.filter((other) => other !== id) });
        if (accepted && !isCounted) write({ handoffs: [...handoffs, [id, now]] });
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
      const { now, leads, held } = read();
      if (leads.length < LEAD_ALERTS_PER_DAY) {
        if (alert()) write({ leads: [...leads, now] });
        return;
      }
      if (held.some(([t, i]) => t === type && i === id)) return;
      write({ held: [...held, [type, id]] });
      run();
    },
  };
}

/* ------------------------------------------------------------------------------- confirmations */

/** Anybody can type somebody else's address into the form or the chat, and the confirmation goes there. */
export const CONFIRMATIONS_PER_HOUR = 20;
export const CONFIRMATIONS_PER_DAY = 100;

const CONFIRMATIONS_KEY = 'internal.notify.confirmations';

/** Counts the confirmations to customers of the last 24 hours and those that were held back. @param {App} app */
export function createConfirmationLimit({ settings, clock }) {
  const read = () => {
    const now = clock.now();
    const saved = settings.get(CONFIRMATIONS_KEY, null);
    /** @type {number[]} */
    const times = isPlainObject(saved) && Array.isArray(saved.times)
      ? saved.times.filter((/** @type {any} */ t) => typeof t === 'number' && t <= now && t > now - DAY_MS) : [];
    return { now, times, held: isPlainObject(saved) && Number.isInteger(saved.held) ? Number(saved.held) : 0 };
  };
  return {
    mayConfirm() {
      const { now, times } = read();
      return times.length < CONFIRMATIONS_PER_DAY
        && times.filter((t) => t > now - HOUR_MS).length < CONFIRMATIONS_PER_HOUR;
    },
    count() {
      const { now, times, held } = read();
      settings.set(CONFIRMATIONS_KEY, { times: [...times, now], held });
    },
    hold() {
      const { times, held } = read();
      settings.set(CONFIRMATIONS_KEY, { times, held: held + 1 });
    },
    held: () => read().held,
    clearHeld() {
      settings.set(CONFIRMATIONS_KEY, { times: read().times, held: 0 });
    },
  };
}
