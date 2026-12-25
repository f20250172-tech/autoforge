// @ts-check
/**
 * Customers: contact details, merging by phone / WhatsApp user id / e-mail, timeline, export and anonymisation
 * (SPEC §4 "customers", §13). Owns the tables customers, customer_identities and customer_claims.
 *
 * Anybody can type somebody else's address into a form or a chat. An address in the customer's row can receive
 * messages about this customer (which ones: src/notify/recipients.js), so it gets in there only from the admin, from
 * a browser or chat that belongs to the customer already, or from WhatsApp, where the sender's number is proved. What
 * a stranger adds to a known address becomes a separate customer with a note for the owner, and two rows are never
 * merged automatically. Details that are already known are never replaced by what a visitor types; the admin can
 * change them with `update`. The one exception is `linkWhatsapp`: whoever writes from a number and knows the code of
 * an order has proved to be its customer, unless somebody without any proof has placed orders for that customer
 * (`customer_claims`).
 */
import { clamp, HttpError, isPlainObject, nowIso, safeJsonParse, validationError } from './util.js';

/** @typedef {import('./app.js').App} App */
/** @typedef {import('./db.js').Row} Row */

/**
 * @typedef {{ id: number, name: string, phone: string | null, wa_user_id: string | null, email: string | null,
 *   wa_opt_in: number, wa_opt_in_at: number | null, wa_opt_out_at: number | null, notes: string, source: string,
 *   anonymized_at: number | null, created_at: number, updated_at: number }} Customer row of `customers`;
 *   `wa_opt_out_at`: when the person asked not to be written to ("stop"). Until they agree again in so many words
 *   (the consent box of a form, "start" on WhatsApp, or the admin records it), nothing switches the updates back on
 *
 * @typedef {{ name?: string | null, phone?: string | null, waUserId?: string | null, email?: string | null,
 *   waOptIn?: boolean, source?: string }} ContactInput
 *
 * @typedef {object} UpsertOptions who is behind the contact details; without it they count as typed by a stranger
 * @property {number | null} [actingCustomerId]  the customer that the visitor or conversation is linked to already
 * @property {boolean} [trusted]  the caller proves the identifiers: the admin area (also assumed for
 *   `source: 'admin'`), or a WhatsApp message (`source: 'whatsapp'`) that came from this very number or user id
 *
 * @typedef {'page_view' | 'message' | 'interest' | 'order' | 'order_event' | 'whatsapp'} TimelineType
 * @typedef {{ type: TimelineType, at: number, title: string, detail: string,
 *   ref: { type: string, id: number } }} TimelineEntry
 *   `ref` names the record to open: a conversation for messages, an order for order events
 *
 * @typedef {object} CustomerService
 * @property {(contact: ContactInput, options?: UpsertOptions) => Customer} upsertByContact
 *   throws a validation error without usable contact. An existing customer gets additional addresses only from trusted
 *   input or from the acting customer; otherwise a separate customer holds the new ones
 * @property {(id: number) => Customer | null} get
 * @property {(phone: string) => Customer | null} getByPhone        any notation and any spelling of the same number
 * @property {(options?: { q?: string, limit?: unknown, offset?: unknown }) =>
 *   { items: Customer[], total: number }} find                     newest first
 * @property {(id: number, patch: Record<string, any>) => Customer} update
 *   name, phone, email, notes, waOptIn; column names (`wa_opt_in`) work too, other keys are ignored
 * @property {(id: number, sender: { phone?: string | null, userId?: string | null, name?: string },
 *   isShell: (holder: Customer) => boolean) => Customer | null} linkWhatsapp
 *   give a customer the WhatsApp address the person writes from, and consent unless they asked to stop before. A
 *   record that only exists because of an earlier message from there (`isShell`) is merged into the customer; null
 *   when the address belongs to somebody else, or when strangers placed orders for this customer and so may know a code
 * @property {(id: number) => Customer} recordOptOut                the person asked not to be written to
 * @property {(id: number, options?: { limit?: number }) => TimelineEntry[]} timeline  newest first, 200 by default
 * @property {(id: number) => Record<string, any> | null} exportData
 * @property {(id: number) => Customer} anonymize                   cannot be undone
 * @property {(raw: unknown) => string | null} normalizePhone       digits with country code, null when unusable
 */

const MAX_NAME = 120;
const MAX_NOTES = 4000;
const REMOVED = '[removed]';

/** Stands in for the address of an anonymised person in `wa_messages`, where one is mandatory. */
export const ANONYMIZED = 'anonymized';

/* ------------------------------------------------------------- helpers shared by the domain modules */

/**
 * One line of clean text (or several with `multiline`), cut to `max` characters. Anything but text becomes ''.
 * @param {unknown} value @param {number} max @param {{ multiline?: boolean }} [options]
 */
export function cleanText(value, max, { multiline = false } = {}) {
  if (typeof value !== 'string') return '';
  let text = value.replace(/\r\n?/g, '\n').toWellFormed();
  if (!multiline) text = text.replace(/\s+/g, ' ');
  text = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim();
  // Counting characters instead of UTF-16 units never cuts an emoji in half.
  return text.length <= max ? text : [...text].slice(0, max).join('').trimEnd();
}

