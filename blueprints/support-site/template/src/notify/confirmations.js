// @ts-check
/**
 * How many confirmations may go to customers (SPEC §7 "Limits for confirmations").
 *
 * Anybody can type somebody else's address into the form or the chat, and the confirmation goes there. So there is a
 * share for whoever asks (one internet connection, networks.js) and for whoever receives, before the ceilings of the
 * whole site: one sender alone cannot use up what everybody needs. Orders have ceilings of their own and are never
 * forgotten: a confirmation that is held back waits and is sent when there is room, one per source in turn, and the
 * owner reads which orders wait.
 *
 * What everybody gets: the confirmation of the first FIRST_ORDERS orders of a source in 24 hours goes out at once,
 * whatever other sources do, until ORDER_SOURCES_PER_DAY different sources had one that day.
 *
 * What anybody can cause at most in 24 hours: one source PER_REQUESTER_PER_DAY (10) confirmations, and the first orders
 * besides when it sent enquiries before (13); all together
 * ENQUIRIES_PER_DAY (100) for enquiries, and for orders FIRST_ORDERS for each of ORDER_SOURCES_PER_DAY sources plus
 * MORE_ORDERS_PER_DAY further ones (400). One phone number or e-mail address gets PER_RECIPIENT_PER_DAY (5), and no more
 * than PER_RECIPIENT_FROM_ONE (3) of them because of the same source.
 *
 * The state lives in the settings table and holds times and record numbers only; addresses are looked up when needed.
 */
import { isPlainObject } from '../util.js';
import { canonicalPhone } from '../whatsapp/phone.js';
import { createSources, hasOrderedBefore, takeTurns } from './networks.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {'interest' | 'order'} ConfirmedType */
/** @typedef {[number, ConfirmedType, number]} SentConfirmation   time, type and number of the record */
/** @typedef {{ requester: string, recipients: string[] }} Parties */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Enquiries, whole site. */
export const ENQUIRIES_PER_HOUR = 20;
export const ENQUIRIES_PER_DAY = 100;
/** Orders: those that count as the first ones of their source, and how many sources may have such a day. */
export const FIRST_ORDERS = 3;
export const ORDER_SOURCES_PER_DAY = 100;
/** Orders, whole site: all beyond the first ones of a source. */
export const MORE_ORDERS_PER_DAY = 100;
/** Enquiries and orders together, per source (internet connection, or number on WhatsApp). */
export const PER_REQUESTER_PER_HOUR = 5;
export const PER_REQUESTER_PER_DAY = 10;
/** Both together, per phone number or e-mail address of the recipient. */
export const PER_RECIPIENT_PER_DAY = 5;
/** One stranger alone must not use up what somebody can get. */
export const PER_RECIPIENT_FROM_ONE = 3;
/** "Thank you for your order" makes no sense any later. The owner was told that this one waits. */
export const QUEUE_KEEP_MS = 3 * DAY_MS;

export const CONFIRMATIONS_KEY = 'internal.notify.confirmations';

