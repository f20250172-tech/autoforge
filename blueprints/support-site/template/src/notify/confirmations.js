// @ts-check
/**
 * How many confirmations may go to customers (SPEC §7 "Confirmation ceiling").
 *
 * Anybody can type somebody else's address into the form or the chat, and the confirmation goes there. So there is a
 * share for whoever asks and for whoever receives, before the ceilings of the whole site: one sender alone cannot use
 * them up. Orders have a ceiling of their own and are never forgotten: a confirmation that is held back waits and is
 * sent when there is room, and the owner reads which orders wait.
 *
 * Hard bounds for any 24 hours: ENQUIRIES_PER_DAY + ORDERS_PER_DAY confirmations for the whole site,
 * PER_REQUESTER_PER_DAY caused by one internet address, PER_RECIPIENT_PER_DAY to one phone number or e-mail address.
 *
 * The state lives in the settings table and holds times and record numbers only; addresses are looked up when needed.
 */
import { isPlainObject } from '../util.js';
import { canonicalPhone } from '../whatsapp/phone.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {'interest' | 'order'} ConfirmedType */
/** @typedef {[number, ConfirmedType, number]} SentConfirmation   time, type and number of the record */
/** @typedef {{ requester: string | null, recipients: string[] }} Parties */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Enquiries, whole site. */
export const ENQUIRIES_PER_HOUR = 20;
export const ENQUIRIES_PER_DAY = 100;
/** Orders, whole site. */
export const ORDERS_PER_DAY = 100;
/** Both together, per internet address of the sender. */
export const PER_REQUESTER_PER_HOUR = 5;
export const PER_REQUESTER_PER_DAY = 10;
/** Both together, per phone number or e-mail address of the recipient. */
export const PER_RECIPIENT_PER_DAY = 3;
/** "Thank you for your order" makes no sense any later. The owner was told that this one waits. */
export const QUEUE_KEEP_MS = 3 * DAY_MS;

export const CONFIRMATIONS_KEY = 'internal.notify.confirmations';