/** @param {unknown} value @returns {number | null} row id; numeric text from a URL is fine */
export function asId(value) {
  const id = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** @param {{ limit?: unknown, offset?: unknown }} [options] numbers or numeric text; default 50, at most 100 rows */
export function paging({ limit, offset } = {}) {
  const l = Math.trunc(Number(limit ?? 50));
  const o = Math.trunc(Number(offset ?? 0));
  return {
    limit: Number.isFinite(l) ? clamp(l, 1, 100) : 50,
    offset: Number.isFinite(o) ? clamp(o, 0, Number.MAX_SAFE_INTEGER) : 0,
  };
}

/** Pattern for `LIKE ? ESCAPE '\'` that finds `text` anywhere. @param {string} text */
export function likePattern(text) {
  return `%${text.replace(/[\\%_]/g, '\\$&')}%`;
}

/**
 * SQL condition for a search in customer columns, and its parameters.
 * @param {string} q @param {string} table alias of `customers`
 * @returns {{ sql: string, params: string[] }}
 */
export function customerSearch(q, table) {
  const like = likePattern(q);
  const parts = [`${table}.name LIKE ? ESCAPE '\\'`, `${table}.email LIKE ? ESCAPE '\\'`];
  const params = [like, like];
  // People search phone numbers the way they are printed: "0555 010-200" must find 15550100200.
  const digits = q.replace(/\D/g, '').replace(/^0+/, '');
  if (digits.length >= 3 && /^[+\d\s()./-]+$/.test(q)) {
    parts.push(`${table}.phone LIKE ?`);
    params.push(`%${digits}%`);
  }
  return { sql: parts.join(' OR '), params };
}

/**
 * First of the given keys that is present.
 * @param {Record<string, any>} object @param {...string} keys @returns {any} undefined when none is
 */
export function pick(object, ...keys) {
  const key = keys.find((k) => Object.hasOwn(object, k) && object[k] !== undefined);
  return key === undefined ? undefined : object[key];
}

/* ------------------------------------------------------------------------------- contact details */

/** @param {unknown} raw @returns {string | null} lower-case address, null when it is not one */
export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || /[\u0000-\u001f\u007f]/.test(email)) return null;
  const at = email.lastIndexOf('@');
  const local = email.slice(0, Math.max(0, at));
  const labels = email.slice(at + 1).split('.');
  const localOk = /^[^\s@<>()[\]\\,;:"]{1,64}$/.test(local) && !/^\.|\.\.|\.$/.test(local);
  const label = /^[\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]{0,61}[\p{L}\p{N}\p{M}])?$/u;
  const domainOk = labels.length >= 2 && labels[labels.length - 1].length >= 2 && labels.every((l) => label.test(l));
  return localOk && domainOk ? email : null;
}

/**
 * Simple phone normalisation, used while the WhatsApp service offers none.
 * @param {unknown} raw @param {string} [defaultCountry] calling code for local numbers
 * @returns {string | null} 8–15 digits with country code
 */
export function normalizePhoneFallback(raw, defaultCountry = '') {
  if (typeof raw !== 'string') return null;
  const text = raw.normalize('NFKC').trim();
  if (!/^\+?[\d\s().\/\u2010-\u2015-]+$/.test(text)) return null;
  let digits = text.replace(/\D/g, '');
  if (!text.startsWith('+')) {
    if (digits.startsWith('00')) digits = digits.slice(2);
    else if (defaultCountry && (digits.startsWith('0') || digits.length < 11)) {
      digits = defaultCountry + digits.replace(/^0/, '');
    }
  }
  // No country code starts with 0: such a number cannot be reached from anywhere.
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/* ------------------------------------------------------------------------------- anonymisation */

/** @param {string} text */
const escapeRegExp = (text) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** @typedef {(text: string) => string} Scrub returns the text without what identifies the person */

/** Whether both are the same name. @param {string} a @param {string} b */
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

/** A name as a whole and its longer words. @param {readonly string[]} names @returns {string[]} */
const nameWords = (names) => [...new Set(names.flatMap((name) => (
  [name, ...name.split(/\s+/).filter((word) => [...word].length >= 3)])))];

/**
 * Build a function that blanks what identifies a person inside free text.
 * @param {{ ids: readonly string[], phones: readonly string[], names?: readonly string[],
 *   exactNames?: readonly string[] }} person
 *   `ids`: e-mail addresses and WhatsApp user ids; `phones`: digits, every spelling; `names` match in any letter case,
 *   `exactNames` only as they are written ("Will", but not "will")
 * @returns {Scrub}
 */
function createScrubber({ ids, phones, names = [], exactNames = [] }) {
  /** @param {readonly string[]} parts @param {string} flags */
  const whole = (parts, flags) => (parts.length === 0 ? null : new RegExp(`(?<![\\p{L}\\p{N}])(?:${
    [...parts].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}])`, flags));
  // Addresses first: a name inside an address would otherwise leave the rest of it behind.
  const patterns = [whole(ids, 'giu'), whole(names, 'giu'), whole(exactNames, 'gu')].filter((p) => p !== null);
  return (text) => {
    const result = patterns.reduce((rest, pattern) => rest.replace(pattern, REMOVED), text);
    if (phones.length === 0) return result;
    return result.replace(/\+?\(?\d[\d\s().\/-]{5,}\d/g, (found) => {
      const digits = found.replace(/\D/g, '').replace(/^0+/, '');
      // The same number may be written with or without its country code.
      return digits.length >= 7 && phones.some((p) => p.endsWith(digits) || digits.endsWith(p)) ? REMOVED : found;
    });
  };
}

/** Keys that hold an address of the person in event payloads. */
const CONTACT_KEYS = new Set(['phone', 'email', 'wa_user_id', 'wa_phone', 'from', 'to', 'userId', 'waUserId',
  'contact_phone', 'contact_email', 'contact_wa_user_id', 'contactPhone', 'contactEmail']);

/** @param {any} value @param {(text: string) => string} scrub @returns {any} copy with every text scrubbed */
function scrubDeep(value, scrub) {
  if (typeof value === 'string') return scrub(value);
  if (Array.isArray(value)) return value.map((item) => scrubDeep(item, scrub));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, scrubDeep(child, scrub)]));
}

/**
 * A visitor id is the value of that visitor's cookie and opens their chat, so a file that leaves the site must not
 * contain it; short labels keep the connection between the parts of an export.
 * @param {any} value @param {Map<string, string>} labels @param {string} [parent] key of the surrounding list
 * @returns {any}
 */
function withoutVisitorIds(value, labels, parent = '') {
  if (Array.isArray(value)) return value.map((item) => withoutVisitorIds(item, labels, parent));
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => {
    const isId = key === 'visitor_id' || (key === 'id' && parent === 'visitors');
    if (!isId || typeof child !== 'string') return [key, withoutVisitorIds(child, labels, key)];
    if (!labels.has(child)) labels.set(child, `visitor-${labels.size + 1}`);
    return [key, labels.get(child)];
  }));
}

/* ------------------------------------------------------------------------------------ service */

/** Conversations of customer :id, including those from before the person left contact details. */
const CONVERSATIONS = `SELECT id FROM conversations WHERE customer_id = :id OR (customer_id IS NULL AND (
  visitor_id IN (SELECT id FROM visitors WHERE customer_id = :id)
  OR wa_phone IN (SELECT phone FROM customers WHERE id = :id)
  OR wa_user_id IN (SELECT wa_user_id FROM customers WHERE id = :id)))`;

