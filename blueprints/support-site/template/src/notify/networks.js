// @ts-check
/**
 * Where something came from, for limits that are counted per source (SPEC §7 "One source").
 *
 * A source is the internet connection of the visitor, or the WhatsApp number that wrote. For IPv6 the /48 counts, not
 * only the /64: one ordinary customer of many providers has 65,536 of the smaller networks. Every address of a /64 lies
 * in the /48, so the count of the wide network is always the higher one and the only one that is needed.
 * What the team enters, and everything whose origin is not known, is a source of its own.
 */
import { canonicalPhone } from '../whatsapp/phone.js';

/** @typedef {'order' | 'interest' | 'chat'} SourceType */

/** Sources of records do not change; more than enough for the busiest day. */
const MAX_KNOWN = 20_000;

/** @param {import('../db.js').Db} db */
export function createSources(db) {
  /** @type {Map<string, string>} */
  const known = new Map();

  /** @param {string | null | undefined} id visitor */
  const ofVisitor = (id) => {
    if (!id) return null;
    const row = db.get('SELECT ip_hash, ip_wide_hash FROM visitors WHERE id = ?', id);
    return `net:${row?.ip_wide_hash || row?.ip_hash || id}`;
  };
  /** @param {string | null | undefined} phone @param {string | null | undefined} userId */
  const ofWhatsapp = (phone, userId) => (phone ? `wa:${canonicalPhone(String(phone))}` : userId ? `wa:${userId}` : null);

  /** @param {number | null | undefined} id conversation */
  const ofChat = (id) => {
    const row = db.get('SELECT channel, visitor_id, wa_phone, wa_user_id FROM conversations WHERE id = ?', id ?? null);
    if (!row) return null;
    return row.channel === 'whatsapp' ? ofWhatsapp(row.wa_phone, row.wa_user_id) : ofVisitor(row.visitor_id);
  };
  /** @param {number | null | undefined} id enquiry */
  const ofInterest = (id) => {
    const row = db.get('SELECT visitor_id, conversation_id, source_channel, contact_phone, contact_wa_user_id '
      + 'FROM interests WHERE id = ?', id ?? null);
    if (!row || row.source_channel === 'admin') return null;
    return row.source_channel === 'whatsapp'
      ? ofChat(row.conversation_id) ?? ofWhatsapp(row.contact_phone, row.contact_wa_user_id)
      : ofVisitor(row.visitor_id);
  };
  /** @param {number} id */
  const ofOrder = (id) => {
    const row = db.get('SELECT interest_id, (SELECT created_by FROM order_events WHERE order_id = orders.id '
      + 'ORDER BY id LIMIT 1) AS made_by FROM orders WHERE id = ?', id);
    return !row || row.made_by === 'admin' || row.made_by === 'owner_whatsapp' ? null : ofInterest(row.interest_id);
  };

  /** @param {SourceType} type @param {number} id number of the record @returns {string} */
  return (type, id) => {
    const key = `${type}:${id}`;
    let source = known.get(key);
    if (source === undefined) {
      source = (type === 'order' ? ofOrder(id) : type === 'interest' ? ofInterest(id) : ofChat(id)) ?? key;
      if (known.size >= MAX_KNOWN) known.clear();
      known.set(key, source);
    }
    return source;
  };
}

/**
 * One entry per source in turn, so that whoever sends a hundred does not stand in front of everybody else.
 * @template T
 * @param {T[]} items in the order in which those of one source count
 * @param {(item: T) => string} sourceOf
 * @returns {{ item: T, turn: number }[]} in the given order; whoever has turn 0 comes before all with turn 1
 */
export function takeTurns(items, sourceOf) {
  /** @type {Map<string, number>} */
  const turns = new Map();
  return items.map((item) => {
    const source = sourceOf(item);
    const turn = turns.get(source) ?? 0;
    turns.set(source, turn + 1);
    return { item, turn };
  });
}

/**
 * Whether the customer of an order or enquiry ordered before. An order of the last day proves nothing: whoever floods
 * the form has some of those.
 * @param {import('../db.js').Db} db @param {'orders' | 'interests'} table @param {number} id @param {number} now
 */
export const hasOrderedBefore = (db, table, id, now) => db.get(
  `SELECT 1 AS yes FROM ${table} r JOIN orders o ON o.customer_id = r.customer_id WHERE r.id = ? AND o.created_at < ? `
    + 'LIMIT 1', id, now - 24 * 60 * 60 * 1000,
) !== undefined;