/** @param {App} app */
export function createConfirmationLimit({ db, settings, clock, log }) {
  const read = () => {
    const now = clock.now();
    const saved = settings.get(CONFIRMATIONS_KEY, null);
    const state = isPlainObject(saved) ? saved : {};
    /** @param {unknown} value @returns {any[]} */
    const list = (value) => (Array.isArray(value) ? value : []);
    return {
      now,
      sent: /** @type {SentConfirmation[]} */ (list(state.sent)
        .filter((item) => Array.isArray(item) && item[0] <= now && item[0] > now - DAY_MS)),
      /** Enquiries whose confirmation was left out since the last summary. */
      held: Number.isInteger(state.held) ? Number(state.held) : 0,
      /** Orders that wait for their confirmation: number and time. */
      queue: /** @type {[number, number][]} */ (list(state.queue).filter(Array.isArray)),
      /** Those of them that the owner has not read about. */
      unreported: /** @type {number[]} */ (list(state.unreported).filter(Number.isSafeInteger)),
      /** Orders for which there was no room for so long that the confirmation was given up, not reported yet. */
      lost: /** @type {number[]} */ (list(state.lost).filter(Number.isSafeInteger)),
    };
  };
  /** @param {Partial<ReturnType<typeof read>>} change */
  const write = (change) => {
    const { now: _, ...state } = { ...read(), ...change };
    settings.set(CONFIRMATIONS_KEY, state);
  };

  /**
   * Who asked for the confirmation of a record, and who gets it.
   * @param {ConfirmedType} type @param {any} row of `interests` or `orders` @returns {Parties}
   */
  const partiesOf = (type, row) => {
    if (!row) return { requester: null, recipients: [] };
    const interest = type === 'interest' ? row
      : row.interest_id && db.get('SELECT * FROM interests WHERE id = ?', row.interest_id);
    const customer = row.contact_bound ? null
      : db.get('SELECT phone, email, wa_user_id FROM customers WHERE id = ?', row.customer_id ?? null);
    const phone = customer ? customer.phone : row.contact_phone;
    const userId = customer ? customer.wa_user_id : row.contact_wa_user_id;
    const recipients = [phone && `phone:${canonicalPhone(phone)}`, userId && `user:${userId}`,
      (customer ? customer.email : row.contact_email) && `mail:${customer ? customer.email : row.contact_email}`]
      .filter(Boolean);
    const visitor = interest?.visitor_id;
    // Who writes on WhatsApp has shown the own address, and it is the only one that gets something.
    const requester = visitor
      ? `ip:${db.get('SELECT ip_hash FROM visitors WHERE id = ?', visitor)?.ip_hash || visitor}`
      : interest?.source_channel === 'whatsapp' ? recipients[0] ?? null : null;
    return { requester, recipients };
  };

  /** What was sent, with the people behind it. */
  const resolved = () => read().sent.map(([at, type, id]) => ({
    at, type, ...partiesOf(type, db.get(`SELECT * FROM ${type === 'order' ? 'orders' : 'interests'} WHERE id = ?`, id)),
  }));

  /** @param {ReturnType<typeof resolved>} sent @param {ConfirmedType} type @param {any} row */
  const hasRoom = (sent, type, row) => {
    const hourAgo = clock.now() - HOUR_MS;
    const own = sent.filter((item) => item.type === type);
    if (own.length >= (type === 'order' ? ORDERS_PER_DAY : ENQUIRIES_PER_DAY)) return false;
    if (type === 'interest' && own.filter(({ at }) => at > hourAgo).length >= ENQUIRIES_PER_HOUR) return false;
    const { requester, recipients } = partiesOf(type, row);
    if (requester !== null) {
      const same = sent.filter((item) => item.requester === requester);
      if (same.length >= PER_REQUESTER_PER_DAY
        || same.filter(({ at }) => at > hourAgo).length >= PER_REQUESTER_PER_HOUR) return false;
    }
    return recipients.every((recipient) => (
      sent.filter((item) => item.recipients.includes(recipient)).length < PER_RECIPIENT_PER_DAY));
  };

  return {
    /** @param {ConfirmedType} type @param {any} row the enquiry or order */
    mayConfirm: (type, row) => hasRoom(resolved(), type, row),

    /** @param {ConfirmedType} type @param {number} id */
    count(type, id) {
      const { now, sent } = read();
      write({ sent: [...sent, [now, type, id]] });
    },

    /** The confirmation of an enquiry is left out: the page has said the same already. */
    hold() {
      write({ held: read().held + 1 });
    },

    /** The confirmation of an order waits. @param {number} id */
    postpone(id) {
      const { now, queue, unreported } = read();
      if (queue.some(([known]) => known === id)) return;
      write({ queue: [...queue, [id, now]], unreported: [...unreported, id] });
    },

    /**
     * Send what waits and has room now. Those of one sender or recipient do not stand in the way of others.
     * @param {(id: number) => void} send   sends and counts the confirmation of an order, or finds out that nobody
     *   needs it any more
     */
    sendWaiting(send) {
      const { now, queue } = read();
      if (queue.length === 0) return;
      let sent = resolved();
      for (const [id, at] of queue) {
        const row = db.get('SELECT * FROM orders WHERE id = ?', id);
        const expired = at <= now - QUEUE_KEEP_MS;
        if (expired) {
          log.warn('The confirmation of an order was not sent: there was no room for three days', { id });
          write({ lost: [...read().lost, id], unreported: read().unreported.filter((other) => other !== id) });
        } else if (row && !hasRoom(sent, 'order', row)) continue;
        write({ queue: read().queue.filter(([other]) => other !== id) });
        if (expired || !row) continue;
        const before = read().sent.length;
        send(id);
        if (read().sent.length === before) continue;
        sent = resolved();
        write({ unreported: read().unreported.filter((other) => other !== id) }); // the owner need not care any more
      }
    },

    /** For the summary to the owner. */
    report() {
      const { held, unreported, lost } = read();
      return { held, orders: unreported, lost };
    },

    /** The owner has read about these. @param {{ held: number, orders: number[], lost: number[] }} reported */
    reported({ held, orders, lost }) {
      const state = read();
      write({
        held: Math.max(0, state.held - held),
        unreported: state.unreported.filter((id) => !orders.includes(id)),
        lost: state.lost.filter((id) => !lost.includes(id)),
      });
    },
  };
}
