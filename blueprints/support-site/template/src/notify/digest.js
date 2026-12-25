// @ts-check
/**
 * Summaries for the owner (SPEC §7): the hourly digest and the optional daily one.
 *
 * What was already reported is remembered as the id of the last event in `event_log`, together with the time. Ids only
 * grow, so neither a restart nor a corrected computer clock can report the same event twice. The position is stored
 * BEFORE the message is handed over: a crash in between loses one summary instead of repeating it.
 */
import { formatDateTime, isPlainObject } from '../util.js';
import { ellipsize, MAX_CHARS, oneLine } from './templates.js';

/** @typedef {import('../app.js').App} App */

/**
 * @typedef {{ visitors: number, chats: number, interests: number, orders: number, handoffs: number }} Counts
 * @typedef {{ at: number, eventId: number }} Boundary   everything up to `eventId` was reported at `at`
 *
 * @typedef {{ id: number, code: string }} NamedOrder
 * @typedef {{ held: number, orders: NamedOrder[], lost: NamedOrder[] }} Unconfirmed
 *   `held`: enquiries whose confirmation was left out; `orders`: those whose confirmation waits; `lost`: those whose
 *   confirmation waited too long and is not sent any more
 *
 * @typedef {object} DigestOptions
 * @property {(text: string, subject: string) => boolean} sendOwner  whether any channel accepted the message
 * @property {() => number} overflow          visitors without an alert of their own since the last digest
 * @property {() => void} clearOverflow
 * @property {() => Unconfirmed} unconfirmed   confirmations to customers that were held back since the last summary
 * @property {(told: { held: number, orders: number[], lost: number[] }) => void} reported   the owner has read about these
 */

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Often enough to report soon after the full hour, also when the site was started at 9:55. */
export const DIGEST_CHECK_MS = 5 * 60 * 1000;

export const DIGEST_KEY = 'internal.notify.digest';
export const DAILY_KEY = 'internal.notify.daily';

const COUNTED = /** @type {const} */ ({
  'visitor.new': 'visitors',
  'chat.started': 'chats',
  'interest.created': 'interests',
  'order.created': 'orders',
  'chat.handoff': 'handoffs',
});

/** Orders named in one summary; the others follow in the next one. */
const MAX_NAMED = 20;

const LABELS = /** @type {const} */ ([
  ['visitors', 'New visitors'],
  ['chats', 'Chats started'],
  ['handoffs', 'Asked for a person'],
  ['interests', 'New enquiries'],
  ['orders', 'New orders'],
]);

/**
 * @param {Counts} counts
 * @param {{ business: string, period: string, publicUrl: string, overflow?: number,
 *   unconfirmed?: number, waitingOrders?: string[], lostOrders?: string[] }} options   the orders by their codes
 * @returns {string | null} null when nothing happened
 */
export function renderDigest(counts, {
  business, period, publicUrl, overflow = 0, unconfirmed = 0, waitingOrders = [], lostOrders = [],
}) {
  const lines = LABELS.filter(([key]) => counts[key] > 0).map(([key, label]) => `${label}: ${counts[key]}`);
  if (lines.length + waitingOrders.length + lostOrders.length === 0 && overflow === 0 && unconfirmed === 0) return null;
  /** @param {string[]} codes */
  const named = (codes) => codes.slice(0, MAX_NAMED).join(', ')
    + (codes.length > MAX_NAMED ? ` (${codes.length - MAX_NAMED} more in the next summary)` : '');
  return ellipsize([
    `${oneLine(business, 60)}: ${period}`,
    ...lines,
    ...(overflow > 0 ? [`Visitors without an alert of their own: ${overflow}`] : []),
    ...(unconfirmed > 0 ? [`Confirmations to customers held back, because there were too many: ${unconfirmed}`] : []),
    ...(waitingOrders.length > 0 ? [`Confirmations of these orders wait until there is room, because there were too `
      + `many: ${named(waitingOrders)}`] : []),
    ...(lostOrders.length > 0 ? ['Confirmations of these orders were never sent, because there was no room for three '
      + `days. Please write to the customers yourself: ${named(lostOrders)}`] : []),
    `${publicUrl}/admin/#/overview`,
  ].join('\n'), MAX_CHARS);
}

