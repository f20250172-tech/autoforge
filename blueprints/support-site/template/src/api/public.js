// @ts-check
/**
 * Public JSON API except chat (SPEC §5): visits, site facts for the widget, the enquiry form and order tracking.
 */
import { cleanText, normalizeEmail } from '../customers.js';
import { rateLimit } from '../http/security.js';
import { formatCode, INTEREST_KINDS } from '../orders.js';
import { HttpError, isPlainObject, validationError } from '../util.js';
import { VISITOR_COOKIE } from '../visitors.js';
import { phoneProblem } from '../whatsapp/phone.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../http/router.js').Context} Context */

/**
 * @typedef {object} InterestForm validated body of `POST /api/interest`
 * @property {string} name
 * @property {string | null} phone  digits with country code
 * @property {string | null} email
 * @property {'inquiry' | 'quote' | 'order'} kind
 * @property {string | null} offeringKey
 * @property {string} message
 * @property {number | null} quantity
 */

const MINUTE_MS = 60 * 1000;

/** Shown with the order code when the confirmation message has to wait for room. */
export const CONFIRMATION_NOTE = 'Keep this code; the confirmation message may arrive later.';

/** The same form from the same visitor within this time is the same request, sent again. */
export const SAME_FORM_MS = 10 * MINUTE_MS;
const RULES = Object.freeze({
  visit: { limit: 60, windowMs: MINUTE_MS },
  track: { limit: 30, windowMs: MINUTE_MS },
  interest: { limit: 5, windowMs: 10 * MINUTE_MS },
  // Rejected forms have their own, wider limit: a few typing mistakes must not lock a customer out.
  interestAttempt: { limit: 30, windowMs: 10 * MINUTE_MS },
});

/**
 * Under every promise to write on WhatsApp. The same for everybody: whether this number asked to stop is nobody's
 * business but its owner's, and anybody may have typed the number.
 */
export const START_NOTE = 'If you once asked us to stop writing on WhatsApp, send START to our WhatsApp number.';

/** Per address and per visitor (SPEC §5). @param {Context} ctx @returns {(string | null)[]} */
const rateKeys = (ctx) => {
  const vid = ctx.cookies[VISITOR_COOKIE];
  return [ctx.ipKey, vid ? `v:${vid.slice(0, 64)}` : null];
};

/** @param {unknown} value @returns {boolean} whether an optional field was left out or left empty */
const isBlank = (value) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/** @param {string} number @param {string} text */
const waLink = (number, text) => `https://wa.me/${number}?text=${encodeURIComponent(text)}`;

/**
 * @param {Record<string, unknown>} body
 * @returns {{ path: string, referrer?: string, utm?: Record<string, unknown> }}
 */
function readVisit(body) {
  /** @type {Record<string, string>} */
  const fields = {};
  if (typeof body.path !== 'string' || !body.path.startsWith('/')) fields.path = 'Must be a path that starts with "/".';
  if (!isBlank(body.referrer) && typeof body.referrer !== 'string') fields.referrer = 'Must be text.';
  if (!isBlank(body.utm) && !isPlainObject(body.utm)) fields.utm = 'Must be an object.';
  if (Object.keys(fields).length > 0) throw validationError(fields);
  return /** @type {any} */ ({ path: body.path, referrer: body.referrer, utm: body.utm });
}

/**
 * Validate the enquiry form and report every wrong field at once.
 * @param {App} app @param {Record<string, unknown>} body
 * @returns {InterestForm}
 */
