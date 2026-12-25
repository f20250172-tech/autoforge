// @ts-check
/**
 * What all admin routes share: registration behind the login, input validation with one message per field, and the
 * shapes in which records leave the server.
 *
 * Records keep the column names of the database (`customer_id`, `created_at`); computed fields are added to them.
 * A visitor's id is the value of that visitor's cookie, so it is never part of an answer.
 */
import { asId, cleanText, paging } from '../customers.js';
import { recipientsOf } from '../notify/recipients.js';
import { formatCode } from '../orders.js';
import { HttpError, validationError } from '../util.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../http/router.js').Context} Context */
/** @typedef {import('../http/router.js').Handler} Handler */
/** @typedef {import('../db.js').Row} Row */

export const PREFIX = '/admin/api';

/**
 * @typedef {object} AdminRoutes registers below `/admin/api/`, always behind login and CSRF check
 * @property {(path: string, handler: Handler) => void} get
 * @property {(path: string, handler: Handler) => void} post
 * @property {(path: string, handler: Handler) => void} patch
 * @property {(path: string, handler: Handler) => void} put
 * @property {(path: string, handler: Handler) => void} delete
 */

/** Routes are registered only through this object, so none can be left unprotected. @param {App} app */
export function adminRoutes(app) {
  /** @param {'get' | 'post' | 'patch' | 'put' | 'delete'} method */
  const register = (method) => (/** @type {string} */ path, /** @type {Handler} */ handler) => (
    app.router[method](`${PREFIX}/${path}`, ...app.services.auth.guard, handler));
  return /** @type {AdminRoutes} */ ({
    get: register('get'),
    post: register('post'),
    patch: register('patch'),
    put: register('put'),
    delete: register('delete'),
  });
}

/**
 * Record who changed what. Details name fields and states, never contents: the log outlives the data it describes.
 * @param {App} app @param {Context} ctx @param {string} action @param {string} [target] e.g. `order:12`
 * @param {Record<string, unknown>} [detail]
 */
export function audit(app, ctx, action, target = '', detail = {}) {
  app.services.auth.audit(action, target, detail, ctx.admin?.id ?? null);
}

/* ------------------------------------------------------------------------------------------- input */

/** @param {Context} ctx @returns {number} the `:id` of the address */
export function readId(ctx) {
  const id = asId(ctx.params.id);
  if (id === null) throw validationError({ id: 'Must be a whole number.' }, 'This address is not valid.');
  return id;
}

/**
 * @template T
 * @param {T | null | undefined} record @param {string} message
 * @returns {T}
 */
export function found(record, message) {
  if (record === null || record === undefined) throw new HttpError(404, message);
  return record;
}

/**
 * Paging and filters of a list.
 * @param {Context} ctx
 * @param {Record<string, readonly string[]>} [filters] allowed values per query parameter
 * @returns {{ limit: number, offset: number, q: string, [filter: string]: any }}
 */
export function readListQuery(ctx, filters = {}) {
  /** @type {Record<string, string>} */
  const problems = {};
  /** @type {Record<string, string | undefined>} */
  const raw = {};
  for (const name of ['limit', 'offset']) {
    const value = ctx.query.get(name) || undefined;
    if (value !== undefined && !/^\d{1,9}$/.test(value)) problems[name] = 'Must be a whole number.';
    else raw[name] = value;
  }
  /** @type {Record<string, string>} */
  const chosen = {};
  for (const [name, allowed] of Object.entries(filters)) {
    const value = ctx.query.get(name) ?? '';
    if (value === '') continue;
    if (allowed.includes(value)) chosen[name] = value;
    else problems[name] = `Must be one of: ${allowed.join(', ')}.`;
  }
  if (Object.keys(problems).length > 0) throw validationError(problems, 'This filter is not valid.');
  return { ...paging(raw), q: cleanText(ctx.query.get('q') ?? '', 200), ...chosen };
}

/**
 * Reads the fields of a JSON body and collects one message per wrong field; `done()` throws them together.
 * A field that is missing reads as `undefined`, which the services take as "leave unchanged".
 */
export class Fields {
  /** @param {Record<string, any>} body */
  constructor(body) {
    this.body = body;
    /** @type {Record<string, string>} */
    this.problems = {};
  }

  /** @param {string} key */
  has(key) {
    return Object.hasOwn(this.body, key) && this.body[key] !== undefined;
  }

  /**
   * @param {string} key @param {{ max: number, required?: string | false, multiline?: boolean }} rule
   *   `required`: message for a missing or blank value
   * @returns {string | undefined}
   */
  text(key, { max, required = false, multiline = false }) {
    const value = this.has(key) ? this.body[key] : undefined;
    if (value !== undefined && value !== null && typeof value !== 'string') {
      this.problems[key] = 'Must be text.';
      return undefined;
    }
    // Cleaned without a limit first: cutting a long text silently would lose what the person typed.
    const text = cleanText(value ?? '', Infinity, { multiline });
    if (text === '' && required) this.problems[key] = required;
    else if ([...text].length > max) this.problems[key] = `Use at most ${max} characters.`;
    return value === undefined ? undefined : text;
  }

  /** @param {string} key @returns {boolean | undefined} */
  bool(key) {
    if (!this.has(key)) return undefined;
    if (typeof this.body[key] !== 'boolean') this.problems[key] = 'Must be true or false.';
    return this.body[key];
  }