/** Calendar day in the server's time zone, sortable as text. @param {number} ms */
function localDay(ms) {
  const date = new Date(ms);
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * @param {App} app
 * @param {DigestOptions} options
 */
export function createDigest(app, { sendOwner, overflow, clearOverflow, unconfirmed, reported }) {
  const { db, clock, config, settings } = app;

  /** @param {string} sql @param {number[]} params */
  const eventId = (sql, ...params) => Number(db.get(`SELECT max(id) AS id FROM event_log ${sql}`, ...params)?.id ?? 0);

  /** @param {number} after @param {number} upTo @returns {Counts} */
  const count = (after, upTo) => {
    /** @type {Counts} */
    const counts = { visitors: 0, chats: 0, interests: 0, orders: 0, handoffs: 0 };
    const rows = db.all(
      'SELECT type, count(*) AS n FROM event_log WHERE id > ? AND id <= ? GROUP BY type', after, upTo,
    );
    for (const { type, n } of rows) {
      if (Object.hasOwn(COUNTED, type)) counts[COUNTED[/** @type {keyof typeof COUNTED} */ (type)]] = n;
    }
    return counts;
  };

  /** @param {string} key @returns {(Boundary & { day?: string }) | null} */
  const readBoundary = (key) => {
    const value = settings.get(key, null);
    return isPlainObject(value) && Number.isFinite(value.at) && Number.isInteger(value.eventId)
      ? /** @type {any} */ (value) : null;
  };

  const business = config.business.name;

  /** @param {Unconfirmed} state */
  const shown = ({ held, orders, lost }) => ({
    unconfirmed: held, waitingOrders: orders.map(({ code }) => code), lostOrders: lost.map(({ code }) => code),
  });
  /** @param {NamedOrder[]} orders */
  const firstIds = (orders) => orders.slice(0, MAX_NAMED).map(({ id }) => id);
  /** @param {Unconfirmed} state */
  const told = ({ held, orders, lost }) => reported({ held, orders: firstIds(orders), lost: firstIds(lost) });

  /** Without a starting point, the first digest would report everything that ever happened. */
  const begin = () => {
    if (!readBoundary(DIGEST_KEY)) settings.set(DIGEST_KEY, { at: clock.now(), eventId: eventId('') });
  };

  /** @returns {boolean} whether a digest was sent */
  const hourly = () => {
    const now = clock.now();
    const last = readBoundary(DIGEST_KEY);
    if (!last) {
      begin();
      return false;
    }
    if (Math.floor(now / HOUR_MS) === Math.floor(last.at / HOUR_MS)) return false;
    if (now < last.at) {
      // The clock was set back: "since …" would name a time in the future. The events stay for the next digest.
      settings.set(DIGEST_KEY, { at: now, eventId: last.eventId });
      return false;
    }
    const upTo = Math.max(last.eventId, eventId(''));
    settings.set(DIGEST_KEY, { at: now, eventId: upTo });
    const waiting = overflow();
    const held = unconfirmed();
    const wanted = settings.effective('notifications').owner.newVisitor === 'digest';
    if (!wanted && waiting === 0 && held.held + held.orders.length + held.lost.length === 0) return false;
    const since = formatDateTime(last.at, config.business.locale, now - last.at < DAY_MS
      ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
    const body = renderDigest(count(last.eventId, upTo), {
      business, publicUrl: app.publicUrl, period: `since ${since}`, overflow: waiting,
      ...shown(held),
    });
    if (body === null) return false;
    clearOverflow();
    const accepted = sendOwner(body, `Summary since ${since} – ${business}`);
    if (accepted) told(held);
    return accepted;
  };

  /** @returns {number | null} local hour 0–23, null = off */
  const dailyHour = () => settings.effective('notifications').dailySummaryHour ?? null;

  /** @returns {boolean} whether a daily summary was sent */
  const daily = () => {
    const hour = dailyHour();
    const now = clock.now();
    const today = localDay(now);
    const last = readBoundary(DAILY_KEY);
    if (hour === null) {
      if (settings.get(DAILY_KEY, null) !== null) settings.set(DAILY_KEY, null);
      return false;
    }
    const due = new Date(now).getHours() >= hour;
    if (!last || last.at > now + DAY_MS) {
      // Just switched on: start with the next time the hour comes, and report the 24 hours before that.
      const day = due ? today : '';
      settings.set(DAILY_KEY, { at: now, day, eventId: eventId('WHERE ts < ?', now - DAY_MS) });
      return false;
    }
    if (!due || today <= (last.day ?? '')) return false;
    const upTo = Math.max(last.eventId, eventId(''));
    // Switched on in the evening for the next morning: `eventId` is then older than a day.
    const after = Math.max(last.eventId, eventId('WHERE ts < ?', Math.min(last.at, now - DAY_MS)));
    settings.set(DAILY_KEY, { at: now, day: today, eventId: upTo });
    const held = unconfirmed();
    const body = renderDigest(count(after, upTo), {
      business, publicUrl: app.publicUrl, period: 'daily summary', ...shown(held),
    });
    const accepted = body !== null && sendOwner(body, `Daily summary – ${business}`);
    if (accepted) told(held);
    return accepted;
  };

  return {
    begin,
    hourly,
    daily,
    /** Both checks; the job calls this. */
    run() {
      return { hourly: hourly(), daily: daily() };
    },
  };
}