/**
 * WhatsApp messages from and to customer :id; alerts sent to the owner are about the person, not to them. Updates are
 * also found by their order or interest, because they may have gone to a number the person had before.
 */
const OWN_WA_MESSAGES = `w.purpose NOT IN ('owner_alert', 'test') AND (
  w.phone IN (SELECT value FROM json_each(:phones)) OR w.wa_user_id IN (SELECT value FROM json_each(:userIds))
  OR w.conversation_id IN (${CONVERSATIONS})
  OR (w.related_type = 'order' AND w.related_id IN (SELECT id FROM orders WHERE customer_id = :id))
  OR (w.related_type = 'interest' AND w.related_id IN (SELECT id FROM interests WHERE customer_id = :id)))`;

/** @typedef {{ id: number, userIds: string, phones: string }} CustomerKey JSON lists; `phones` are digits */

/** @typedef {'name' | 'phone' | 'email' | 'wa_user_id'} IdentityKind columns of `customers` that identify a person */
const IDENTITY_KINDS = /** @type {const} */ (['name', 'phone', 'email', 'wa_user_id']);

/** @param {App} app @returns {CustomerService} */
function createCustomerService(app) {
  const { db, clock } = app;

  /** @param {unknown} id @returns {Customer | null} */
  const get = (id) => /** @type {any} */ (db.get('SELECT * FROM customers WHERE id = ?', asId(id)) ?? null);

  /** @param {unknown} id @returns {Customer} */
  const need = (id) => {
    const customer = get(id);
    if (!customer) throw new HttpError(404, 'This customer does not exist.');
    return customer;
  };

  /** @param {'phone' | 'wa_user_id' | 'email'} column @param {string | null} value @returns {Customer | null} */
  const findBy = (column, value) => (value === null ? null
    : /** @type {any} */ (db.get(`SELECT * FROM customers WHERE ${column} = ?`, value) ?? null));

  /** @param {string} phone digits @returns {string[]} the given spelling first */
  const spellings = (phone) => app.services.whatsapp?.phoneVariants?.(phone) ?? [phone];

  /** The customer with this number, in whatever spelling it is stored. @param {string | null} phone */
  const findByPhone = (phone) => {
    for (const spelling of phone === null ? [] : spellings(phone)) {
      const customer = findBy('phone', spelling);
      if (customer) return customer;
    }
    return null;
  };

  /** @param {string | null} a @param {string | null} b @returns {boolean} */
  const samePhone = (a, b) => a !== null && b !== null && spellings(a).includes(b);

  /**
   * @param {unknown} raw
   * @param {{ stored?: boolean }} [options] `stored`: the caller is the site itself (a lookup, the admin area) and may
   *   pass digits exactly as they are on file. Never for what a visitor typed: accepting a number only because a
   *   customer has it would tell a stranger which numbers are known here.
   * @returns {string | null}
   */
  const normalizePhone = (raw, { stored = false } = {}) => {
    if (typeof raw !== 'string' || raw.trim() === '' || raw.length > 60) return null;
    // Digits as we store them; adding the default country to them once more would make another number.
    if (stored && /^\d{5,15}$/.test(raw) && findByPhone(raw)) return raw;
    const { defaultCountry } = app.settings.effective('whatsapp');
    const service = app.services.whatsapp;
    if (typeof service?.normalizePhone !== 'function') return normalizePhoneFallback(raw, defaultCountry);
    let phone;
    try {
      phone = service.normalizePhone(raw, defaultCountry);
    } catch {
      return null; // that is how it may refuse a number
    }
    const digits = typeof phone === 'string' ? phone.replace(/^\+/, '') : '';
    return /^\d{5,15}$/.test(digits) ? digits : null;
  };

  /** @param {string} notes @param {string} line @returns {string} `notes` with one more dated line, never twice */
  const withNote = (notes, line) => {
    if (notes.includes(line)) return notes;
    const all = `${notes}${notes ? '\n' : ''}[${nowIso(clock.now()).slice(0, 10)}] ${line}`;
    return all.length <= MAX_NOTES ? all : notes; // strangers can cause notes; the owner's own text must not drown
  };

  /**
   * @param {unknown} raw @param {(raw: unknown) => string | null} normalize @param {string} field @param {string} hint
   * @returns {string | null} null when nothing was given
   */
  const contactValue = (raw, normalize, field, hint) => {
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return null;
    const value = normalize(raw);
    if (value === null) throw validationError({ [field]: hint });
    return value;
  };
  /** @param {unknown} raw */
  /** @param {unknown} raw @param {{ stored?: boolean }} [options] */
  const readPhone = (raw, options) => contactValue(
    raw, (value) => normalizePhone(value, options), 'phone',
    'Enter a valid phone number including the country code, for example +1 555 010 0200.',
  );
  /** @param {unknown} raw */
  const readEmail = (raw) => contactValue(raw, normalizeEmail, 'email', 'Enter a valid e-mail address.');

  /**
   * Remember a name or an address that belongs to the customer but not into the customer's row, so that exporting and
   * deleting the personal data do not miss it.
   * @param {number} id @param {IdentityKind} kind @param {unknown} value
   */
  const remember = (id, kind, value) => {
    if (!value) return;
    db.run(
      'INSERT INTO customer_identities (customer_id, kind, value, added_at) VALUES (?, ?, ?, ?) '
        + 'ON CONFLICT DO NOTHING',
      id, kind, String(value), clock.now(),
    );
  };

  /** What is in the customer's row again is no earlier value any more. @param {number} id */
  const forgetCurrent = (id) => {
    const customer = need(id);
    for (const kind of IDENTITY_KINDS) {
      db.run(
        'DELETE FROM customer_identities WHERE customer_id = ? AND kind = ? AND value = ?', id, kind, customer[kind],
      );
    }
  };

  /** Somebody typed the address of this customer without having shown to be that person. @param {number} id */
  const claim = (id) => db.run(
    'INSERT INTO customer_claims (customer_id, claimed_at) VALUES (?, ?) ON CONFLICT DO NOTHING', id, clock.now(),
  );

  /** @param {number} id @returns {boolean} */
  const isClaimed = (id) => db.get('SELECT 1 AS yes FROM customer_claims WHERE customer_id = ?', id) !== undefined;

  /** @param {number} id @param {Record<string, import('./db.js').SqlValue>} values trusted column names */
  const write = (id, values) => {
    const columns = Object.keys(values);
    if (columns.length === 0) return;
    const before = need(id);
    for (const kind of IDENTITY_KINDS) if (Object.hasOwn(values, kind)) remember(id, kind, before[kind]);
    db.run(
      `UPDATE customers SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      ...Object.values(values), clock.now(), id,
    );
    forgetCurrent(id);
  };

  /** Former and additional values of a customer. @param {number} id @returns {Record<IdentityKind, string[]>} */
  const identities = (id) => {
    /** @type {Record<IdentityKind, string[]>} */
    const found = { name: [], phone: [], email: [], wa_user_id: [] };
    const sql = 'SELECT kind, value FROM customer_identities WHERE customer_id = ? ORDER BY added_at';
    for (const row of db.all(sql, id)) {
      found[/** @type {IdentityKind} */ (row.kind)].push(row.value);
    }
    return found;
  };

  /** What finds the records of a customer. @param {Customer} customer @returns {CustomerKey} */
  const own = (customer) => {
    const used = db.all(
      'SELECT DISTINCT wa_phone FROM conversations WHERE customer_id = ? AND wa_phone IS NOT NULL', customer.id,
    ).map((row) => row.wa_phone);
    const earlier = identities(customer.id);
    /** It may be somebody else's now. @param {Customer | null} holder */
    const isFree = (holder) => (holder?.id ?? customer.id) === customer.id;
    const phones = [...used, ...earlier.phone].filter((phone) => isFree(findByPhone(phone)));
    const userIds = earlier.wa_user_id.filter((userId) => isFree(findBy('wa_user_id', userId)));
    const spelled = [customer.phone, ...phones].flatMap((phone) => (phone === null ? [] : spellings(phone)));
    return {
      id: customer.id,
      phones: JSON.stringify([...new Set(spelled)]),
      userIds: JSON.stringify([customer.wa_user_id, ...userIds].filter((userId) => userId !== null)),
    };
  };

  /**
   * Everything that identified the customer at any time.
   * @param {Customer} customer @param {CustomerKey} key
   * @returns {Person}
   */
  const personOf = (customer, key) => {
    const earlier = identities(customer.id);
    const emails = [customer.email, ...earlier.email].filter((email) => email !== null);
    const userIds = [customer.wa_user_id, ...earlier.wa_user_id].filter((userId) => userId !== null);
    /** @type {string[]} */
    const phones = JSON.parse(key.phones);
    const names = [customer.name, ...earlier.name].filter(Boolean);
    const namesakes = db.all('SELECT name FROM customers WHERE id <> ? AND name <> ?', customer.id, '');
    return {
      names,
      ids: [...emails, ...userIds],
      phones: [...new Set([...phones, ...earlier.phone.flatMap(spellings)])],
      unsharedNames: names.filter((name) => !namesakes.some((other) => sameName(other.name, name))),
      unsharedIds: [
        ...emails.filter((email) => (findBy('email', email)?.id ?? customer.id) === customer.id),
        .../** @type {string[]} */ (JSON.parse(key.userIds)),
      ],
      unsharedPhones: phones,
    };
  };

  /** Merge a record without a life of its own into another customer. @param {number} from @param {number} to */
  const absorb = (from, to) => {
    for (const table of ['conversations', 'visitors', 'interests', 'orders']) {
      db.run(`UPDATE ${table} SET customer_id = ? WHERE customer_id = ?`, to, from);
    }
    for (const table of ['customer_identities', 'customer_claims']) {
      db.run(`UPDATE OR IGNORE ${table} SET customer_id = ? WHERE customer_id = ?`, to, from);
    }
    db.run('DELETE FROM customers WHERE id = ?', from); // takes along what is known of the other customer already
  };

  return {
    normalizePhone: (raw) => normalizePhone(raw),
    get,

    getByPhone: (phone) => findByPhone(normalizePhone(phone, { stored: true })),

    upsertByContact(contact, options = {}) {
      const { actingCustomerId = null, trusted = contact.source === 'admin' } = options;
      const name = cleanText(contact.name, MAX_NAME);
      const phone = readPhone(contact.phone);
      const email = readEmail(contact.email);
      const userId = cleanText(pick(contact, 'waUserId', 'wa_user_id', 'userId'), 200) || null;
      if (!phone && !email && !userId) {
        const hint = 'Enter a phone number or an e-mail address.';
        throw validationError({ phone: hint, email: hint });
      }
      const now = clock.now();
      return db.tx(() => {
        // In the order in which they find the customer.
        const given = /** @type {const} */ ([
          { column: 'phone', value: phone, holder: findByPhone(phone), what: 'phone number' },
          { column: 'wa_user_id', value: userId, holder: findBy('wa_user_id', userId), what: 'WhatsApp user id' },
          { column: 'email', value: email, holder: findBy('email', email), what: 'e-mail address' },
        ]).filter(({ value }) => value !== null);
        /** Only the number of the other record: notes of one person must not hold data of another.
         * @param {string} notes @param {string} what @param {Customer} holder */
        const noteHolder = (notes, what, holder) => (
          withNote(notes, `Gave the ${what} of customer #${holder.id}; possibly the same person.`));

        /** A new customer with the addresses nobody else has. */
        const create = () => {
          const free = Object.fromEntries(given.filter(({ holder }) => !holder).map((g) => [g.column, g.value]));
          const notes = given.reduce((text, { what, holder }) => (holder ? noteHolder(text, what, holder) : text), '');
          // Consent belongs to the number it was given for.
          const optIn = contact.waOptIn === true && Boolean(free.phone || free.wa_user_id);
          const { lastInsertRowid } = db.run(
            'INSERT INTO customers (name, phone, wa_user_id, email, wa_opt_in, wa_opt_in_at, notes, source, '
              + 'created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            name, free.phone, free.wa_user_id, free.email, optIn, optIn ? now : null, notes,
            cleanText(contact.source, 40), now, now,
          );
          return need(lastInsertRowid);
        };

        const holders = given.flatMap(({ holder }) => (holder ? [holder] : []));
        const acting = holders.find((holder) => holder.id === actingCustomerId && !isClaimed(holder.id));
        const found = (trusted ? null : acting) ?? holders[0];
        if (!found) return create();
        // A WhatsApp message proves the number it came from, but not an e-mail address that its text mentions.
        const proves = contact.source !== 'whatsapp'
          || given.some(({ column, holder }) => column !== 'email' && holder?.id === found.id);
        const mayExtend = (trusted && proves) || found === acting;
        if (!mayExtend) {
          if (given.some(({ holder }) => !holder)) return create();
          // From now on, a link to this customer or a code of their orders may be in the hands of a stranger.
          claim(found.id);
        }

        /** @type {Record<string, import('./db.js').SqlValue>} */
        const values = {};
        if (name && !found.name) values.name = name;
        if (mayExtend) {
          let { notes } = found;
          for (const { column, value, holder, what } of given) {
            if (holder?.id === found.id) continue;
            if (holder) notes = noteHolder(notes, what, holder);
            else if (found[column]) {
              notes = withNote(notes, `Also gave the ${what} ${value}.`);
              remember(found.id, column, value);
            } else values[column] = value;
          }
          if (notes !== found.notes) values.notes = notes;
          if (found.name && !sameName(found.name, name)) remember(found.id, 'name', name);
        }
        // Consent belongs to the address it was given for, not to another one that is already on file.
        const consents = phone ? samePhone(/** @type {string | null} */ (values.phone ?? found.phone), phone)
          : userId ? (values.wa_user_id ?? found.wa_user_id) === userId : trusted;
        if (contact.waOptIn === true && consents) {
          values.wa_opt_in = 1;
          values.wa_opt_in_at = now;
          values.wa_opt_out_at = null; // ticking the consent box is agreeing again
        }
        write(found.id, values);
        return need(found.id);
      });
    },

    recordOptOut(id) {
      return db.tx(() => {
        const customer = need(id);
        if (customer.anonymized_at !== null) return customer;
        if (customer.wa_opt_in || customer.wa_opt_out_at === null) {
          write(customer.id, { wa_opt_in: 0, wa_opt_in_at: null, wa_opt_out_at: clock.now() });
        }
        return need(customer.id);
      });
    },

    linkWhatsapp(id, { phone: rawPhone, userId: rawUserId, name = '' }, isShell) {
      const phone = readPhone(rawPhone);
      const userId = cleanText(rawUserId, 200) || null;
      return db.tx(() => {
        const customer = need(id);
        const otherUser = userId !== null && customer.wa_user_id !== null && customer.wa_user_id !== userId;
        const same = customer.phone !== null
          ? samePhone(customer.phone, phone) || (phone === null && customer.wa_user_id === userId)
          : !otherUser;
        if (customer.anonymized_at !== null || !same || (!phone && !userId)) return null;
        // Knowing a code proves nothing when strangers, who only typed this person's address, may have placed the
        // order. Somebody whose number or user id is on file already needs no code.
        const isOnFile = customer.phone !== null || (userId !== null && customer.wa_user_id === userId);
        if (!isOnFile && isClaimed(customer.id)) return null;

        const [byPhone, byUser] = [findByPhone(phone), findBy('wa_user_id', userId)]
          .map((holder) => (holder?.id === customer.id ? null : holder));
        const decisive = phone ? byPhone : byUser;
        if (decisive && !isShell(decisive)) return null;
        const shells = new Map([byPhone, byUser].flatMap((h) => (h && isShell(h) ? [[h.id, h]] : [])));
        let { notes } = customer;
        for (const shell of shells.values()) {
          if (shell.notes && notes.length + shell.notes.length < MAX_NOTES) {
            notes = [notes, shell.notes].filter(Boolean).join('\n');
          }
          absorb(shell.id, customer.id);
        }
        const freeUserId = !byUser || shells.has(byUser.id) ? userId : null;
        // Sending a tracking code is no new consent: somebody who wrote "stop" from this number stays out.
        const optedOutAt = Math.max(0, ...[customer, ...shells.values()].map((c) => c.wa_opt_out_at ?? 0)) || null;
        // What the row has no room for; `write` drops from this what ends up in the row.
        for (const kind of IDENTITY_KINDS) for (const s of shells.values()) remember(customer.id, kind, s[kind]);
        remember(customer.id, 'wa_user_id', freeUserId);
        write(customer.id, {
          name: customer.name || cleanText(name, MAX_NAME) || [...shells.values()].find((s) => s.name)?.name || '',
          phone: customer.phone ?? phone,
          wa_user_id: customer.wa_user_id ?? freeUserId,
          notes,
          ...(optedOutAt === null ? {
            wa_opt_in: 1,
            wa_opt_in_at: customer.wa_opt_in ? customer.wa_opt_in_at : clock.now(),
          } : { wa_opt_in: 0, wa_opt_in_at: null, wa_opt_out_at: optedOutAt }),
        });
        return need(customer.id);
      });
    },

    find(options = {}) {
      const { limit, offset } = paging(options);
      const q = cleanText(options.q, 200);
      const search = customerSearch(q, 'c');
      const where = q ? `WHERE ${search.sql}` : '';
      const params = q ? search.params : [];
      const items = db.all(
        `SELECT c.* FROM customers c ${where} ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`,
        ...params, limit, offset,
      );
      const total = Number(db.get(`SELECT COUNT(*) AS n FROM customers c ${where}`, ...params)?.n);
      return { items: /** @type {any[]} */ (items), total };
    },

    update(id, patch) {
      return db.tx(() => {
        const customer = need(id);
        /** @type {Record<string, import('./db.js').SqlValue>} */
        const values = {};
        if (pick(patch, 'name') !== undefined) values.name = cleanText(patch.name, MAX_NAME);
        if (pick(patch, 'notes') !== undefined) values.notes = cleanText(patch.notes, MAX_NOTES, { multiline: true });
        if (pick(patch, 'phone') !== undefined) values.phone = readPhone(patch.phone, { stored: true });
        if (pick(patch, 'email') !== undefined) values.email = readEmail(patch.email);
        const optIn = pick(patch, 'waOptIn', 'wa_opt_in');
        if (optIn !== undefined) {
          if (![true, false, 0, 1].includes(optIn)) throw validationError({ waOptIn: 'Must be true or false.' });
          values.wa_opt_in = Boolean(optIn);
          if (optIn) {
            if (!customer.wa_opt_in) values.wa_opt_in_at = clock.now();
            values.wa_opt_out_at = null;
          } else {
            values.wa_opt_in_at = null;
            // Only a real change counts as "asked to stop"; saving a form with the box still empty does not.
            if (customer.wa_opt_in) values.wa_opt_out_at = clock.now();
          }
        }
        if (values.phone === null && !customer.wa_user_id) Object.assign(values, { wa_opt_in: 0, wa_opt_in_at: null });
        if (customer.anonymized_at !== null) {
          if (Object.values(values).some(Boolean)) {
            throw new HttpError(409, 'This customer was anonymised and can no longer be edited.');
          }
          return customer;
        }
        for (const column of /** @type {const} */ (['phone', 'email'])) {
          const value = /** @type {string | null} */ (values[column] ?? null);
          const other = column === 'phone' ? findByPhone(value) : findBy(column, value);
          if (other && other.id !== customer.id) {
            const problem = `This belongs to another customer already (${other.name || 'no name'}, #${other.id}).`;
            throw new HttpError(409, problem, { fields: { [column]: problem } });
          }
        }
        write(customer.id, values);
        return need(customer.id);
      });
    },

    timeline(id, { limit = 200 } = {}) {
      const customer = get(id);
      if (!customer) return [];
      const max = Number.isFinite(limit) ? clamp(Math.trunc(limit), 1, 1000) : 200;
      return readTimeline(app, own(customer), max);
    },

    exportData(id) {
      const customer = get(id);
      if (!customer) return null;
      const key = own(customer);
      const byId = { id: customer.id };
      return withoutVisitorIds({
        exportedAt: nowIso(clock.now()),
        customer,
        formerAndAdditionalDetails: db.all('SELECT kind, value, added_at FROM customer_identities '
          + 'WHERE customer_id = :id ORDER BY added_at, kind, value', byId),
        visitors: db.all('SELECT id, first_seen, last_seen, visits, landing_path, referrer, utm, ua FROM visitors '
          + 'WHERE customer_id = :id ORDER BY first_seen', byId).map((v) => ({ ...v, utm: safeJsonParse(v.utm, {}) })),
        pageViews: db.all('SELECT p.visitor_id, p.path, p.referrer, p.ts FROM page_views p JOIN visitors v '
          + 'ON v.id = p.visitor_id WHERE v.customer_id = :id ORDER BY p.id', byId),
        conversations: db.all('SELECT id, channel, status, mode, wa_phone, wa_user_id, created_at FROM conversations '
          + `WHERE id IN (${CONVERSATIONS}) ORDER BY id`, byId).map((c) => ({
          ...c,
          messages: db.all('SELECT id, direction, sender, body, created_at FROM messages WHERE conversation_id = ? '
            + 'ORDER BY id', c.id),
        })),
        interests: db.all('SELECT * FROM interests WHERE customer_id = :id ORDER BY id', byId),
        orders: db.all('SELECT * FROM orders WHERE customer_id = :id ORDER BY id', byId).map((order) => ({
          ...order,
          events: db.all('SELECT * FROM order_events WHERE order_id = ? ORDER BY id', order.id),
        })),
        whatsappMessages: db.all('SELECT w.id, w.direction, w.phone, w.wa_user_id, w.body, w.purpose, w.status, '
          + `w.created_at FROM wa_messages w WHERE ${OWN_WA_MESSAGES} ORDER BY w.id`, key),
      }, new Map());
    },

    anonymize(id) {
      return db.tx(() => {
        const customer = need(id);
        if (customer.anonymized_at !== null) return customer;
        const key = own(customer);
        scrubRecords(app, customer, key, personOf(customer, key));
        write(customer.id, {
          name: '', phone: null, wa_user_id: null, email: null, notes: '', wa_opt_in: 0, wa_opt_in_at: null,
          wa_opt_out_at: null, anonymized_at: clock.now(),
        });
        // After the update, which keeps the values it replaces.
        db.run('DELETE FROM customer_identities WHERE customer_id = ?', customer.id);
        db.run('DELETE FROM customer_claims WHERE customer_id = ?', customer.id);
        return need(customer.id);
      });
    },
  };
}

