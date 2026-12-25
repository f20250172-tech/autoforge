// @ts-check
/**
 * How many alerts may go to the owner (SPEC §7 "Alert budget").
 *
 * One rule: an event gets an alert of its own while its source and the whole site have room for one; otherwise it is
 * listed in the next bundle, one entry per source in turn. A source is an internet connection or a WhatsApp number
 * (networks.js). Nothing somebody waits for is dropped.
 *
 * What everybody gets, whatever other sources do: the first ALERTS_PER_SOURCE orders, enquiries and waiting chats of a
 * source in 24 hours are named within BUNDLE_MS, alone or in a bundle, as long as one bundle can hold one entry of each
 * source that has something new (about 60 sources in the short form that WhatsApp allows outside the 24-hour window,
 * about 300 otherwise; with more, those that came first are first).
 *
 * Reminders about chats in which the team wrote within a day have a share of the same size of their own.
 *
 * What anybody can cause at most:
 * - one source: ALERTS_PER_SOURCE (12) single alerts in 24 hours, a bundle for each of its first 12 events and 12 reminders,
 *   and a bundle once an hour for what goes beyond; what does not fit there is counted and not carried on. Together at
 *   most 12 + 12 + 12 + 24 = 60 messages.
 * - all together: ALERTS_PER_WINDOW (12) single alerts in 10 minutes and ALERTS_PER_DAY (200) in 24 hours, and a bundle
 *   every 10 minutes: at most 200 + 144 = 344 messages in 24 hours.
 * News about chats that the assistant answers may use only half of each allowance, so that what costs a stranger nothing
 * never takes the room of an order; beyond it they are only counted, in the next bundle and in the hourly summary.
 *
 * The state lives in the settings table, so that it survives a restart. It holds times and record numbers only.
 */
import { isWaiting } from '../chat/waiting.js';
import { formatCode } from '../orders.js';
import { createSources, hasOrderedBefore, takeTurns } from './networks.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('./networks.js').SourceType} SourceType */
/** @typedef {{ text: string, subject: string }} Bundle */
/** @typedef {{ order: number, interest: number, chat: number }} Counts */
/**
 * @typedef {[number, SourceType, number, 0 | 1]} Single        time, type and number of the record, whether only news
 * @typedef {[number, SourceType, number]} Counted              the same for an event within the share of its source
 * @typedef {[SourceType, number, 0 | 1, number]} Waiting       record, whether within the share of its source, time
 * @typedef {[SourceType, number, Counts]} More                 one event of a source, and how many are only counted
 */

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Per source in 24 hours: single alerts, events that are named within BUNDLE_MS, and reminders that are. */
export const ALERTS_PER_SOURCE = 12;
/** Whole site. */
export const ALERTS_PER_WINDOW = 12;
export const ALERT_WINDOW_MS = 10 * MINUTE_MS;
export const ALERTS_PER_DAY = 200;
/** News about chats may use one half of each number above. */
const NEWS_SHARE = 0.5;

export const BUNDLE_MS = 10 * MINUTE_MS;
/** When it only holds what goes beyond the share of its source. */
export const EXTRA_BUNDLE_MS = HOUR_MS;
export const MESSAGES_PER_DAY = ALERTS_PER_DAY + DAY_MS / BUNDLE_MS;
export const MESSAGES_PER_SOURCE = 3 * ALERTS_PER_SOURCE + DAY_MS / EXTRA_BUNDLE_MS;

/** Often enough for a bundle to be on time. */
export const BUNDLE_CHECK_MS = 30 * 1000;

const FLOOD_KEY = 'internal.notify.flood';
/** Nobody reads more than this at once, however much WhatsApp allows. */
const MAX_BUNDLE_CHARS = 3500;

/** @type {readonly SourceType[]} */
const TYPES = ['order', 'interest', 'chat'];

/** @param {number} count @param {string} one @param {string} many */
const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * @param {App} app
 * @param {object} deps
 * @param {(bundle: Bundle) => boolean} deps.send   whether any channel accepted the message
 * @param {(type: SourceType) => boolean} deps.wanted   whether the owner wants such alerts and can get them
 * @param {(conversationIds: number[]) => void} deps.onListed     the owner was just told that these wait
 * @param {() => number} deps.room   characters that reach the owner in one piece now
 */