  /** @param {string} key @param {readonly string[]} allowed @param {{ required?: boolean }} [options] */
  choice(key, allowed, { required = false } = {}) {
    if (!this.has(key) && !required) return undefined;
    if (!allowed.includes(this.body[key])) this.problems[key] = `Must be one of: ${allowed.join(', ')}.`;
    return this.body[key];
  }

  /**
   * @param {string} key @param {{ min: number, max: number, integer?: boolean, hint: string }} rule
   * @returns {number | null | undefined} null clears the value
   */
  number(key, { min, max, integer = false, hint }) {
    if (!this.has(key)) return undefined;
    const value = this.body[key];
    if (value === null) return null;
    const ok = typeof value === 'number' && value >= min && value <= max && (!integer || Number.isInteger(value));
    if (!ok) this.problems[key] = hint;
    return value;
  }

  /** @param {string} [message] @throws {HttpError} 400 when any field is wrong */
  done(message) {
    if (Object.keys(this.problems).length > 0) throw validationError(this.problems, message);
  }
}

/** Names of the given fields that are part of a change, for the audit log. @param {Record<string, any>} patch */
export const changedKeys = (patch) => Object.keys(patch).filter((key) => patch[key] !== undefined);

/* ------------------------------------------------------------------------------------------ output */

/** @param {string} text @param {number} [max] @returns {string} one line */
export function preview(text, max = 140) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  const chars = [...line];
  return chars.length <= max ? line : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/**
 * A customer as far as another page has to name them, with the addresses that only a visitor typed.
 * @param {App} app @param {import('../customers.js').Customer} customer
 */
export function customerCard(app, customer) {
  const { id, name, phone, email } = customer;
  return { id, name, phone, email, hasWhatsappAccount: customer.wa_user_id !== null,
    unconfirmed: app.services.customers.unconfirmed(customer), ...addressFacts(app, customer) };
}

/**
 * Where the addresses on a record came from. The id of a WhatsApp account says nothing to a person and stays here.
 * @param {App} app @param {import('../customers.js').Customer} customer
 */
export function addressFacts(app, customer) {
  const { addresses, mixed } = app.services.customers.addressesOf(customer);
  return { mixed, addresses: addresses.map((/** @type {import('../customers.js').KnownAddress} */ one) => (
    one.kind === 'account' ? { ...one, value: '' } : one)) };
}

/**
 * A question to the owner instead of a change. Nothing was stored; the page asks and sends the same again with the
 * answer.
 * @param {string} code @param {string} message @param {any} details
 */
export const askBack = (code, message, details) => Object.assign(new HttpError(409, message, { code }), { details });

/** @param {App} app @param {string} status @returns {string} name of an order status for people */
export function statusLabel(app, status) {
  if (status === 'cancelled') return 'Cancelled';
  return app.config.orderStages.find((stage) => stage.key === status)?.label
    // A stage may have been removed from the configuration while old orders still carry it.
    ?? status.replace(/_+/g, ' ').trim().replace(/^./, (first) => first.toUpperCase());
}

/** @param {App} app @param {Row} order */
export function orderView(app, order) {
  return {
    ...order,
    code: formatCode(order.code),
    status_label: statusLabel(app, order.status),
    stage_index: app.config.orderStages.findIndex((stage) => stage.key === order.status),
  };
}

/** @param {Row} interest */
export function interestView({ visitor_id: _secret, ...interest }) {
  return interest.order_code ? { ...interest, order_code: formatCode(interest.order_code) } : interest;
}

/** @param {Row} conversation */
export function conversationView({ visitor_id: _secret, state: _internal, ...conversation }) {
  return conversation;
}

/**
 * Whether and how a customer can be told about an order, with the reasons when it is not possible.
 * @param {App} app @param {import('../customers.js').Customer | null} customer
 * @param {{ record?: import('../notify/recipients.js').Binding | null, noun?: 'order' | 'enquiry' }} [about]
 *   the order or enquiry; without one, it is about a new order that the owner enters for this customer
 * @returns {{ whatsapp: boolean, email: boolean, reason: string, whatsappTo: string, emailTo: string,
 *   emailReason: string }}   `reason`: why not on WhatsApp; `whatsappTo`: digits, or '' for somebody without a number
 */
export function notifyOptions(app, customer, about = {}) {
  /** @param {string} reason */
  const nobody = (reason) => ({
    whatsapp: false, email: false, reason, whatsappTo: '', emailTo: '', emailReason: reason,
  });
  if (!customer || customer.anonymized_at) return nobody('The data of this customer was deleted.');
  if (!app.settings.effective('notifications').customer.orderUpdates) {
    return nobody('Order updates to customers are switched off in the settings.');
  }
  const { whatsapp, email, whatsappReason, emailReason } = recipientsOf(customer, about);
  const reason = whatsappReason || (app.settings.effective('whatsapp').driver === 'callmebot'
    ? 'CallMeBot can only write to you, not to customers.' : '');
  const noEmail = emailReason || (app.services.email?.enabled?.() ? '' : 'Sending e-mail is not set up.');
  return {
    whatsapp: reason === '',
    email: noEmail === '',
    reason,
    whatsappTo: reason === '' && whatsapp && 'to' in whatsapp ? whatsapp.to : '',
    emailTo: noEmail === '' && email ? email : '',
    emailReason: noEmail,
  };
}