/** Later entries win when two things happened in the same millisecond: an order is created before its first event. */
const TIE_ORDER = ['page_view', 'whatsapp', 'message', 'interest', 'order', 'order_event'];

/**
 * @param {App} app @param {CustomerKey} key @param {number} limit
 * @returns {TimelineEntry[]}
 */
function readTimeline({ db, config, services }, key, limit) {
  const byId = { id: key.id, limit };
  /** @param {string} code */
  const shownCode = (code) => services.orders.formatCode(code);
  const stages = new Map(config.orderStages.map((s) => [s.key, s.label]));
  /** @type {Record<string, string>} */
  const senders = { visitor: 'Visitor wrote', customer: 'Customer wrote', bot: 'Assistant replied',
    admin: 'Team replied', system: 'System message' };
  const kinds = { inquiry: 'Enquiry', quote: 'Quote request', order: 'Order request' };

  /** @type {(TimelineEntry & { row: number })[]} */
  const entries = [];
  /** @param {TimelineType} type @param {Row} r @param {string} title @param {string} detail @param {string} refType */
  const add = (type, r, title, detail, refType) => {
    entries.push({ type, at: r.at, title, detail, ref: { type: refType, id: r.ref ?? r.id }, row: r.id });
  };

  for (const r of db.all('SELECT p.id, p.ts AS at, p.path, p.referrer FROM page_views p JOIN visitors v '
    + 'ON v.id = p.visitor_id WHERE v.customer_id = :id ORDER BY p.ts DESC, p.id DESC LIMIT :limit', byId)) {
    add('page_view', r, `Viewed ${r.path}`, r.referrer ? `from ${r.referrer}` : '', 'page_view');
  }
  for (const r of db.all('SELECT id, conversation_id AS ref, created_at AS at, sender, body FROM messages '
    + `WHERE conversation_id IN (${CONVERSATIONS}) ORDER BY created_at DESC, id DESC LIMIT :limit`, byId)) {
    add('message', r, senders[r.sender], r.body, 'conversation');
  }
  for (const r of db.all('SELECT id, created_at AS at, kind, offering_name, message FROM interests '
    + 'WHERE customer_id = :id ORDER BY created_at DESC, id DESC LIMIT :limit', byId)) {
    const kind = kinds[/** @type {keyof typeof kinds} */ (r.kind)];
    add('interest', r, r.offering_name ? `${kind}: ${r.offering_name}` : kind, r.message, 'interest');
  }
  for (const r of db.all('SELECT id, created_at AS at, code, title, details FROM orders '
    + 'WHERE customer_id = :id ORDER BY created_at DESC, id DESC LIMIT :limit', byId)) {
    add('order', r, `Order ${shownCode(r.code)}: ${r.title}`, r.details, 'order');
  }
  for (const r of db.all('SELECT e.id, e.order_id AS ref, e.created_at AS at, e.status, e.note, o.code '
    + 'FROM order_events e JOIN orders o ON o.id = e.order_id WHERE o.customer_id = :id '
    + 'ORDER BY e.created_at DESC, e.id DESC LIMIT :limit', byId)) {
    const label = r.status === 'cancelled' ? 'Cancelled' : stages.get(r.status) ?? r.status;
    add('order_event', r, `Order ${shownCode(r.code)}: ${label}`, r.note, 'order');
  }
  // A WhatsApp chat message exists twice, as a chat message and as a delivery record; show it once.
  for (const r of db.all('SELECT w.id, w.created_at AS at, w.direction, w.body, w.status FROM wa_messages w '
    + `WHERE ${OWN_WA_MESSAGES} AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = w.conversation_id `
    + 'AND m.direction = w.direction AND m.body = w.body AND abs(m.created_at - w.created_at) < 300000) '
    + 'ORDER BY w.created_at DESC, w.id DESC LIMIT :limit', { ...key, limit })) {
    const title = r.direction === 'in' ? 'WhatsApp message received' : `WhatsApp message (${r.status})`;
    add('whatsapp', r, title, r.body, 'wa_message');
  }

  entries.sort((a, b) => b.at - a.at || TIE_ORDER.indexOf(b.type) - TIE_ORDER.indexOf(a.type) || b.row - a.row);
  return entries.slice(0, limit).map(({ row, ...entry }) => entry);
}