export function readInterest(app, body) {
  const { customers } = app.services;
  /** @type {Record<string, string>} */
  const fields = {};
  const name = cleanText(body.name, 200);
  const nameLength = [...name].length;
  if (nameLength < 2 || nameLength > 80) fields.name = 'Enter your name (2–80 characters).';

  /** @type {string | null} */
  let phone = null;
  /** @type {string | null} */
  let email = null;
  if (isBlank(body.phone) && isBlank(body.email)) {
    fields.phone = 'Enter a phone number or an e-mail address.';
    fields.email = fields.phone;
  }
  if (!isBlank(body.phone)) {
    phone = customers.normalizePhone(body.phone);
    if (!phone) fields.phone = phoneProblem(body.phone);
  }
  if (!isBlank(body.email)) {
    email = normalizeEmail(body.email);
    if (!email) fields.email = 'Enter a valid e-mail address.';
  }

  if (typeof body.kind !== 'string' || !INTEREST_KINDS.includes(body.kind)) {
    fields.kind = `Must be one of: ${INTEREST_KINDS.join(', ')}.`;
  }
  const offeringKey = isBlank(body.offeringKey) ? null : body.offeringKey;
  if (offeringKey !== null && !app.config.offerings.some((o) => o.key === offeringKey)) {
    fields.offeringKey = 'Choose one of the listed offerings.';
  }

  if (!isBlank(body.message) && typeof body.message !== 'string') fields.message = 'Must be text.';
  else if (typeof body.message === 'string' && [...body.message.trim()].length > 2000) {
    fields.message = 'Use at most 2000 characters.';
  }

  /** @type {number | null} */
  let quantity = null;
  if (!isBlank(body.quantity)) {
    // Form fields arrive as text.
    const text = String(typeof body.quantity === 'string' ? body.quantity.trim() : body.quantity);
    if ((typeof body.quantity === 'string' || typeof body.quantity === 'number') && /^\d{1,4}$/.test(text)) {
      quantity = Number(text);
    }
    if (!quantity) fields.quantity = 'Enter a whole number between 1 and 9999.';
  }

  if (body.consent !== true) fields.consent = 'Please agree to be contacted, otherwise we cannot answer you.';
  if (Object.keys(fields).length > 0) throw validationError(fields);
  return /** @type {InterestForm} */ ({
    name, phone, email, kind: body.kind, offeringKey, quantity,
    message: cleanText(body.message, 2000, { multiline: true }),
  });
}

/**
 * Store a valid form: customer, enquiry and, for `kind: 'order'`, the order. The way without JavaScript (src/pages) can
 * use it as well.
 * @param {App} app @param {Context} ctx @param {InterestForm} form
 */
export function saveInterest(app, ctx, form) {
  const { visitors, customers, orders, chat } = app.services;
  const { business, offerings } = app.config;
  const visitor = visitors.identify(ctx.req, ctx.res);
  // Nothing in a form proves who sent it. What it adds to a customer who is known already is kept apart, unless this
  // browser belongs to that customer. The consent of the form is stored with the request below, not with the number.
  const customer = customers.upsertByContact({
    // With the plus: the digits are complete, and the customer service reads them once more.
    name: form.name, phone: form.phone && `+${form.phone}`, email: form.email,
    source: 'web_form',
  }, { actingCustomerId: visitor.customer_id, trusted: false });
  visitors.linkCustomer(visitor.id, customer.id);
  const offering = offerings.find((o) => o.key === form.offeringKey);

  // The same form again within a few minutes is a retry after a lost answer, a double click or a reloaded
  // confirmation page: it gets the first answer, and nothing is stored or announced twice. With other details it is
  // another request: at a shared computer the first one may belong to somebody else, who would get the messages.
  const contact = { name: form.name, phone: form.phone, email: form.email, consent: form.phone !== null };
  const earlier = app.db.get(
    'SELECT i.id, o.code AS order_code FROM interests i LEFT JOIN orders o ON o.id = i.order_id '
      + "WHERE i.visitor_id = ? AND i.customer_id = ? AND i.source_channel = 'web_form' AND i.kind = ? "
      + "AND coalesce(i.offering_key, '') = ? AND i.message = ? AND coalesce(i.quantity, 0) = ? AND i.created_at > ? "
      + 'AND i.contact_phone IS ? AND i.contact_email IS ? AND i.contact_name = ? ORDER BY i.id DESC LIMIT 1',
    visitor.id, customer.id, form.kind, form.offeringKey ?? '', form.message, form.quantity ?? 0,
    app.clock.now() - SAME_FORM_MS, contact.phone, contact.email, contact.name,
  );
  const repeated = earlier !== undefined && (form.kind !== 'order' || typeof earlier.order_code === 'string');

  /** @type {{ ok: true, interestId: number, orderCode?: string, trackUrl?: string, whatsappLink?: string,
   *   whatsappNote?: string, confirmationNote?: string }} */
  const answer = { ok: true, interestId: 0 };
  /** @type {string | null} */
  let orderCode = null;
  if (repeated) {
    answer.interestId = Number(earlier.id);
    orderCode = typeof earlier.order_code === 'string' ? earlier.order_code : null;
  } else {
    const interest = orders.createInterest({
      customerId: customer.id,
      visitorId: visitor.id,
      kind: form.kind,
      offeringKey: form.offeringKey,
      message: form.message,
      quantity: form.quantity,
      contact,
      sourceChannel: 'web_form',
    });
    answer.interestId = interest.id;
    chat.formSubmitted(visitor.id, customer.id, { kind: form.kind, offeringKey: form.offeringKey });
    if (form.kind === 'order') {
      orderCode = orders.createOrder({
        customerId: customer.id,
        interestId: interest.id,
        // Shown on the public tracking page, so nothing the visitor typed belongs in here.
        title: offering?.name ?? 'Custom order',
        contact,
        details: [form.quantity ? `Quantity: ${form.quantity}` : '', form.message].filter(Boolean).join('\n'),
        by: 'system',
      }).code;
    }
  }

  const topic = offering ? ` about ${offering.name}` : '';
  let text = `Hi ${business.name}! I just sent you a request${topic} on your website.`;
  if (orderCode !== null) {
    answer.orderCode = formatCode(orderCode);
    answer.trackUrl = `${app.publicUrl}/track?code=${answer.orderCode}`;
    text = `Hi ${business.name}! I just placed the order ${answer.orderCode} on your website.`;
    // The confirmation message can be held back while many orders arrive (SPEC §7): say so instead of letting the
    // customer wait for a message that comes later.
    const order = orders.getOrderByCode(orderCode);
    if (order && app.services.notify?.isConfirmationWaiting?.(order.id)) answer.confirmationNote = CONFIRMATION_NOTE;
  }
  if (business.whatsappNumber) answer.whatsappLink = waLink(business.whatsappNumber, text);
  if (form.phone !== null && app.services.whatsapp.status().canReceive) answer.whatsappNote = START_NOTE;
  return answer;
}