/** @param {App} app */
export function createConfirmationLimit({ db, settings, clock, log }) {
  const sourceOf = createSources(db);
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
   * @param {ConfirmedType} type @param {number} id @param {any} row of `interests` or `orders` @returns {Parties}
   */
  const partiesOf = (type, id, row) => {
    const requester = sourceOf(type, id);
    if (!row) return { requester, recipients: [] };
    const customer = row.contact_bound ? null
      : db.get('SELECT phone, email, wa_user_id FROM customers WHERE id = ?', row.customer_id ?? null);
    const phone = customer ? customer.phone : row.contact_phone;
    const userId = customer ? customer.wa_user_id : row.contact_wa_user_id;
    const recipients = [phone && `phone:${canonicalPhone(phone)}`, userId && `user:${userId}`,
      (customer ? customer.email : row.contact_email) && `mail:${customer ? customer.email : row.contact_email}`]
      .filter(Boolean);
    return { requester, recipients };
  };

  /** What was sent, with the people behind it. */
  const resolved = () => read().sent.map(([at, type, id]) => ({
    at, type, ...partiesOf(type, id, db.get(`SELECT * FROM ${type === 'order' ? 'orders' : 'interests'} WHERE id = ?`, id)),
  }));

  /** @param {ReturnType<typeof resolved>} sent @param {ConfirmedType} type @param {any} row */
  const hasRoom = (sent, type, row) => {
    const hourAgo = clock.now() - HOUR_MS;
    const { requester, recipients } = partiesOf(type, row.id, row);
    const same = sent.filter((item) => item.requester === requester);
    const isBusy = same.length >= PER_REQUESTER_PER_DAY
      || same.filter(({ at }) => at > hourAgo).length >= PER_REQUESTER_PER_HOUR;
    const own = sent.filter((item) => item.type === type);
    if (type === 'interest') {
      if (isBusy || own.length >= ENQUIRIES_PER_DAY
        || own.filter(({ at }) => at > hourAgo).length >= ENQUIRIES_PER_HOUR) return false;
    } else {
      /** How many each source had. @type {Map<string, number>} */
      const perSource = new Map();
      for (const item of own) perSource.set(item.requester, (perSource.get(item.requester) ?? 0) + 1);
      const mine = perSource.get(requester) ?? 0;
      const others = [...perSource.values()].reduce((sum, n) => sum + Math.max(0, n - FIRST_ORDERS), 0);
      // The first ones do not even wait because of enquiries from the same office.
      if (mine >= FIRST_ORDERS ? isBusy || others >= MORE_ORDERS_PER_DAY
        : mine === 0 && perSource.size >= ORDER_SOURCES_PER_DAY) return false;
    }
    return recipients.every((recipient) => {
      const got = sent.filter((item) => item.recipients.includes(recipient));
      return got.length < PER_RECIPIENT_PER_DAY
        && got.filter((item) => item.requester === requester).length < PER_RECIPIENT_FROM_ONE;
    });
  };

  return {
    /** @param {ConfirmedType} type @param {any} row the enquiry or order */
    mayConfirm: (type, row) => hasRoom(resolved(), type, row),

    /** @param {ConfirmedType} type @param {number} id */
    count(type, id) {
      const { now, sent } = read();
      write({ sent: [...sent, [now, type, id]] });
    },

    /**
     * An enquiry has other addresses from now on. What was confirmed before went to those that it had taken over from an
     * earlier enquiry, so it goes on counting for the people behind that one. @param {number} id @param {number} from
     */
    rebound(id, from) {
      write({ sent: read().sent.map(([at, type, known]) => [at, type, type === 'interest' && known === id ? from : known]) });
    },

    /** The confirmation of an enquiry is left out: the page has said the same already. */
    hold() {
      write({ held: read().held + 1 });
    },

    /** Whether the confirmation of this order waits for room, so that the page can say so. @param {number} id */
    isPostponed: (id) => read().queue.some(([known]) => known === id),

    /** The confirmation of an order waits. @param {number} id */
    postpone(id) {
      const { now, queue, unreported } = read();
      if (queue.some(([known]) => known === id)) return;
      write({ queue: [...queue, [id, now]], unreported: [...unreported, id] });
    },

    /**
     * Send what waits and has room now: one per source in turn, customers with earlier orders first. Those of one sender
     * or recipient do not stand in the way of others.
     * @param {(id: number) => void} send   sends and counts the confirmation of an order, or finds out that nobody
     *   needs it any more
     */
    sendWaiting(send) {
      const { now, queue } = read();
      if (queue.length === 0) return;
      const inTurn = takeTurns(queue, ([id]) => sourceOf('order', id))
        .map(({ item, turn }) => ({ item, turn, known: hasOrderedBefore(db, 'orders', item[0], now) }))
        .sort((a, b) => a.turn - b.turn || Number(b.known) - Number(a.known) || a.item[1] - b.item[1]);
      let sent = resolved();
      for (const { item: [id, at] } of inTurn) {
        const row = db.get('SELECT * FROM orders WHERE id = ?', id);
        const expired = at <= now - QUEUE_KEEP_MS;
        if (row && !expired && !hasRoom(sent, 'order', row)) continue;
        write({ queue: read().queue.filter(([other]) => other !== id) });
        if (row && expired) {
          log.warn('The confirmation of an order was not sent: there was no room for three days', { id });
          write({ lost: [...read().lost, id] });
        }
        const before = read().sent.length;
        if (row && !expired) send(id);
        // Sent, given up or not needed any more: in none of these cases does it wait.
        write({ unreported: read().unreported.filter((other) => other !== id) });
        if (read().sent.length !== before) sent = resolved();
      }
    },

    /**
     * For the summary to the owner. @param {(id: number) => boolean} isNeeded whether the customer of this order still
     *   lacks a message about it
     */
    report(isNeeded) {
      const { held, unreported, lost } = read();
      return { held, orders: unreported.filter(isNeeded), lost: lost.filter(isNeeded) };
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
