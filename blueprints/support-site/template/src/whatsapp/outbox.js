// @ts-check
/**
 * Everything that reads or writes `wa_messages`: the outbox with its worker, delivery states and the record of
 * inbound messages (SPEC §8 "Outbox").
 *
 * Life of an outgoing row: queued → sending → sent → delivered → read, or simulated (mock driver), or failed.
 * A row is claimed in the database before it is sent, so two workers can never send it twice. When the process dies
 * between claiming and recording the result nobody knows whether WhatsApp got the message; it is sent again after two
 * minutes, because a rare duplicate is better than a lost order confirmation.
 *
 * Only messages that belong together wait for each other: the parts of one text, the updates about one order, the
 * replies in one conversation. Everything else passes a message that is waiting for another attempt.
 */
import { isUniqueViolation } from '../db.js';
import { redactText } from '../log.js';
import { clamp, errorMessage, HttpError, isPlainObject, safeJsonParse, validationError } from '../util.js';
import { canonicalPhone, maskPhone, normalizePhone, phoneVariants, storedPhone } from './phone.js';

/** @typedef {import('../db.js').Row} Row */
/** @typedef {{ name: string, language?: string, params?: string[] }} WaTemplate */
/** @typedef {'owner_alert' | 'customer_update' | 'chat_reply' | 'test'} OutboundPurpose */

/**
 * @typedef {object} EnqueueInput
 * @property {string} [to]               phone number
 * @property {string} [userId]           WhatsApp user id, for people whose number is not known
 * @property {string} text
 * @property {OutboundPurpose} purpose
 * @property {{ type: string, id: number }} [related]
 * @property {number | null} [conversationId]
 * @property {WaTemplate} [template]     send this approved template; `text` is what the admin page shows
 * @property {number | null} [replaces]  id of an older message that this one makes obsolete, if it was not sent yet
 */

/**
 * What a driver must offer.
 * @typedef {object} WaDriver
 * @property {'mock' | 'cloud' | 'callmebot' | 'baileys'} name
 * @property {(handlers: DriverHandlers) => Promise<void>} start
 * @property {() => Promise<void>} stop
 * @property {() => DriverStatus} status
 * @property {(message: OutgoingMessage) => Promise<SendResult>} send   throws `DeliveryError`
 * @property {number} maxTextLength                       longer texts are split into several messages
 * @property {(message: Pick<OutgoingMessage, 'to' | 'userId' | 'purpose'>) => number} [maxTextLengthFor]
 *   when it depends on the person and the moment, such as an approved template with a short variable
 * @property {boolean} [paced]                            false: nothing leaves the machine, so no speed limit
 * @property {() => boolean} [canSend]                    default: state is `ready`
 * @property {(who: { phone: string | null, userId: string | null }) => DeliveryOutlook} [outlook]
 *   what would become of an answer to this customer now
 * @property {(messageId: string, options?: { typing?: boolean }) => Promise<void>} [markRead]
 * @property {(options: { phone: string }) => Promise<{ code: string }>} [pair]
 * @property {() => Promise<void>} [logout]
 *
 * @typedef {{ state: 'ready' | 'connecting' | 'disconnected' | 'unconfigured' | 'error', detail: string,
 *   canReceive: boolean }} DriverStatus
 * @typedef {{ problem?: string, note?: string }} DeliveryOutlook   `problem`: it cannot arrive; `note`: it takes
 *   another way than usual. Both are shown to the owner
 * @typedef {{ to: string | null, userId: string | null, text: string, template: WaTemplate | null,
 *   purpose: OutboundPurpose }} OutgoingMessage   `to` holds digits with country code
 * @typedef {{ providerId: string | null, status?: 'sent' | 'simulated', template?: WaTemplate }} SendResult
 *   `template`: the driver had to use this template instead of free text
 * @typedef {{ from?: string | null, userId?: string | null, text: string, name?: string | null,
 *   providerId?: string | null, fromOwnerDevice?: boolean, kind?: string, timestamp?: number,
 *   selfChat?: boolean }} InboundMessage
 *   `kind`: `text` or the provider's name of another type; `selfChat`: typed by the owner in "message yourself"
 * @typedef {{ providerId: string, status: string, error?: string | null }} StatusUpdate
 * @typedef {{ onInbound: (message: InboundMessage) => unknown, onStatus: (update: StatusUpdate) => unknown }}
 *   DriverHandlers
 */