export function createAlertBudgets(app, { send, wanted, onListed, room }) {
  const { settings, clock, db, log } = app;
  const sourceOf = createSources(db);

  const read = () => {
    const now = clock.now();
    const saved = settings.get(FLOOD_KEY, null) ?? {};
    /** @param {unknown} value @returns {any[]} */
    const list = (value) => (Array.isArray(value) ? value.filter(Array.isArray) : []);
    /** A time in the future means that the clock was set back; it must not count for ever. @param {any[]} item */
    const isRecent = ([at]) => typeof at === 'number' && at <= now && at > now - DAY_MS;
    return {
      now,
      singles: /** @type {Single[]} */ (list(saved.singles).filter(isRecent)),
      events: /** @type {Counted[]} */ (list(saved.events).filter(isRecent)),
      reminders: /** @type {Counted[]} */ (list(saved.reminders).filter(isRecent)),
      queue: /** @type {Waiting[]} */ (list(saved.queue)),
      more: /** @type {More[]} */ (list(saved.more)),
      news: Number.isSafeInteger(saved.news) ? Number(saved.news) : 0,
      bundleAt: typeof saved.bundleAt === 'number' && saved.bundleAt <= now ? saved.bundleAt : 0,
    };
  };
  /** @typedef {ReturnType<typeof read>} State   read once per call, changed, and saved at its end */

  /** @param {(state: State) => void} work */
  const withState = (work) => {
    const state = read();
    const before = JSON.stringify(state);
    work(state);
    if (JSON.stringify(state) === before) return;
    const { now: _, ...rest } = state;
    settings.set(FLOOD_KEY, rest);
  };

  /* ---------------------------------------------------------------------------------- what is still news */

  /** Somebody of the team has taken care of it. @param {Waiting} entry */
  const isSettled = ([type, id]) => {
    if (type === 'chat') return !isWaiting(db, id);
    return type === 'interest' && db.get('SELECT status FROM interests WHERE id = ?', id)?.status !== 'new';
  };

  /** The team wrote in this chat within a day: then its customer is no stranger who wants attention. @param {number} id */
  const teamIsIn = (id) => db.get("SELECT 1 AS yes FROM messages WHERE conversation_id = ? AND sender = 'admin' "
    + 'AND created_at > ? LIMIT 1', id, clock.now() - DAY_MS) !== undefined;

  /** Customers with earlier orders, and chats on WhatsApp: a program can hardly pretend to be one. @param {Waiting} entry */
  const isKnown = ([type, id], now = clock.now()) => {
    if (type !== 'chat') return hasOrderedBefore(db, type === 'order' ? 'orders' : 'interests', id, now);
    const chat = db.get('SELECT channel, customer_id FROM conversations WHERE id = ?', id);
    return chat?.channel === 'whatsapp' || (Boolean(chat?.customer_id) && db.get(
      'SELECT 1 AS yes FROM orders WHERE customer_id = ? AND created_at < ? LIMIT 1', chat?.customer_id ?? null,
      now - DAY_MS,
    ) !== undefined);
  };

  /* ------------------------------------------------------------------------------------------- the text */

  const page = (/** @type {string} */ path) => `${app.publicUrl}/admin/#/${path}`;
  const PAGES = /** @type {const} */ ({ order: 'orders', interest: 'leads', chat: 'inbox' });

  /** @param {number} id */
  const orderCode = (id) => {
    const code = db.get('SELECT code FROM orders WHERE id = ?', id)?.code;
    return typeof code === 'string' ? formatCode(code) : `#${id}`;
  };
  /** @param {number} id */
  const isOnWhatsapp = (id) => db.get('SELECT channel FROM conversations WHERE id = ?', id)?.channel === 'whatsapp';

  /** @param {Waiting} entry @returns {string} a line with its own link */
  const longLine = ([type, id]) => {
    const link = page(`${PAGES[type]}/${id}`);
    if (type === 'order') return `New order ${orderCode(id)}: ${link}`;
    return type === 'interest' ? `New enquiry #${id}: ${link}`
      : `Chat #${id}${isOnWhatsapp(id) ? ' on WhatsApp' : ''}: ${link}`;
  };

  /** Only codes and numbers, with one link per kind. @param {Waiting[]} entries */
  const shortLines = (entries) => TYPES.flatMap((type) => {
    const ids = entries.filter(([t]) => t === type).map(([, id]) => id);
    if (ids.length === 0) return [];
    const label = { order: 'New orders', interest: 'New enquiries', chat: 'Chats' }[type];
    const names = ids.map((id) => (type === 'order' ? orderCode(id) : `#${id}`));
    return [`${label} (${page(PAGES[type])}): ${names.join(', ')}`];
  });

  /** @param {Counts} counts */
  const inWords = ({ order, interest, chat }) => [
    order > 0 ? counted(order, 'new order', 'new orders') : '',
    interest > 0 ? counted(interest, 'new enquiry', 'new enquiries') : '',
    chat > 0 ? counted(chat, 'chat is waiting for a person', 'chats are waiting for a person') : '',
  ].filter(Boolean).join(', ');

  /** @param {Waiting[]} entries @returns {Counts} */
  const countOf = (entries) => {
    const counts = { order: 0, interest: 0, chat: 0 };
    for (const [type] of entries) counts[type]++;
    return counts;
  };

  /** Add events of a source that nobody lists any more. @param {More[]} more @param {Waiting[]} entries */
  const addMore = (more, entries) => {
    const all = new Map(more.map(([type, id, counts]) => [sourceOf(type, id), { type, id, counts: { ...counts } }]));
    for (const [type, id] of entries) {
      const source = sourceOf(type, id);
      const known = all.get(source) ?? { type, id, counts: { order: 0, interest: 0, chat: 0 } };
      known.counts[type]++;
      all.set(source, known);
    }
    return [...all.values()].map(({ type, id, counts }) => /** @type {More} */ ([type, id, counts]));
  };

  /** One message with as many of the entries as fit. @param {State} state */
  const sendBundle = (state) => {
    const { now, queue, more, news } = state;
    // Within one source: what is within its share, orders before enquiries before chats, the oldest first.
    const open = queue.filter((entry) => wanted(entry[0]) && !isSettled(entry))
      .sort((a, b) => b[2] - a[2] || TYPES.indexOf(a[0]) - TYPES.indexOf(b[0]) || a[3] - b[3]);
    const entries = takeTurns(open, ([type, id]) => sourceOf(type, id))
      .map(({ item, turn }) => ({ item, turn, known: isKnown(item, now) }))
      .sort((a, b) => a.turn - b.turn || Number(b.known) - Number(a.known) || b.item[2] - a.item[2]
        || a.item[3] - b.item[3]).map(({ item }) => item);
    if (entries.length + more.length === 0) {
      state.queue = [];
      return;
    }
    const all = countOf(entries);
    for (const [, , counts] of more) for (const type of TYPES) all[type] += counts[type];
    const title = inWords(all);
    const max = Math.min(room(), MAX_BUNDLE_CHARS);

    /** @param {number} shown @param {boolean} long */
    const compose = (shown, long) => {
      const left = entries.slice(shown);
      const dropped = addMore(more, left.filter(([, , isWithin]) => isWithin === 0));
      const follow = left.filter(([, , isWithin]) => isWithin === 1).length;
      const beyond = dropped.reduce((sum, [, , counts]) => sum + TYPES.reduce((n, type) => n + counts[type], 0), 0);
      const listed = entries.slice(0, shown);
      return [
        `${title}:`,
        ...(long ? listed.map(longLine) : shortLines(listed)),
        follow > 0 ? `${follow} more follow in the next message.` : '',
        beyond > 0 ? `And ${beyond} more from ${dropped.length === 1 ? 'the same connection'
          : `${dropped.length} connections`}: ${page('overview')}` : '',
        news > 0 ? `${counted(news, 'new chat is', 'new chats are')} answered by the assistant.` : '',
        shown + follow + beyond > 1
          ? 'Many alerts came at once, so these come together, at most one message every 10 minutes.' : '',
      ].filter(Boolean).join('\n');
    };
    const long = compose(entries.length, true).length <= max;
    let shown = entries.length;
    if (!long) {
      // The longest list that fits. Its length grows with the entries, apart from the few words about the rest.
      let low = 0;
      while (low < shown) {
        const middle = Math.ceil((low + shown) / 2);
        if (compose(middle, false).length <= max) low = middle;
        else shown = middle - 1;
      }
    }
    const accepted = send({ subject: title, text: compose(shown, long) });
    const left = entries.slice(shown);
    Object.assign(state, { bundleAt: now }, accepted
      ? { queue: left.filter(([, , isWithin]) => isWithin === 1), more: [], news: 0 } : { queue: open });
    if (!accepted) return;
    onListed(entries.slice(0, shown).filter(([type]) => type === 'chat').map(([, id]) => id));
    log.info('Alerts were sent together', { listed: shown, left: left.length });
  };

  /** Send what is due now. @param {State} state */
  const sendDue = (state) => {
    const { now, queue, more, bundleAt } = state;
    if (queue.length + more.length === 0) return;
    const isDue = queue.some(([type, , isWithin]) => isWithin === 1 && wanted(type));
    if (now - bundleAt >= (isDue ? BUNDLE_MS : EXTRA_BUNDLE_MS)) sendBundle(state);
  };

  /**
   * Whether one more alert of its own may be sent.
   * @param {State} state @param {SourceType} type @param {number} id @param {boolean} news
   */
  const hasRoom = ({ now, singles }, type, id, news) => {
    const source = sourceOf(type, id);
    /** Within the site's day, its last ten minutes, and the day of this source. @param {Single[]} some @param {number} share */
    const fits = (some, share) => some.length < ALERTS_PER_DAY * share
      && some.filter(([at]) => at > now - ALERT_WINDOW_MS).length < ALERTS_PER_WINDOW * share
      && some.filter(([, t, i]) => sourceOf(t, i) === source).length < ALERTS_PER_SOURCE * share;
    return fits(singles, 1) && (!news || fits(singles.filter(([, , , isNews]) => isNews === 1), NEWS_SHARE));
  };

  /** @param {State} state @param {SourceType} type @param {number} id @param {boolean} news @param {() => boolean} alert */
  const sendSingle = (state, type, id, news, alert) => {
    if (!hasRoom(state, type, id, news) || !alert()) return false;
    state.singles.push([state.now, type, id, news ? 1 : 0]);
    return true;
  };

  /** @param {State} state @param {SourceType} type @param {number} id @param {() => boolean} alert
   * @param {boolean} reminder */
  const take = (state, type, id, alert, reminder) => {
    const { now, queue } = state;
    const source = sourceOf(type, id);
    const used = reminder ? state.reminders : state.events;
    // Beyond the share nothing is remembered: then the share is free again when the first ones are a day old.
    const isWithin = (!reminder || teamIsIn(id))
      && used.filter(([, t, i]) => sourceOf(t, i) === source).length < ALERTS_PER_SOURCE;
    if (isWithin) used.push([now, type, id]);
    const waiting = queue.find(([t, i]) => t === type && i === id);
    if (waiting) {
      if (isWithin) waiting[2] = 1;
      return;
    }
    if (sendSingle(state, type, id, false, alert)) return;
    const extra = queue.filter(([t, i, w]) => w === 0 && sourceOf(t, i) === source).length;
    if (!isWithin && extra >= ALERTS_PER_SOURCE) state.more = addMore(state.more, [[type, id, 0, now]]);
    else queue.push([type, id, isWithin ? 1 : 0, now]);
  };

  return {
    run: () => withState(sendDue),

    /**
     * A new conversation in which the assistant answers.
     * @param {number} id conversation @param {() => boolean} alert sends the alert and tells whether it was accepted
     */
    news: (id, alert) => withState((state) => {
      if (!sendSingle(state, 'chat', id, true, alert)) state.news++;
    }),

    /**
     * An order, an enquiry, or a chat that waits for a person.
     * @param {SourceType} type @param {number} id number of the record @param {() => boolean} alert as above
     * @param {{ reminder?: boolean }} [options] `reminder`: the owner was told before that this chat waits
     */
    event: (type, id, alert, { reminder = false } = {}) => withState((state) => {
      take(state, type, id, alert, reminder);
      sendDue(state);
    }),
  };
}
