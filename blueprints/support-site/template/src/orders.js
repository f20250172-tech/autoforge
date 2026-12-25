// @ts-check
/**
 * Interests (leads), orders, their stages and tracking codes (SPEC §3, §4 "orders").
 * Owns the tables interests, orders and order_events.
 *
 * `order.code` in rows and events is the stored form without a dash; show it with `formatCode()`.
 */
import { randomInt } from 'node:crypto';
import { CANCELLED } from './config.js';
import { asId, cleanText, customerSearch, likePattern, normalizeEmail, paging, pick } from './customers.js';
import { isUniqueViolation } from './db.js';
import { HttpError, validationError } from './util.js';

/** @typedef {import('./app.js').App} App */
/** @typedef {import('./db.js').Row} Row */
/** @typedef {import('./db.js').SqlValue} SqlValue */

/**
 * @typedef {'inquiry' | 'quote' | 'order'} InterestKind
 * @typedef {'new' | 'contacted' | 'qualified' | 'converted' | 'lost'} InterestStatus
 * @typedef {'web_form' | 'web_chat' | 'whatsapp' | 'admin'} SourceChannel
 * @typedef {'system' | 'admin' | 'owner_whatsapp'} Actor
 *
 * @typedef {{ name?: string, phone?: string | null, email?: string | null, waUserId?: string | null,
 *   consent?: boolean }} RequestContact
 *   the name and the addresses that came with a request (digits with country code), typed or proved by a WhatsApp
 *   message. Messages about it go to no other address, so without addresses: to nobody. `consent`: the person agreed to
 *   WhatsApp messages with this request. Without the whole object every address of the customer counts
 * @typedef {import('./notify/recipients.js').Binding} Binding
 *
 * @typedef {Binding & { contact_name: string, contact_consent: number, contact_wa?: Consent }} RequestColumns
 *   `contact_wa`: whether WhatsApp messages may go to the address that came with the request, at the moment of reading
 * @typedef {import('./customers.js').WhatsappConsent} Consent
 *
 * @typedef {RequestColumns & { id: number, customer_id: number, visitor_id: string | null,
 *   conversation_id: number | null, kind: InterestKind, offering_key: string | null, offering_name: string, message: string, quantity: number | null,
 *   status: InterestStatus, source_channel: SourceChannel, order_id: number | null, note: string,
 *   created_at: number, updated_at: number }} Interest row of `interests`
 * @typedef {RequestColumns & { id: number, code: string, customer_id: number, interest_id: number | null, title: string,
 *   details: string, amount: number | null, currency: string, status: string, eta: number | null,
 *   created_at: number, updated_at: number }} Order row of `orders`
 * @typedef {{ id: number, order_id: number, status: string, note: string, is_public: number, created_by: Actor,
 *   created_at: number }} OrderEvent row of `order_events`
 * @typedef {{ customer_name: string, customer_phone: string | null, customer_email: string | null }} CustomerColumns
 *   extra columns of list items
 *
 * @typedef {{ customerId: number, visitorId?: string | null, conversationId?: number | null, kind: InterestKind,
 *   offeringKey?: string | null, message?: string, quantity?: number | null, contact?: RequestContact,
 *   sourceChannel: SourceChannel }} InterestInput
 * @typedef {{ customerId: number, interestId?: number | null, title: string, details?: string,
 *   amount?: number | null, eta?: number | null, contact?: RequestContact, by?: Actor }} OrderInput
 *   without `contact`, an order for an enquiry takes over the name and the addresses of the enquiry
 * @typedef {{ status?: string, q?: string, limit?: unknown, offset?: unknown }} ListOptions
 *
 * @typedef {object} PublicTracking
 * @property {string} code                    with dash
 * @property {string} title
 * @property {string} status
 * @property {string} statusLabel
 * @property {number} stageIndex              -1 when cancelled
 * @property {{ key: string, label: string, reachedAt: number | null }[]} stages  null: not reached, or skipped
 * @property {{ label: string, note: string, at: number }[]} events               newest first
 * @property {number | null} eta
 * @property {boolean} cancelled
 *
 * @typedef {object} OrderService
 * @property {() => import('./config.js').OrderStage[]} stages       without the implicit "cancelled"
 * @property {(input: InterestInput) => Interest} createInterest
 * @property {(id: number) => Interest | null} getInterest
 * @property {(options?: ListOptions) => { items: (Interest & CustomerColumns & { order_code: string | null })[],
 *   total: number }} listInterests   newest first
 * @property {(id: number, patch: Record<string, any>) => Interest} updateInterest
 * @property {(id: number, contact: { name?: string, phone?: string | null, email?: string | null, consent?: boolean })
 *   => Interest} replaceInterestContact   the visitor's own details take the place of those that an open, bound enquiry
 *   was stored with (taken over from an earlier request of the same browser); other enquiries are left as they are
 *   status, note, message, quantity, offeringKey; other keys are ignored
 * @property {(input: OrderInput) => Order} createOrder
 * @property {(id: number) => Order | null} getOrder
 * @property {(code: string) => Order | null} getOrderByCode         any notation
 * @property {(options?: ListOptions) => { items: (Order & CustomerColumns)[], total: number }} listOrders  newest first
 * @property {(id: number, patch: Record<string, any>) => Order} updateOrder
 *   title, details, amount, eta; `contactBound: false` releases the order: from then on its messages go to the
 *   addresses on the customer's record; those that came with the order only fill a gap there
 * @property {(id: number, sender: { phone?: string | null, userId?: string | null }) => Order} addSender
 *   somebody sent the code of this order from WhatsApp: an order that came without a WhatsApp address gets this one.
 *   That holds also when `customers.linkWhatsapp` refused to put the address on the customer's record. Whoever knows the
 *   code sees the same on the tracking page, and no other order changes
 * @property {(id: number, statusKey: string, options?: { note?: string, notifyCustomer?: boolean, isPublic?: boolean,
 *   by?: Actor }) => Order} setStatus   `isPublic: false` keeps the event and its note off the tracking page
 * @property {(orderId: number) => OrderEvent[]} listEvents          oldest first, including private ones
 * @property {(code: string) => PublicTracking | null} publicTracking
 * @property {(code: string) => string} formatCode                   form shown to people: `ABCD-2345`
 */