/**
 * @typedef {object} Person everything that identifies or identified a customer
 * @property {string[]} names            current and earlier names
 * @property {string[]} ids              e-mail addresses and WhatsApp user ids
 * @property {string[]} phones           digits, every spelling
 * @property {string[]} unsharedNames    without those that another customer has as well
 * @property {string[]} unsharedIds      without those that belong to another customer now
 * @property {string[]} unsharedPhones   the same for numbers
 */

/**
 * Remove what identifies the customer from every other table. Runs inside the transaction of `anonymize`.
 * @param {App} app @param {Customer} customer @param {CustomerKey} key @param {Person} person
 */
function scrubRecords({ db, services }, customer, key, person) {
  const { names, unsharedNames, unsharedPhones: phones } = person;
  /** @type {string[]} */
  const userIds = JSON.parse(key.userIds);
  /** For the person's own records. */
  const loose = createScrubber({ ids: person.ids, phones: person.phones, names: nameWords(names) });
  // Records of other people keep an address that is theirs now, and words that are part of a name only by chance
  // ("Will", "May") would be missing there.
  const theirs = { ids: person.unsharedIds, phones };
  const strict = createScrubber(theirs);
  const strictWithNames = createScrubber({ ...theirs, names: nameWords(names) });
  const fullNames = createScrubber({ ...theirs, names: unsharedNames.filter((name) => /\s/.test(name)) });
  const allNames = createScrubber({ ...theirs, names: unsharedNames.filter((name) => /\s/.test(name)),
    exactNames: unsharedNames });
  const byId = { id: customer.id };
  const conversations = new Set(db.all(CONVERSATIONS, byId).map((c) => c.id));
  const visitors = new Set(db.all('SELECT id FROM visitors WHERE customer_id = :id', byId).map((v) => v.id));
  const orderRows = db.all('SELECT id, code FROM orders WHERE customer_id = :id', byId);
  const orders = new Set(orderRows.map((o) => o.id));
  const interests = new Set(db.all('SELECT id FROM interests WHERE customer_id = :id', byId).map((i) => i.id));

  /**
   * A text that belongs to no record of this person: commands of the owner, their answers, other people's messages.
   * It is about the person when it names a contact detail, an order or the chat; otherwise equal words are chance.
   * @param {string} text
   */
  const foreign = (text) => {
    /** @param {string} part */
    const isAbout = (part) => {
      const bare = part.toUpperCase().replace(/[\s-]/g, '');
      return strict(part) !== part || orderRows.some(({ code }) => bare.includes(code))
        || conversations.has(Number(/^\s*\/?reply\W*\s#?(\d+)/i.exec(part)?.[1]))
        || interests.has(Number(/^#(\d+) /.exec(part)?.[1]));
    };
    // Lists for the owner have one line per person.
    const parts = /^(?:Open orders|New enquiries): \d/.test(text) ? text.split('\n') : [text];
    return parts.map((part) => (isAbout(part) ? strictWithNames(part) : part)).join('\n');
  };

  /**
   * Chats, enquiries and orders of other customers. The person may have written there (two people at one computer) or
   * may be mentioned: a full name goes in any case, a single name only from a chat that contains a contact detail.
   * @type {Scrub}
   */
  const mention = (text) => fullNames(foreign(text));
  /** @type {Set<unknown>} */
  const sharedChats = new Set();
  /** @param {unknown} conversationId @returns {Scrub} */
  const inChat = (conversationId) => (
    sharedChats.has(conversationId) ? (text) => allNames(foreign(text)) : mention);

  /**
   * Rewrite text columns of some rows.
   * @param {string} table @param {string[]} columns @param {string} where
   * @param {(row: Row) => Scrub} [scrubFor] default: these are records of the person
   */
  const rewrite = (table, columns, where, scrubFor = () => loose) => {
    for (const row of db.all(`SELECT * FROM ${table} WHERE ${where}`, byId)) {
      const scrub = scrubFor(row);
      const after = columns.map((c) => (['state', 'meta', 'template'].includes(c)
        ? JSON.stringify(scrubDeep(safeJsonParse(row[c], {}), scrub)) : scrub(row[c])));
      if (after.every((text, i) => text === row[columns[i]])) continue;
      db.run(`UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...after, row.id);
    }
  };
  rewrite('messages', ['body', 'meta'], `conversation_id IN (${CONVERSATIONS})`);
  rewrite('conversations', ['state'], `id IN (${CONVERSATIONS})`);
  rewrite('interests', ['message', 'note'], 'customer_id = :id');
  rewrite('orders', ['title', 'details'], 'customer_id = :id');
  rewrite('order_events', ['note'], 'order_id IN (SELECT id FROM orders WHERE customer_id = :id)');

  for (const table of ['interests', 'orders']) {
    db.run(`UPDATE ${table} SET contact_phone = NULL, contact_email = NULL, contact_wa_user_id = NULL `
      + 'WHERE customer_id = :id', byId);
    // Somebody may have typed an address of this person into a request of their own.
    for (const [column, values] of /** @type {const} */ ([
      ['contact_phone', phones], ['contact_email', person.unsharedIds], ['contact_wa_user_id', person.unsharedIds],
    ])) {
      db.run(`UPDATE ${table} SET ${column} = NULL WHERE ${column} IN (SELECT value FROM json_each(?))`,
        JSON.stringify(values));
    }
  }

  const otherChats = `NOT IN (${CONVERSATIONS})`;
  for (const { id, text } of db.all(`SELECT conversation_id AS id, body AS text FROM messages WHERE conversation_id ${
    otherChats} UNION ALL SELECT id, state FROM conversations WHERE id ${otherChats}`, byId)) {
    if (strict(text) !== text) sharedChats.add(id);
  }
  rewrite('messages', ['body', 'meta'], `conversation_id ${otherChats}`, (row) => inChat(row.conversation_id));
  rewrite('conversations', ['state'], `id ${otherChats}`, (row) => inChat(row.id));
  rewrite('interests', ['message', 'note'], 'customer_id <> :id', (row) => inChat(row.conversation_id));
  rewrite('orders', ['title', 'details'], 'customer_id <> :id', () => mention);
  rewrite('order_events', ['note'], 'order_id NOT IN (SELECT id FROM orders WHERE customer_id = :id)', () => mention);
  // A note such as "Also gave the phone number …" may name an address that turned out to be this person's.
  const lines = (/** @type {string} */ text) => text.split('\n').map(foreign).join('\n');
  rewrite('customers', ['notes'], "id <> :id AND notes <> ''", () => lines);
  db.run(
    "DELETE FROM customer_identities WHERE customer_id <> ? AND kind <> 'name' "
      + 'AND value IN (SELECT value FROM json_each(?))',
    customer.id, JSON.stringify([...person.unsharedIds, ...phones]),
  );

  const own = new Set(db.all(`SELECT w.id FROM wa_messages w WHERE ${OWN_WA_MESSAGES}`, { ...key }).map((w) => w.id));
  for (const row of db.all('SELECT * FROM wa_messages')) {
    const personal = own.has(row.id);
    /** @type {Record<string, Set<unknown>>} */
    const related = {
      customer: new Set([customer.id]), order: orders, interest: interests, conversation: conversations,
    };
    const about = personal || conversations.has(row.conversation_id)
      || related[row.related_type]?.has(row.related_id) === true;
    const clean = about ? loose : row.conversation_id === null ? foreign : inChat(row.conversation_id);
    const body = clean(row.body);
    const template = row.template === null ? null : JSON.stringify(scrubDeep(JSON.parse(row.template), clean));
    const error = row.error === null ? null : clean(row.error);
    const waiting = personal && row.status === 'queued';
    if (!personal && body === row.body && template === row.template && error === row.error) continue;
    db.run(
      'UPDATE wa_messages SET phone = ?, wa_user_id = ?, body = ?, template = ?, error = ?, status = ?, '
        + 'next_attempt_at = ? WHERE id = ?',
      personal && row.phone !== null ? ANONYMIZED : row.phone,
      personal && row.wa_user_id !== null ? ANONYMIZED : row.wa_user_id,
      body, template,
      waiting ? 'Not sent: the customer was anonymised.' : error,
      waiting ? 'failed' : row.status, waiting ? null : row.next_attempt_at, row.id,
    );
  }

  /** Whether an event is about this person. @param {any} payload */
  const concerns = (payload) => [payload, ...Object.values(payload)].some((part) => isPlainObject(part) && (
    part === payload.customer && part.id === customer.id
    || part === payload.visitor && visitors.has(part.id)
    || part.customer_id === customer.id
    || conversations.has(part.conversation_id)
    || (part === payload.conversation && conversations.has(part.id))
    || phones.includes(part.phone) || phones.includes(part.wa_phone)
    || userIds.includes(part.wa_user_id)));
  /** @param {any} value @returns {any} */
  const blankContacts = (value) => {
    if (Array.isArray(value)) return value.map(blankContacts);
    if (!isPlainObject(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [
      k, CONTACT_KEYS.has(k) && typeof v === 'string' ? ANONYMIZED : blankContacts(v),
    ]));
  };
  for (const row of db.all('SELECT id, payload FROM event_log')) {
    const payload = safeJsonParse(row.payload, {});
    if (!isPlainObject(payload)) continue;
    let after = payload;
    if (concerns(payload)) {
      after = scrubDeep(blankContacts(payload), loose);
      if (isPlainObject(after.customer)) Object.assign(after.customer, { name: '', notes: '' });
      if (isPlainObject(after.visitor)) Object.assign(after.visitor, { ip_hash: '', ua: '' });
    } else {
      const chat = payload.message?.conversation_id ?? payload.conversation?.id ?? payload.interest?.conversation_id;
      after = scrubDeep(payload, chat || payload.interest || payload.order ? inChat(chat) : foreign);
    }
    const json = JSON.stringify(after);
    if (json !== row.payload) db.run('UPDATE event_log SET payload = ? WHERE id = ?', json, row.id);
  }
  for (const row of db.all('SELECT id, target, detail FROM audit_log')) {
    const about = row.target.toLowerCase().includes('customer')
      && (row.target.match(/\d+/g) ?? []).includes(String(customer.id));
    const json = JSON.stringify(scrubDeep(safeJsonParse(row.detail, {}), about ? loose : strict));
    if (json !== row.detail) db.run('UPDATE audit_log SET detail = ? WHERE id = ?', json, row.id);
  }

  services.notify?.forgetCustomer?.(customer.id, foreign);

  // Nobody can be reached in a WhatsApp conversation any more, so it does not stay in the list of open ones.
  db.run("UPDATE conversations SET wa_phone = NULL, wa_user_id = NULL, status = CASE channel WHEN 'whatsapp' "
    + `THEN 'closed' ELSE status END WHERE id IN (${CONVERSATIONS})`, byId);
  // Last, because the queries above find records through this link.
  db.run("UPDATE visitors SET customer_id = NULL, ip_hash = '', ua = '' WHERE customer_id = :id", byId);
}

/**
 * Attaches `app.services.customers`.
 * @param {App} app
 */
export function install(app) {
  app.services.customers = createCustomerService(app);
}