/** A message could not be handed over to WhatsApp. `message` is shown to the owner. */
export class DeliveryError extends Error {
  /**
   * @param {string} message
   * @param {{ permanent?: boolean, retryDelaysMs?: readonly number[], offline?: boolean, cause?: unknown }} [options]
   *   `retryDelaysMs`: pauses after the 1st, 2nd … failed attempt, instead of the usual schedule; `offline`: there was
   *   no connection at all, so the message certainly did not arrive and all others would fail as well
   */
  constructor(message, { permanent = false, retryDelaysMs, offline = false, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'DeliveryError';
    this.permanent = permanent;
    this.retryDelaysMs = retryDelaysMs;
    this.offline = offline;
  }
}

export const RETRY_DELAYS_MS = Object.freeze([30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000]);
export const MAX_ATTEMPTS = 5;
export const WINDOW_MS = 24 * 60 * 60_000;
const STUCK_MS = 2 * 60_000;
/** Below STUCK_MS, so a send that hangs is given up before it counts as interrupted. */
const SEND_TIMEOUT_MS = 100_000;
/** "Your order is ready" must not arrive days late, when a connection comes back at last. */
const EXPIRE_MS = 24 * 60 * 60_000;
/** Without a connection the whole queue waits this long. */
const OFFLINE_PAUSE_MS = 60_000;
const GLOBAL_GAP_MS = 1000;
const BURST = 5;
const REFILL_MS = 6000;
const MAX_TEXT = 20_000;
const MAX_EARLY_STATUSES = 500;
const ERASED = 'anonymized';
const MAX_ERROR = 600;
const SEND_AGAIN = 'Send it again from the WhatsApp page.';
const PURPOSES = ['owner_alert', 'customer_update', 'chat_reply', 'test'];
const RANK = /** @type {Record<string, number>} */ ({ sent: 1, delivered: 2, read: 3 });

/**
 * Split a long text at paragraph, line, sentence or word boundaries, in that order of preference.
 * @param {string} text
 * @param {number} max   characters per part
 * @returns {string[]}   at least one part; nothing but white space at the cuts is lost
 */
export function splitText(text, max) {
  /** @type {string[]} */
  const parts = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    const least = Math.floor(max / 3); // a tiny first part reads worse than a cut inside a paragraph
    let cut = head.lastIndexOf('\n\n');
    if (cut < least) cut = head.lastIndexOf('\n');
    if (cut < least) cut = lastSentenceEnd(head);
    if (cut < least) cut = head.search(/\s\S*$/);
    if (cut < least) {
      cut = max;
      // Never cut a surrogate pair (emoji) in half.
      if (/[\ud800-\udbff]/.test(rest[cut - 1]) && /[\udc00-\udfff]/.test(rest[cut])) cut--;
    }
    if (cut < 1) cut = max;
    const part = rest.slice(0, cut).trimEnd();
    if (part) parts.push(part);
    rest = rest.slice(cut).trimStart();
  }
  if (rest || parts.length === 0) parts.push(rest);
  return parts;
}

/** @param {string} text @returns {number} position after the last sentence that is followed by white space */
function lastSentenceEnd(text) {
  let end = -1;
  for (const match of text.matchAll(/[.!?…。！？](?=\s)/g)) end = match.index + match[0].length;
  return end;
}

/** What happens next must stay readable however long the explanation is. @param {string} text @param {string} ending */
function withEnding(text, ending) {
  const cause = text.trim().slice(0, MAX_ERROR - ending.length - 2);
  return `${cause}${/[.!?]$/.test(cause) ? '' : '.'} ${ending}`;
}

/** @param {Row} row @returns {Row} */
function toMessage(row) {
  return { ...row, template: safeJsonParse(row.template, null) };
}

/** @param {unknown} value @returns {WaTemplate | null} */
function checkTemplate(value) {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value) || typeof value.name !== 'string' || !/^[A-Za-z0-9_-]{1,512}$/.test(value.name)) {
    throw validationError({ template: 'Give the name of an approved template.' });
  }
  const params = Array.isArray(value.params) ? value.params.map((param) => String(param ?? '')) : [];
  return { name: value.name, params, ...(value.language ? { language: String(value.language) } : {}) };
}