/** Without characters that are easily confused (0/O, 1/I/L). */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_ATTEMPTS = 20;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_MESSAGE = 2000;
const MAX_TITLE = 200;
const MAX_DETAILS = 4000;
const MAX_NOTE = 1000;
const MAX_AMOUNT = 1e12;
const MAX_TIME = 8.64e15; // largest time a Date can hold

export const INTEREST_KINDS = Object.freeze(['inquiry', 'quote', 'order']);
export const INTEREST_STATUSES = Object.freeze(['new', 'contacted', 'qualified', 'converted', 'lost']);
const SOURCE_CHANNELS = Object.freeze(['web_form', 'web_chat', 'whatsapp', 'admin']);
const ACTORS = Object.freeze(['system', 'admin', 'owner_whatsapp']);

/** @returns {string} random tracking code in stored form; unguessable, but not checked for uniqueness */
export function generateCode() {
  return Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

/**
 * Stored form of a tracking code typed by a person: any letter case, with or without dash, spaces or a leading `#`.
 * @param {unknown} input
 * @returns {string | null} null when it cannot be a code
 */
export function normalizeCodeInput(input) {
  if (typeof input !== 'string' || input.length > 40) return null;
  const code = input.normalize('NFKC').trim().replace(/^#/, '').replace(/[\s\u2010-\u2015-]/g, '').toUpperCase();
  return new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`).test(code) ? code : null;
}

/** Form shown to people: `ABCD-2345`. Anything that is not a code is returned as it is. @param {string} code */
export function formatCode(code) {
  const stored = normalizeCodeInput(code);
  return stored ? `${stored.slice(0, 4)}-${stored.slice(4)}` : code;
}

/** @param {unknown} value @param {readonly string[]} allowed @param {string} field @returns {any} */
function oneOf(value, allowed, field) {
  if (typeof value === 'string' && allowed.includes(value)) return value;
  throw validationError({ [field]: `Must be one of: ${allowed.join(', ')}.` });
}

/** @param {unknown} value @returns {number | null} */
function readQuantity(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 9999) return value;
  throw validationError({ quantity: 'Enter a whole number between 1 and 9999.' });
}

/** @param {unknown} value @returns {number | null} */
function readAmount(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && value >= 0 && value <= MAX_AMOUNT) return value;
  throw validationError({ amount: 'Enter an amount of 0 or more.' });
}

/** @param {unknown} value @returns {number | null} */
function readEta(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_TIME) return value;
  throw validationError({ eta: 'Must be a date as epoch milliseconds.' });
}

/** @param {unknown} value @returns {string} */
function readTitle(value) {
  const title = cleanText(value, MAX_TITLE);
  if (!title) throw validationError({ title: 'Enter a title.' });
  return title;
}

/** @typedef {Binding & { contact_name: string, contact_consent: number }} ContactColumns */

/**
 * @param {RequestContact | undefined} contact
 * @returns {ContactColumns | null} null: not given
 */
function readContact(contact) {
  if (contact === undefined) return null;
  const phone = contact.phone ? String(contact.phone).replace(/^\+/, '') : null;
  if (phone !== null && !/^\d{5,15}$/.test(phone)) {
    throw validationError({ phone: 'Must be a number with its country code.' });
  }
  const email = contact.email ? normalizeEmail(contact.email) : null;
  if (contact.email && email === null) throw validationError({ email: 'Enter a valid e-mail address.' });
  return {
    contact_phone: phone, contact_email: email, contact_wa_user_id: cleanText(contact.waUserId, 200) || null,
    contact_bound: 1, contact_name: cleanText(contact.name, 120), contact_consent: contact.consent === true ? 1 : 0,
  };
}

/** @type {ContactColumns} */
const UNBOUND = Object.freeze({
  contact_phone: null, contact_email: null, contact_wa_user_id: null, contact_bound: 0, contact_name: '',
  contact_consent: 0,
});

const CUSTOMER_COLUMNS = 'c.name AS customer_name, c.phone AS customer_phone, c.email AS customer_email';

/**
 * @param {App} app
 * @param {{ randomCode?: () => string }} [options] tests force collisions with it
 * @returns {OrderService}
 */
export function createOrderService(app, { randomCode = generateCode } = {}) {
  const { db, clock, bus, config } = app;
  const stageKeys = config.orderStages.map((stage) => stage.key);
  const labels = new Map([...config.orderStages.map((s) => /** @type {const} */ ([s.key, s.label])),
    [CANCELLED, 'Cancelled']]);
  /** A stage may have been removed from the configuration while old orders still carry it. @param {string} key */
  const labelOf = (key) => labels.get(key)
    ?? key.replace(/_+/g, ' ').trim().replace(/^./, (first) => first.toUpperCase());

  /** The rule for messages (src/notify/recipients.js) needs to know what the holder of the number agreed to.
   * @param {Row | undefined} row @returns {any} */
  const withConsent = (row) => (row === undefined ? null
    : { ...row, contact_wa: app.services.customers.consentFor(row) });

  /** @param {unknown} id @returns {Interest | null} */
  const getInterest = (id) => withConsent(db.get('SELECT * FROM interests WHERE id = ?', asId(id)));
  /** @param {unknown} id @returns {Order | null} */
  const getOrder = (id) => withConsent(db.get('SELECT * FROM orders WHERE id = ?', asId(id)));
  /** @param {unknown} code @returns {Order | null} */
  const getOrderByCode = (code) => (
    withConsent(db.get('SELECT * FROM orders WHERE code = ?', normalizeCodeInput(code))));

  /** @param {unknown} id @returns {Interest} */
  const needInterest = (id) => {
    const interest = getInterest(id);
    if (!interest) throw new HttpError(404, 'This enquiry does not exist.');
    return interest;
  };
  /** @param {unknown} id @returns {Order} */
  const needOrder = (id) => {
    const order = getOrder(id);
    if (!order) throw new HttpError(404, 'This order does not exist.');
    return order;
  };
  /** @param {unknown} id @returns {import('./customers.js').Customer} */
  const needCustomer = (id) => {
    const customer = app.services.customers.get(id);
    if (!customer) throw validationError({ customerId: 'This customer does not exist.' });
    return customer;
  };

  /** @param {unknown} key @returns {{ key: string | null, name: string }} */
  const readOffering = (key) => {
    if (key === undefined || key === null || key === '') return { key: null, name: '' };
    const offering = config.offerings.find((o) => o.key === key);
    if (!offering) throw validationError({ offeringKey: 'This offering does not exist.' });
    return offering;
  };

  /** @param {number} orderId @returns {OrderEvent[]} */
  const listEvents = (orderId) => /** @type {any[]} */ (
    db.all('SELECT * FROM order_events WHERE order_id = ? ORDER BY id', asId(orderId)));

  /** @param {'interests' | 'orders'} table @param {number} id @param {Record<string, SqlValue>} values */
  const write = (table, id, values) => {
    const columns = Object.keys(values);
    if (columns.length === 0) return;
    db.run(
      `UPDATE ${table} SET ${columns.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
      ...Object.values(values), clock.now(), id,
    );
  };

  /**
   * @param {ListOptions} options @param {string} select @param {string} from tables; the listed one has alias t
   * @param {(q: string) => { sql: string, params: string[] }} search
   * @returns {{ items: any[], total: number }}
   */
  const list = (options, select, from, search) => {
    const { limit, offset } = paging(options);
    /** @type {string[]} */
    const where = [];
    /** @type {string[]} */
    const params = [];
    if (typeof options.status === 'string' && options.status !== '') {
      where.push('t.status = ?');
      params.push(options.status);
    }
    const q = cleanText(options.q, 200);
    if (q) {
      const own = search(q);
      const byCustomer = customerSearch(q, 'c');
      const byContact = customerSearch(q, 't', 'contact_');
      where.push(`(${own.sql} OR ${byCustomer.sql} OR ${byContact.sql})`);
      params.push(...own.params, ...byCustomer.params, ...byContact.params);
    }
    const rest = `FROM ${from} ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}`;
    const items = db.all(
      `SELECT ${select} ${rest} ORDER BY t.created_at DESC, t.id DESC LIMIT ? OFFSET ?`,
      ...params, limit, offset,
    );
    return { items, total: Number(db.get(`SELECT COUNT(*) AS n ${rest}`, ...params)?.n) };
  };

  return {
    stages: () => config.orderStages.map((stage) => ({ ...stage })),

    createInterest(input) {
      const customer = needCustomer(input.customerId);
      const kind = oneOf(input.kind, INTEREST_KINDS, 'kind');
      const channel = oneOf(input.sourceChannel, SOURCE_CHANNELS, 'sourceChannel');
      const offering = readOffering(input.offeringKey);
      const message = cleanText(input.message, MAX_MESSAGE, { multiline: true });
      const quantity = readQuantity(input.quantity);
      const contact = readContact(input.contact);
      const now = clock.now();
      const { interest, created } = db.tx(() => {
        // In a chat people say the same thing in several messages; that is one lead, not five alerts.
        // Only within the same conversation, though: two people who gave the same address may be the customer and a
        // stranger, and the wish of one must never end up in a lead whose messages go to the other.
        const latest = channel !== 'web_chat' && channel !== 'whatsapp' ? undefined : db.get(
          'SELECT * FROM interests WHERE customer_id = ? AND kind = ? AND offering_key IS ? AND created_at > ? '
            + `AND status NOT IN ('converted', 'lost') AND ${contact ? 'conversation_id = ?' : 'contact_bound = 0'} `
            + 'ORDER BY id DESC LIMIT 1',
          customer.id, kind, offering.key, now - DAY_MS, ...(contact ? [input.conversationId ?? null] : []),
        );
        // An address is never exchanged on the way: whoever gives another one makes a request of their own (SPEC §15).
        const earlier = latest && contact && /** @type {const} */ (['contact_phone', 'contact_email'])
          .some((column) => latest[column] !== null && latest[column] !== contact[column]) ? undefined : latest;
        if (earlier) {
          const known = message === '' || earlier.message.includes(message);
          // Newest text first, so that cutting an overlong message drops the oldest part.
          const joined = known ? earlier.message : `${message}\n${earlier.message}`;
          write('interests', earlier.id, {
            message: cleanText(joined, MAX_MESSAGE, { multiline: true }),
            quantity: quantity ?? earlier.quantity,
            visitor_id: earlier.visitor_id ?? input.visitorId,
            conversation_id: earlier.conversation_id ?? input.conversationId,
            ...contact,
            ...(contact ? {
              contact_name: contact.contact_name || earlier.contact_name,
              // Consent belongs to the number it was given for.
              contact_consent: contact.contact_consent || (earlier.contact_consent
                && contact.contact_phone === earlier.contact_phone
                && contact.contact_wa_user_id === earlier.contact_wa_user_id ? 1 : 0),
            } : {}),
          });
          return { interest: needInterest(earlier.id), created: false };
        }
        const to = contact ?? UNBOUND;
        const { lastInsertRowid } = db.run(
          'INSERT INTO interests (customer_id, visitor_id, conversation_id, kind, offering_key, offering_name, '
            + 'message, quantity, source_channel, contact_phone, contact_email, contact_wa_user_id, contact_bound, '
            + 'contact_name, contact_consent, created_at, updated_at) '
            + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          customer.id, input.visitorId, input.conversationId, kind, offering.key, offering.name, message, quantity,
          channel, to.contact_phone, to.contact_email, to.contact_wa_user_id, to.contact_bound, to.contact_name,
          to.contact_consent, now, now,
        );
        return { interest: needInterest(lastInsertRowid), created: true };
      });
      if (created) bus.emit('interest.created', { interest, customer });
      return interest;
    },

    getInterest,

    listInterests: (options = {}) => list(
      options,
      `t.*, ${CUSTOMER_COLUMNS}, o.code AS order_code`,
      'interests t JOIN customers c ON c.id = t.customer_id LEFT JOIN orders o ON o.id = t.order_id',
      (q) => ({
        sql: "t.offering_name LIKE ? ESCAPE '\\' OR t.message LIKE ? ESCAPE '\\'",
        params: [likePattern(q), likePattern(q)],
      }),
    ),

    updateInterest(id, patch) {
      const interest = needInterest(id);
      /** @type {Record<string, SqlValue>} */
      const values = {};
      if (pick(patch, 'status') !== undefined) values.status = oneOf(patch.status, INTEREST_STATUSES, 'status');
      if (pick(patch, 'note') !== undefined) values.note = cleanText(patch.note, MAX_DETAILS, { multiline: true });
      if (pick(patch, 'message') !== undefined) {
        values.message = cleanText(patch.message, MAX_MESSAGE, { multiline: true });
      }
      if (pick(patch, 'quantity') !== undefined) values.quantity = readQuantity(patch.quantity);
      const offeringKey = pick(patch, 'offeringKey', 'offering_key');
      if (offeringKey !== undefined && (offeringKey || null) !== interest.offering_key) {
        const offering = readOffering(offeringKey);
        Object.assign(values, { offering_key: offering.key, offering_name: offering.name });
      }
      write('interests', interest.id, values);
      return needInterest(interest.id);
    },

    replaceInterestContact(id, { name = '', phone = null, email = null, consent = false }) {
      const interest = needInterest(id);
      // Only an open request that is bound to what came with it: a released or finished one follows other rules.
      if (!interest.contact_bound || ['converted', 'lost'].includes(interest.status)) return interest;
      write('interests', interest.id, {
        contact_name: name, contact_phone: phone, contact_email: email, contact_wa_user_id: null,
        contact_consent: consent ? 1 : 0,
      });
      return needInterest(interest.id);
    },

    createOrder(input) {
      const customer = needCustomer(input.customerId);
      const title = readTitle(input.title);
      const details = cleanText(input.details, MAX_DETAILS, { multiline: true });
      const amount = readAmount(input.amount);
      const eta = readEta(input.eta);
      const contact = readContact(input.contact);
      const by = oneOf(input.by ?? 'system', ACTORS, 'by');
      const status = stageKeys[0];
      const now = clock.now();
      const order = db.tx(() => {
        const { interestId = null } = input;
        const interest = interestId === null ? null : needInterest(interestId);
        if (interest && interest.customer_id !== customer.id) {
          throw validationError({ interestId: 'This enquiry belongs to another customer.' });
        }
        // A double click on "convert" must not create two orders.
        if (interest?.order_id) throw new HttpError(409, 'There is already an order for this enquiry.');
        const to = contact ?? interest ?? UNBOUND;
        /** @returns {number} */
        const insert = () => {
          for (let attempt = 1; ; attempt++) {
            try {
              return db.run(
                'INSERT INTO orders (code, customer_id, interest_id, title, details, amount, currency, status, eta, '
                  + 'contact_phone, contact_email, contact_wa_user_id, contact_bound, contact_name, '
                  + 'contact_consent, created_at, updated_at) '
                  + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                randomCode(), customer.id, interest?.id, title, details, amount, config.business.currency, status, eta,
                to.contact_phone, to.contact_email, to.contact_wa_user_id, to.contact_bound, to.contact_name,
                to.contact_consent, now, now,
              ).lastInsertRowid;
            } catch (err) {
              if (!isUniqueViolation(err) || attempt >= CODE_ATTEMPTS) throw err;
            }
          }
        };
        const id = insert();
        db.run(
          'INSERT INTO order_events (order_id, status, created_by, created_at) VALUES (?, ?, ?, ?)',
          id, status, by, now,
        );
        if (interest) write('interests', interest.id, { status: 'converted', order_id: id });
        return needOrder(id);
      });
      bus.emit('order.created', { order, customer });
      return order;
    },

    getOrder,
    getOrderByCode,

    listOrders: (options = {}) => list(
      options,
      `t.*, ${CUSTOMER_COLUMNS}`,
      'orders t JOIN customers c ON c.id = t.customer_id',
      (q) => {
        const title = { sql: "t.title LIKE ? ESCAPE '\\'", params: [likePattern(q)] };
        // Part of a code is enough: "abcd-23" finds ABCD2345.
        const code = q.replace(/[\s#\u2010-\u2015-]/g, '');
        if (!code) return title;
        return { sql: `${title.sql} OR t.code LIKE ? ESCAPE '\\'`, params: [...title.params, likePattern(code)] };
      },
    ),

    updateOrder(id, patch) {
      const order = needOrder(id);
      const status = pick(patch, 'status');
      if (status !== undefined && status !== order.status) {
        // Would skip the history and the message to the customer.
        throw validationError({ status: 'The status is changed separately, not together with the other fields.' });
      }
      /** @type {Record<string, SqlValue>} */
      const values = {};
      if (pick(patch, 'title') !== undefined) values.title = readTitle(patch.title);
      if (pick(patch, 'details') !== undefined) {
        values.details = cleanText(patch.details, MAX_DETAILS, { multiline: true });
      }
      if (pick(patch, 'amount') !== undefined) values.amount = readAmount(patch.amount);
      if (pick(patch, 'eta') !== undefined) values.eta = readEta(patch.eta);
      const contactBound = pick(patch, 'contactBound', 'contact_bound');
      if (contactBound !== undefined) {
        // The other direction would have to know which addresses came with the order.
        if (contactBound !== false && contactBound !== 0) throw validationError({ contactBound: 'Can only be false.' });
        values.contact_bound = 0;
      }
      write('orders', order.id, values);
      return needOrder(order.id);
    },

    addSender(id, { phone = null, userId = null }) {
      return db.tx(() => {
        const order = needOrder(id);
        const customer = app.services.customers.get(order.customer_id);
        const digits = phone && phone.replace(/^\+/, '');
        if (!customer || customer.anonymized_at !== null || !order.contact_bound || order.contact_phone
          || order.contact_wa_user_id) return order;
        // Asking for the order is consent to hear about it, but does not take back an earlier "stop" (`consentFor`).
        write('orders', order.id, {
          contact_phone: digits || null, contact_wa_user_id: userId || null, contact_consent: 1,
        });
        return needOrder(order.id);
      });
    },

    setStatus(id, statusKey, { note, notifyCustomer = true, isPublic = true, by = 'system' } = {}) {
      const status = oneOf(statusKey, [...stageKeys, CANCELLED], 'status');
      const actor = oneOf(by, ACTORS, 'by');
      const text = cleanText(note, MAX_NOTE, { multiline: true });
      const { order, previous } = db.tx(() => {
        const before = needOrder(id);
        write('orders', before.id, { status });
        db.run(
          'INSERT INTO order_events (order_id, status, note, is_public, created_by, created_at) '
            + 'VALUES (?, ?, ?, ?, ?, ?)',
          before.id, status, text, isPublic, actor, clock.now(),
        );
        return { order: needOrder(before.id), previous: before.status };
      });
      const customer = app.services.customers.get(order.customer_id);
      // A note marked private must not reach the customer through the notification either.
      bus.emit('order.status', {
        order, customer, previous, note: isPublic ? text : '', notifyCustomer: notifyCustomer !== false,
      });
      return order;
    },

    listEvents,
    formatCode,

    publicTracking(code) {
      const order = getOrderByCode(code);
      if (!order) return null;
      const events = listEvents(order.id);
      /** @type {Map<string, number>} */
      const reached = new Map();
      let previous = '';
      for (const { status, created_at: at } of events) {
        const index = stageKeys.indexOf(status);
        if (index >= 0 && status !== previous) {
          reached.set(status, at);
          // Moving an order back takes the later stages away again.
          for (const later of stageKeys.slice(index + 1)) reached.delete(later);
        }
        previous = status;
      }
      return {
        code: formatCode(order.code),
        title: order.title,
        status: order.status,
        statusLabel: labelOf(order.status),
        stageIndex: stageKeys.indexOf(order.status),
        stages: config.orderStages.map(({ key, label }) => ({ key, label, reachedAt: reached.get(key) ?? null })),
        events: events.filter((e) => e.is_public === 1).reverse()
          .map((e) => ({ label: labelOf(e.status), note: e.note, at: e.created_at })),
        eta: order.eta,
        cancelled: order.status === CANCELLED,
      };
    },
  };
}

/**
 * Attaches `app.services.orders`.
 * @param {App} app
 */
export function install(app) {
  app.services.orders = createOrderService(app);
}