/**
 * Registers `POST /api/visit`, `GET /api/site`, `POST /api/interest` and `GET /api/orders/track`.
 * @param {App} app
 */
export function install(app) {
  const { router, limiter, config } = app;

  router.post('/api/visit', rateLimit(limiter, 'visit', RULES.visit, rateKeys), async (ctx) => {
    const visit = readVisit(await ctx.readJson());
    const { visitors } = app.services;
    const { isNew } = visitors.recordVisit(visitors.identify(ctx.req, ctx.res), visit);
    return { isNew, chatEnabled: config.chat.enabled };
  });

  router.get('/api/site', () => {
    const { business, chat, offerings } = config;
    return {
      businessName: business.name,
      assistantName: chat.assistantName,
      greeting: chat.greeting,
      quickReplies: chat.quickReplies,
      chatEnabled: chat.enabled,
      offerings: offerings.map(({ key, name }) => ({ key, name })),
      whatsappLink: business.whatsappNumber
        ? waLink(business.whatsappNumber, `Hi ${business.name}! I have a question.`) : null,
    };
  });

  const countInterest = rateLimit(limiter, 'interest', RULES.interest, rateKeys);
  router.post(
    '/api/interest',
    rateLimit(limiter, 'interest.attempt', RULES.interestAttempt, rateKeys),
    async (ctx) => {
      const body = await ctx.readJson();
      if (!isBlank(body.website)) {
        // Only programs fill in the hidden field. They get a believable answer, so they have no reason to try again.
        countInterest(ctx);
        const last = Number(app.db.get('SELECT max(id) AS id FROM interests')?.id ?? 0);
        return { ok: true, interestId: last + 1 };
      }
      const form = readInterest(app, body);
      countInterest(ctx);
      return saveInterest(app, ctx, form);
    },
  );

  router.get('/api/orders/track', rateLimit(limiter, 'track', RULES.track, rateKeys), (ctx) => {
    const code = ctx.query.get('code')?.trim();
    if (!code) throw validationError({ code: 'Enter your order code.' });
    const tracking = app.services.orders.publicTracking(code);
    if (!tracking) {
      throw new HttpError(404, 'We could not find an order with this code. Please check it and try again.');
    }
    return tracking;
  });
}