/**
 * @param {object} deps
 * @param {import('../db.js').Db} deps.db
 * @param {{ now(): number }} deps.clock
 * @param {import('../log.js').Logger} deps.log
 * @param {import('../events.js').EventBus} deps.bus
 * @param {() => WaDriver} deps.getDriver
 * @param {() => string} deps.defaultCountry
 * @param {(who: { phone: string | null, userId: string | null }, about: { type: string, id: number } | null) =>
 *   boolean} deps.mayWriteTo   whether this person agreed to messages, at all or about this record
 * @param {(ms: number) => void} deps.wakeIn          call processOutbox again after that time
 * @param {(message: Row) => void} [deps.onSent]      after a message left; must not throw
 */
export function createOutbox({ db, clock, log, bus, getDriver, defaultCountry, mayWriteTo, wakeIn, onSent }) {
  /** @type {Promise<{ sent: number, failed: number }> | null} */
  let running = null;
  /** Rows this process is sending right now; they are not leftovers of a crash. @type {Set<number>} */
  const inFlight = new Set();
  /** @type {Map<string, { tokens: number, at: number, blockedUntil: number }>} */
  const buckets = new Map();
  /** Meta may report "delivered" before the answer to our own request arrives. @type {Map<string, StatusUpdate>} */
  const earlyStatuses = new Map();
  let lastSendAt = -Infinity;
  /** No connection was possible a moment ago. */
  let offlineUntil = 0;

  /** @param {number} id @returns {Row | null} */
  const getMessage = (id) => {
    const row = db.get('SELECT * FROM wa_messages WHERE id = ?', id);
    return row ? toMessage(row) : null;
  };

  /** Most characters of a message to this person now. @param {{ phone: string | null, wa_user_id: string | null,
   *  purpose: any }} row */
  const maxLength = ({ phone, wa_user_id: userId, purpose }) => {
    const driver = getDriver();
    return driver.maxTextLengthFor?.({ to: phone, userId, purpose }) ?? driver.maxTextLength;
  };

  /** @param {number} id @param {string} status */
  const announce = (id, status) => bus.emit('wa.status', { id, status });

  /** @param {{ phone: string | null, userId: string | null }} who @returns {{ sql: string, params: string[] }} */
  const sameSender = ({ phone, userId }) => {
    const phones = phone ? phoneVariants(phone) : [];
    const parts = [];
    if (phones.length > 0) parts.push(`phone IN (${phones.map(() => '?').join(', ')})`);
    if (userId) parts.push('wa_user_id = ?');
    return { sql: `(${parts.join(' OR ') || '0'})`, params: [...phones, ...(userId ? [userId] : [])] };
  };

  /**
   * Phone number this WhatsApp user has shown before; Meta leaves it out for people with a user name.
   * @param {string} userId
   * @returns {string | null}
   */
  const phoneOfUser = (userId) => db.get(
    "SELECT phone FROM wa_messages WHERE wa_user_id = ? AND direction = 'in' AND phone GLOB '[0-9]*' "
      + 'ORDER BY id DESC LIMIT 1',
    userId,
  )?.phone ?? null;

  /** Time of the last message FROM this person. @param {{ phone: string | null, userId: string | null }} who */
  const lastInbound = (who) => {
    const { sql, params } = sameSender(who);
    return db.get(
      `SELECT * FROM wa_messages WHERE direction = 'in' AND ${sql} ORDER BY created_at DESC, id DESC LIMIT 1`,
      ...params,
    ) ?? null;
  };

  /**
   * SPEC §8: customers must have opted in, except for replies in a conversation they started.
   * @param {{ purpose: string, phone: string | null, wa_user_id: string | null, conversation_id: number | null,
   *   related_type: string | null, related_id: number | null }} row
   * @returns {string | null} why the message must not be sent
   */
  const refusal = (row) => {
    if (row.purpose !== 'customer_update' && row.purpose !== 'chat_reply') return null;
    const who = { phone: row.phone, userId: row.wa_user_id };
    const about = row.related_type !== null && row.related_id !== null
      ? { type: row.related_type, id: row.related_id } : null;
    if (mayWriteTo(who, about)) return null;
    if (row.purpose === 'customer_update') return 'Not sent: this customer has not agreed to WhatsApp messages.';
    if (lastInbound(who)) return null;
    const started = row.conversation_id !== null && db.get(
      "SELECT 1 AS ok FROM messages WHERE conversation_id = ? AND direction = 'in' LIMIT 1", row.conversation_id,
    );
    return started ? null
      : 'Not sent: this person has neither written to you on WhatsApp nor agreed to WhatsApp messages.';
  };

  /**
   * Store a message for the worker. A text that is too long for one message becomes several rows.
   * @param {EnqueueInput} input
   * @returns {Row} the (first) stored row; its status is `failed` when the customer has not opted in
   */
  const enqueue = (input) => {
    const { to, userId, text, purpose, related, conversationId = null } = input;
    if (!PURPOSES.includes(purpose)) throw validationError({ purpose: 'Unknown purpose of a WhatsApp message.' });
    if (typeof text !== 'string' || text.trim() === '') throw validationError({ text: 'The message is empty.' });
    if (text.length > MAX_TEXT) throw validationError({ text: `Use at most ${MAX_TEXT} characters.` });
    const hasPhone = to !== undefined && to !== null && String(to).trim() !== '';
    // A number for a test is typed by hand; all other callers pass on what this site has stored.
    const read = purpose === 'test' ? normalizePhone : storedPhone;
    const phone = hasPhone ? read(to, defaultCountry()) : null;
    if (hasPhone && !phone) {
      throw validationError({ to: 'This is not a complete phone number. Include the country code, such as +44 …' });
    }
    if (userId && !/^[A-Za-z0-9._:@-]{1,200}$/.test(userId)) {
      throw validationError({ userId: 'This is not a WhatsApp user id.' });
    }
    if (!phone && !userId) throw validationError({ to: 'A phone number or WhatsApp user id is needed.' });
    const template = checkTemplate(input.template);

    const now = clock.now();
    const who = {
      purpose, phone, wa_user_id: userId || null, conversation_id: conversationId,
      related_type: related?.type ?? null, related_id: related?.id ?? null,
    };
    const problem = refusal(who);
    const parts = template ? [text.trim()] : splitText(text, maxLength(who));
    if (!problem && input.replaces) dropObsolete(input.replaces);
    const ids = db.tx(() => parts.map((body) => db.run(
      'INSERT INTO wa_messages (direction, phone, wa_user_id, body, kind, template, purpose, status, error, '
        + 'next_attempt_at, related_type, related_id, conversation_id, created_at, updated_at) '
        + "VALUES ('out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      phone, who.wa_user_id, body, template ? 'template' : 'text', template ? JSON.stringify(template) : null, purpose,
      problem ? 'failed' : 'queued', problem, problem ? null : now, related?.type ?? null, related?.id ?? null,
      conversationId, now, now,
    ).lastInsertRowid));
    if (problem) for (const id of ids) announce(id, 'failed');
    return /** @type {Row} */ (getMessage(ids[0]));
  };

  /** A newer update about the same order is on its way; the old one would only confuse. @param {number} id */
  const dropObsolete = (id) => {
    const waiting = db.get("SELECT 1 AS ok FROM wa_messages WHERE id = ? AND status = 'queued'", id);
    if (waiting) giveUp(id, 'Not sent: a newer update about the same order took its place.');
  };

  /**
   * Record a message that did not come from the outbox.
   * @param {{ direction: 'in' | 'out', phone: string | null, userId: string | null, body: string,
   *   providerId: string | null, at: number }} message
   * @returns {Row | null} null when this provider id is already stored
   */
  const record = ({ direction, phone, userId, body, providerId, at }) => {
    try {
      const { lastInsertRowid } = db.run(
        'INSERT INTO wa_messages (direction, phone, wa_user_id, body, purpose, status, provider_id, created_at, '
          + 'updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        direction, phone, userId, body, direction === 'in' ? 'inbound' : 'chat_reply',
        direction === 'in' ? 'received' : 'sent', providerId || null, at, clock.now(),
      );
      return getMessage(lastInsertRowid);
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  };

  // ---- pacing ----------------------------------------------------------------------------------------------------

  /** @param {Row} row */
  const keyOf = (row) => (row.phone ? canonicalPhone(row.phone) : `id:${row.wa_user_id}`);

  /** @param {string} key @param {number} now @returns {number} milliseconds until this person may get a message */
  const recipientWait = (key, now) => {
    const bucket = buckets.get(key);
    if (!bucket) return 0;
    // When the computer's clock was set back, waiting for the old time could take hours.
    if (bucket.at > now) bucket.at = now;
    bucket.tokens = Math.min(BURST, bucket.tokens + (now - bucket.at) / REFILL_MS);
    bucket.at = now;
    const refill = bucket.tokens > 1 - 1e-6 ? 0 : Math.ceil((1 - bucket.tokens) * REFILL_MS);
    return Math.max(refill, clamp(bucket.blockedUntil - now, 0, RETRY_DELAYS_MS[3]));
  };

  /** @param {string} key @param {number} now @param {number} [blockMs] */
  const useToken = (key, now, blockMs = 0) => {
    recipientWait(key, now);
    const bucket = buckets.get(key) ?? { tokens: BURST, at: now, blockedUntil: 0 };
    if (blockMs > 0) bucket.blockedUntil = now + blockMs;
    else bucket.tokens = Math.max(0, bucket.tokens - 1);
    buckets.set(key, bucket);
    if (buckets.size <= 1000) return;
    for (const [other, { at, blockedUntil }] of buckets) {
      if (now - at > BURST * REFILL_MS && blockedUntil <= now) buckets.delete(other);
    }
  };

  // ---- worker ----------------------------------------------------------------------------------------------------

  /** Put rows back that a crashed process left behind, and give up on messages nobody needs any more. */
  const cleanUp = () => {
    const now = clock.now();
    const stuck = db.all("SELECT id, attempts FROM wa_messages WHERE status = 'sending' AND updated_at <= ?",
      now - STUCK_MS);
    let failed = 0;
    for (const { id, attempts } of stuck) {
      if (inFlight.has(id)) continue;
      if (attempts >= MAX_ATTEMPTS) failed += giveUp(id, 'Sending was interrupted several times.');
      else {
        db.run("UPDATE wa_messages SET status = 'queued', next_attempt_at = ?, updated_at = ? WHERE id = ?",
          now, now, id);
        log.warn('A WhatsApp message was interrupted while sending and will be sent again', { id });
      }
    }
    const old = db.all("SELECT id FROM wa_messages WHERE status = 'queued' AND next_attempt_at <= ?", now - EXPIRE_MS);
    for (const { id } of old) failed += giveUp(id, 'Not sent: WhatsApp was not connected for 24 hours.');
    return failed;
  };

  /** @param {number} id @param {string} error @returns {1} */
  const giveUp = (id, error) => {
    db.run(
      "UPDATE wa_messages SET status = 'failed', error = ?, next_attempt_at = NULL, updated_at = ? WHERE id = ?",
      redactText(error).slice(0, MAX_ERROR), clock.now(), id,
    );
    announce(id, 'failed');
    return 1;
  };

  /**
   * Messages that belong together (SQL): replies in one conversation, updates about one order, else the parts of one
   * text, which were stored in the same moment.
   */
  const GROUP = "CASE WHEN purpose = 'chat_reply' THEN 'chat:' || COALESCE(conversation_id, phone, wa_user_id) "
    + "WHEN purpose = 'customer_update' AND related_type = 'order' THEN 'order:' || related_id "
    + "ELSE purpose || ':' || COALESCE(phone, 'id:' || wa_user_id) || ':' || COALESCE(related_type, '') || ':' "
    + "|| COALESCE(related_id, '') || ':' || created_at END";

  /**
   * The message that may go out now: of messages that belong together only the oldest waiting one counts, or a customer
   * would read "delivered" before "confirmed" and the end of a long text before its beginning. The oldest is the one
   * that was written first: parts that are cut off just before sending keep the time of their text and so stay with it,
   * although their numbers are higher than that of a later reply. Others do not wait: an
   * alert about a new order must not stand behind a less important one that WhatsApp refuses for the moment.
   * @param {boolean} paced
   * @returns {Row | null}
   */
  const nextDue = (paced) => {
    const now = clock.now();
    // A row in `sending` was left behind by a crash, or belongs to another process: it is older all the same.
    const first = db.all(
      'SELECT * FROM (SELECT id, phone, wa_user_id, status, attempts, next_attempt_at, '
        + `ROW_NUMBER() OVER (PARTITION BY ${GROUP} ORDER BY created_at, id) AS place FROM wa_messages `
        + "WHERE direction = 'out' AND status IN ('queued', 'sending')) "
        + "WHERE place = 1 AND status = 'queued' ORDER BY id",
    );
    let shortest = Infinity;
    for (const row of first) {
      const planned = Math.max(0, (row.next_attempt_at ?? 0) - now);
      // No pause is longer than the last one, and before the first attempt there is at most the one without connection,
      // unless the computer's clock was set back. Waiting for the old time could take hours.
      const retry = planned > (row.attempts === 0 ? OFFLINE_PAUSE_MS : RETRY_DELAYS_MS[3]) ? 0 : planned;
      const wait = Math.max(retry, paced ? recipientWait(keyOf(row), now) : 0);
      if (wait <= 0) return getMessage(row.id);
      shortest = Math.min(shortest, wait);
    }
    if (shortest < Infinity) wakeIn(shortest);
    return null;
  };

  /** @param {Row} row @returns {Row | null} null when another worker was faster */
  const claim = (row) => {
    const { changes } = db.run(
      "UPDATE wa_messages SET status = 'sending', attempts = attempts + 1, updated_at = ? "
        + "WHERE id = ? AND status = 'queued'",
      clock.now(), row.id,
    );
    return changes === 1 ? getMessage(row.id) : null;
  };

  /** @param {WaDriver} driver @param {Row} row @returns {Promise<boolean>} whether it was sent */
  const deliver = async (driver, row) => {
    inFlight.add(row.id);
    /** @type {SendResult} */
    let result;
    try {
      result = await withTimeout(driver.send({
        to: row.phone, userId: row.wa_user_id, text: row.body, template: row.template, purpose: row.purpose,
      }), SEND_TIMEOUT_MS);
    } catch (err) {
      if (db.isOpen) failedAttempt(row, err);
      return false;
    } finally {
      inFlight.delete(row.id);
    }
    if (db.isOpen) markSent(row, result);
    return true;
  };

  /** @param {Row} row @param {SendResult} result */
  const markSent = (row, { providerId, status = 'sent', template }) => {
    const used = template ?? row.template;
    /** @param {string | null} id */
    const save = (id) => db.run(
      'UPDATE wa_messages SET status = ?, provider_id = ?, kind = ?, template = ?, error = NULL, '
        + 'next_attempt_at = NULL, updated_at = ? WHERE id = ?',
      status, id, used ? 'template' : 'text', used ? JSON.stringify(used) : null, clock.now(), row.id,
    );
    try {
      save(providerId || null);
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      log.warn('WhatsApp returned a message id that was used before', { id: row.id });
      save(null);
    }
    announce(row.id, status);
    const early = providerId ? earlyStatuses.get(providerId) : undefined;
    if (early) {
      earlyStatuses.delete(early.providerId);
      applyStatus(early);
    }
    onSent?.(row);
  };

  /** @param {Row} row @param {any} err */
  const failedAttempt = (row, err) => {
    const message = errorMessage(err);
    const delays = err?.retryDelaysMs ?? RETRY_DELAYS_MS;
    const who = maskPhone(row.phone) || 'a WhatsApp user';
    if (err?.permanent === true || (row.attempts >= MAX_ATTEMPTS && err?.offline !== true)) {
      giveUp(row.id, err?.permanent === true ? message
        : withEnding(message, `It was given up after ${row.attempts} attempts. ${SEND_AGAIN}`));
      log.warn(`WhatsApp message to ${who} failed: ${message}`, { id: row.id, attempts: row.attempts });
      return;
    }
    const now = clock.now();
    if (err?.offline === true) {
      if (now - row.created_at >= EXPIRE_MS) {
        giveUp(row.id, withEnding(message, `It was given up after 24 hours. ${SEND_AGAIN}`));
        return;
      }
      // Costs nothing and says nothing about this message, so it is no attempt.
      offlineUntil = now + OFFLINE_PAUSE_MS;
      db.run(
        "UPDATE wa_messages SET status = 'queued', attempts = attempts - 1, error = ?, next_attempt_at = ?, "
          + 'updated_at = ? WHERE id = ?',
        withEnding(redactText(message), 'It will be tried again.'), offlineUntil, now, row.id,
      );
      log.warn(`WhatsApp messages are waiting: ${message}`);
      return;
    }
    const delay = delays[Math.min(row.attempts, delays.length) - 1];
    db.run(
      "UPDATE wa_messages SET status = 'queued', error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?",
      withEnding(redactText(message), 'It will be tried again.'), now + delay, now, row.id,
    );
    // A schedule of its own means "too fast for this person": the other messages to them have to wait as well.
    if (err?.retryDelaysMs) useToken(keyOf(row), now, delay);
    log.info(`WhatsApp message to ${who} will be tried again: ${message}`, { id: row.id, inSeconds: delay / 1000 });
  };

  /** @param {AbortSignal} [signal] */
  const work = async (signal) => {
    // Without this pause a run that finds nothing would end before `running` is even assigned.
    await null;
    const result = { sent: 0, failed: 0 };
    try {
      if (!db.isOpen) return result;
      result.failed += cleanUp();
      while (db.isOpen && !signal?.aborted) {
        const driver = getDriver();
        if (!(driver.canSend?.() ?? driver.status().state === 'ready')) break;
        const paced = driver.paced !== false;
        const offline = offlineUntil - clock.now();
        if (offline > 0 && offline <= OFFLINE_PAUSE_MS) break; // the regular run comes back every few seconds
        const wait = lastSendAt + GLOBAL_GAP_MS - clock.now();
        if (paced && wait > 0 && wait <= GLOBAL_GAP_MS) {
          if (nextDue(false)) wakeIn(wait);
          break;
        }
        const due = nextDue(paced);
        if (!due) break;
        // Anonymising a customer puts a placeholder where the number or user id was (SPEC §13).
        const erased = due.phone === ERASED || (due.phone === null && due.wa_user_id === ERASED);
        const problem = erased ? 'Not sent: the data of this person was deleted.' : refusal(/** @type {any} */ (due));
        if (problem) {
          result.failed += giveUp(due.id, problem);
          continue;
        }
        if (splitIfNeeded(due, maxLength(/** @type {any} */ (due)))) continue;
        const row = claim(due);
        if (!row) continue;
        if (paced) {
          lastSendAt = clock.now();
          useToken(keyOf(row), lastSendAt);
        }
        if (await deliver(driver, row)) result.sent++;
        else result.failed++;
      }
      return result;
    } finally {
      // In the same tick as the last look at the queue, so a message stored later always starts a new run.
      running = null;
    }
  };

  /** The driver may have changed since the text was split. @param {Row} row @param {number} max */
  const splitIfNeeded = (row, max) => {
    if (row.template !== null || row.body.length <= max) return false;
    const [first, ...others] = splitText(row.body, max);
    db.tx(() => {
      db.run('UPDATE wa_messages SET body = ? WHERE id = ?', first, row.id);
      for (const body of others) {
        db.run(
          'INSERT INTO wa_messages (direction, phone, wa_user_id, body, purpose, next_attempt_at, related_type, '
            + "related_id, conversation_id, created_at, updated_at) VALUES ('out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          row.phone, row.wa_user_id, body, row.purpose, row.next_attempt_at, row.related_type, row.related_id,
          row.conversation_id, row.created_at, row.updated_at,
        );
      }
    });
    return true;
  };

  /**
   * Delivery report. Reports arrive late, twice and out of order; a state never moves backwards.
   * @param {StatusUpdate} update
   * @returns {boolean} whether something changed
   */
  const applyStatus = (update) => {
    const status = update.status === 'played' ? 'read' : update.status;
    if (!update.providerId || (status !== 'failed' && !RANK[status])) return false;
    const row = db.get(
      "SELECT id, status FROM wa_messages WHERE provider_id = ? AND direction = 'out'", update.providerId,
    );
    if (!row) {
      const known = earlyStatuses.get(update.providerId);
      const weight = (/** @type {string} */ s) => RANK[s] ?? 1.5; // a failure outweighs only "sent"
      if (!known || weight(status) > weight(known.status)) {
        earlyStatuses.set(update.providerId, { ...update, status });
      }
      const oldest = earlyStatuses.keys().next().value;
      if (earlyStatuses.size > MAX_EARLY_STATUSES && oldest !== undefined) earlyStatuses.delete(oldest);
      return false;
    }
    if (status === 'failed') {
      // One of the person's devices may fail after another one has shown the message; that is not a failure.
      if (row.status !== 'sent') return false;
      // Nothing sends it again by itself: WhatsApp had accepted it, and the person may have seen it after all.
      giveUp(row.id, withEnding(update.error || 'WhatsApp could not deliver this message.',
        `It was not delivered. ${SEND_AGAIN}`));
      return true;
    }
    if (!RANK[row.status] || RANK[status] <= RANK[row.status]) return false;
    db.run('UPDATE wa_messages SET status = ?, updated_at = ? WHERE id = ?', status, clock.now(), row.id);
    announce(row.id, status);
    return true;
  };

  return {
    enqueue,
    record,
    getMessage,
    lastInbound,
    applyStatus,

    /** @param {number} id @param {number} conversationId */
    linkConversation(id, conversationId) {
      db.run('UPDATE wa_messages SET conversation_id = ? WHERE id = ?', conversationId, id);
    },

    phoneOfUser,

    /**
     * Newest reply to this person within the last 24 hours.
     * @param {{ phone: string | null, userId: string | null }} who
     * @param {string} [body] only replies with exactly this text
     */
    recentReply(who, body) {
      const { sql, params } = sameSender(who);
      return db.get(
        "SELECT * FROM wa_messages WHERE direction = 'out' AND purpose = 'chat_reply' AND status <> 'failed' "
          + `AND ${sql} AND created_at > ? ${body === undefined ? '' : 'AND body = ?'} ORDER BY id DESC LIMIT 1`,
        ...params, clock.now() - WINDOW_MS, ...(body === undefined ? [] : [body]),
      ) ?? null;
    },

    /** @param {string} providerId @returns {boolean} whether this site sent the message with that id */
    isOwnMessage: (providerId) => db.get(
      "SELECT 1 AS ok FROM wa_messages WHERE provider_id = ? AND direction = 'out'", providerId,
    ) !== undefined,

    /** Resolves when no message is being sent. */
    async idle() {
      await running;
    },

    /** Send what may be sent now. Calls that overlap share one run. @param {{ signal?: AbortSignal }} [options] */
    processOutbox({ signal } = {}) {
      running ??= work(signal);
      return running;
    },

    /**
     * Queue a failed message again.
     * @param {number} id
     * @returns {Row}
     */
    retry(id) {
      const row = getMessage(id);
      if (!row || row.direction !== 'out') throw new HttpError(404, 'This WhatsApp message does not exist.');
      if (row.status !== 'failed') throw new HttpError(409, 'Only failed messages can be sent again.');
      const now = clock.now();
      db.run(
        "UPDATE wa_messages SET status = 'queued', attempts = 0, error = NULL, provider_id = NULL, "
          + 'next_attempt_at = ?, updated_at = ? WHERE id = ?',
        now, now, id,
      );
      return /** @type {Row} */ (getMessage(id));
    },

    /**
     * Newest first.
     * @param {{ direction?: string, status?: string, purpose?: string, phone?: string, userId?: string,
     *   conversationId?: number, q?: string, limit?: number, offset?: number }} [filter]
     * @returns {{ items: Row[], total: number }}
     */
    listMessages(filter = {}) {
      const where = [];
      const params = [];
      /** @type {[string, unknown][]} */
      const equal = [['direction', filter.direction], ['status', filter.status], ['purpose', filter.purpose],
        ['conversation_id', filter.conversationId]];
      for (const [column, value] of equal) {
        if (value === undefined || value === null || value === '') continue;
        where.push(`${column} = ?`);
        params.push(/** @type {string | number} */ (value));
      }
      if (filter.phone || filter.userId) {
        const phone = filter.phone ? storedPhone(filter.phone, defaultCountry()) : null;
        const same = sameSender({ phone, userId: filter.userId || null });
        where.push(same.sql);
        params.push(...same.params);
      }
      if (filter.q) {
        const like = `%${String(filter.q).replace(/[\\%_]/g, '\\$&')}%`;
        where.push("(body LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')");
        params.push(like, like);
      }
      const condition = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const total = Number(db.get(`SELECT COUNT(*) AS n FROM wa_messages ${condition}`, ...params)?.n);
      const limit = clamp(Math.trunc(Number(filter.limit)) || 50, 1, 100);
      const offset = Math.max(0, Math.trunc(Number(filter.offset)) || 0);
      const rows = db.all(
        `SELECT * FROM wa_messages ${condition} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, limit, offset,
      );
      return { items: rows.map(toMessage), total };
    },

    /**
     * Messages that really left this month, by the two kinds Meta bills differently.
     * @returns {{ since: number, freeForm: number, template: number }}
     */
    monthlyCounts() {
      const today = new Date(clock.now());
      const since = new Date(today.getFullYear(), today.getMonth(), 1).getTime();
      const rows = db.all(
        "SELECT kind, COUNT(*) AS n FROM wa_messages WHERE created_at >= ? AND direction = 'out' "
          + "AND status IN ('sent', 'delivered', 'read') GROUP BY kind",
        since,
      );
      /** @param {string} kind */
      const count = (kind) => Number(rows.find((row) => row.kind === kind)?.n ?? 0);
      return { since, freeForm: count('text'), template: count('template') };
    },
  };
}

/** @template T @param {Promise<T>} work @param {number} ms @returns {Promise<T>} */
async function withTimeout(work, ms) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DeliveryError('WhatsApp did not answer in time.')), ms);
  });
  try {
    return await /** @type {Promise<T>} */ (Promise.race([work, late]));
  } finally {
    clearTimeout(timer);
  }
}
