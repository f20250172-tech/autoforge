// @ts-check
/**
 * Texts of all notifications (SPEC §7). Pure functions: same input, same text.
 *
 * Rules that hold for every message: plain text, at most MAX_CHARS characters, order codes with a dash, at most
 * MAX_QUOTE characters of what a visitor wrote, and never a setting or credential. Payloads may be incomplete
 * (previews, records removed in the meantime): whatever is missing leaves no trace in the text.
 */
import { REPLIES_PER_DAY, REPLIES_PER_HOUR, SAME_TEXTS, UNSURE_ANSWERS } from '../chat/limits.js';
import { CANCELLED } from '../config.js';
import { formatCode } from '../orders.js';
import { formatMoney, isPlainObject } from '../util.js';
import { formatPhone } from '../whatsapp/phone.js';

/**
 * @typedef {object} TemplateContext
 * @property {Pick<import('../config.js').SiteConfig, 'business' | 'orderStages'>} config
 * @property {string} publicUrl   base of all links, no trailing slash
 */

export const MAX_CHARS = 1000;

/** Longest excerpt of a message written by a visitor. */
export const MAX_QUOTE = 200;

/** Most of a stage message; leaves room for the note and the link. */
const MAX_STAGE_MESSAGE = 600;

const KIND_TITLES = /** @type {Record<string, string>} */ ({
  inquiry: 'New enquiry', quote: 'New quote request', order: 'New order request',
});
const KIND_NOUNS = /** @type {Record<string, string>} */ ({
  inquiry: 'enquiry', quote: 'quote request', order: 'order request',
});

/** Reasons the chat engine gives for a hand-off, in words. */
const REASONS = /** @type {Record<string, string>} */ ({
  visitor_request: 'asked for it', assistant: 'the assistant could not help',
});

/** Contact details were typed after too many others and are only in the chat (chat/engine.js). */
const CONTACT_LIMIT = 'contact_limit';

/** A request whose number the visitor did not confirm; the number is only in the chat (chat/engine.js). */
const NUMBER_UNCONFIRMED = 'number_unconfirmed';

/** When the assistant goes on by itself (chat/limits.js). */
const STOP_ENDS = /** @type {Record<string, string>} */ ({
  same_text: 'when they write something else, or after 6 hours', limit_hour: 'when there is room again, within an hour',
  limit_day: 'after 24 hours', not_sure: 'after 24 hours',
});

/** Why the assistant stopped answering somebody on WhatsApp (chat/limits.js). */
const STOPPED = /** @type {Record<string, string>} */ ({
  limit_hour: `it sent ${REPLIES_PER_HOUR} automatic replies to this person within an hour`,
  limit_day: `it sent ${REPLIES_PER_DAY} automatic replies to this person within 24 hours`,
  same_text: `the same message came ${SAME_TEXTS} times in a row, perhaps from another program`,
  not_sure: `it had no answer ${UNSURE_ANSWERS} times in a row`,
});

/* ----------------------------------------------------------------------------------- text helpers */

/** Control and invisible formatting characters: they could reorder or hide parts of an alert. */
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/**
 * Shorten to at most `max` characters including the ellipsis, without cutting an emoji in half.
 * @param {string} text @param {number} max
 */
export function ellipsize(text, max) {
  if (text.length <= max) return text;
  if (max < 1) return '';
  return `${text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`;
}

/** One clean line; anything but text and numbers becomes ''. @param {unknown} value @param {number} [max] */
export function oneLine(value, max = MAX_QUOTE) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return ellipsize(String(value).toWellFormed().replace(/\s+/g, ' ').replace(INVISIBLE, '').trim(), max);
}

/** Like `oneLine`, but keeps line breaks. @param {unknown} value */
function multiLine(value) {
  if (typeof value !== 'string') return '';
  return value.toWellFormed().replace(/\r\n?/g, '\n').replace(INVISIBLE, '').replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** @param {string} text @returns {string} in quotation marks, or '' */
const quoted = (text) => (text ? `"${text}"` : '');

/** @param {string} label @param {string} value */
const field = (label, value) => (value ? `${label}: ${value}` : '');

/** Non-empty lines, as one message. @param {string[]} lines */
const message = (lines) => ellipsize(lines.filter(Boolean).join('\n'), MAX_CHARS);

/** Stands for a placeholder without a value while the text around it is repaired. */
const GAP = '\u0000';

/**
 * Fill `{name}` placeholders. A missing value also removes what only made sense with it: brackets around it, doubled
 * spaces, a comma or colon in front of it. Text around placeholders that do have a value is not touched.
 * @param {string} template
 * @param {Record<string, string | null | undefined>} values   keys that are not listed stay as they are
 */
export function fillPlaceholders(template, values) {
  const filled = template.replaceAll(GAP, '').replace(/\{([a-z]+)\}/gi, (whole, /** @type {string} */ key) => {
    if (!Object.hasOwn(values, key)) return whole;
    return String(values[key] ?? '').replaceAll(GAP, '').trim() || GAP;
  });
  if (!filled.includes(GAP)) return filled.trim();
  return filled.split('\n').map((line) => (line.includes(GAP) ? closeGaps(line) : line)).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

/** @param {string} line */
function closeGaps(line) {
  const text = line
    .replace(/#\u0000/g, GAP)
    .replace(/\(\s*\u0000\s*\)|\[\s*\u0000\s*\]|"\s*\u0000\s*"|“\s*\u0000\s*”|«\s*\u0000\s*»/g, GAP)
    .replace(/\u0000(?:[\s,;:–—-]*\u0000)+/g, GAP);
  const start = /^\s*\u0000[\s,;:.!?–—-]*/.exec(text);
  const rest = start ? text.slice(start[0].length).replace(/^\p{Ll}/u, (letter) => letter.toUpperCase()) : text;
  return rest
    .replace(/[\s,;:–—-]*\u0000\s*(?=[.!?])/g, '')
    .replace(/[\s,;:–—-]*\u0000\s*(?=[,;:])/g, '')
    .replace(/[\s,;:–—-]*\u0000\s*$/, '')
    .replace(/\s*\u0000\s*/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------------------------------- parts */

/** @param {unknown} value @returns {Record<string, any>} */
const record = (value) => (isPlainObject(value) ? value : {});

/** @param {Record<string, any>} row */
const idOf = (row) => (Number.isSafeInteger(row.id) && row.id > 0 ? row.id : null);

/** @param {TemplateContext} ctx @param {string} page @param {number | null} [id] */
const adminLink = (ctx, page, id = null) => `${ctx.publicUrl}/admin/#/${page}${id === null ? '' : `/${id}`}`;

/** @param {unknown} code @returns {string} with dash; '' when there is none */
const displayCode = (code) => (typeof code === 'string' ? formatCode(code) : '');

/** @param {TemplateContext} ctx @param {unknown} code */
export function trackingLink(ctx, code) {
  const shown = displayCode(code);
  return shown ? `${ctx.publicUrl}/track?code=${encodeURIComponent(shown)}` : '';
}

/** Name of an order status for people; also for stages that were removed from the configuration.
 * @param {TemplateContext} ctx @param {unknown} status */
export function statusLabel(ctx, status) {
  if (typeof status !== 'string') return '';
  if (status === CANCELLED) return 'Cancelled';
  return ctx.config.orderStages.find((stage) => stage.key === status)?.label
    ?? status.replace(/_+/g, ' ').trim().replace(/^./, (first) => first.toUpperCase());
}

/** Phone number, or the WhatsApp user id of people who hide theirs. @param {Record<string, any>} customer */
const reach = (customer) => formatPhone(typeof customer.phone === 'string' ? customer.phone : '')
  || oneLine(customer.wa_user_id, 60);

/** @param {Record<string, any>} conversation @param {Record<string, any>} customer */
function person(conversation, customer) {
  const phone = reach(customer) || formatPhone(conversation.wa_phone) || oneLine(conversation.wa_user_id, 60);
  return [oneLine(customer.name, 120), phone, oneLine(customer.email, 120)].filter(Boolean).join(', ');
}

/** @param {Record<string, any>} conversation */
const chatTitle = (conversation) => {
  const id = idOf(conversation);
  return `${id === null ? 'chat' : `chat #${id}`}${conversation.channel === 'whatsapp' ? ' on WhatsApp' : ''}`;
};

/**
 * The name typed with a request, when it is not the one on the record: another member of the family, or a stranger who
 * typed the address of a customer.
 * @param {Record<string, any>} request enquiry or order @param {string} known name of the customer
 */
function requestedBy(request, known) {
  const typed = oneLine(request.contact_name, 120);
  return typed.toLowerCase() === known.toLowerCase() ? '' : field('Requested by', typed);
}

/** Host of the page a visitor came from; the full address may be long and says little. @param {unknown} referrer */
function sourceOf(referrer) {
  const text = oneLine(referrer, 500);
  return URL.canParse(text) ? oneLine(new URL(text).hostname, 100) : oneLine(text, 100);
}

/* ------------------------------------------------------------------------------------------- owner */

/** @type {Record<string, (payload: Record<string, any>, ctx: TemplateContext) => string>} */
const OWNER = {
  'visitor.new'(payload, ctx) {
    const visitor = record(payload.visitor);
    return message([
      `New visitor on ${oneLine(ctx.config.business.name, 60)}`,
      field('Page', oneLine(visitor.landing_path)),
      field('Came from', sourceOf(visitor.referrer)),
      field('Campaign', ['source', 'campaign'].map((key) => oneLine(record(visitor.utm)[key], 100))
        .filter(Boolean).join(' / ')),
      adminLink(ctx, 'overview'),
    ]);
  },
  'chat.started'(payload, ctx) {
    const conversation = record(payload.conversation);
    return message([
      `New ${chatTitle(conversation)}`,
      field('From', person(conversation, record(payload.customer))),
      quoted(oneLine(record(payload.message).body, MAX_QUOTE)),
      adminLink(ctx, 'inbox', idOf(conversation)),
    ]);
  },
  'chat.message'(payload, ctx) {
    const conversation = record(payload.conversation);
    return message([
      `New message in ${chatTitle(conversation)}, waiting for you`,
      field('From', person(conversation, record(payload.customer))),
      quoted(oneLine(record(payload.message).body, MAX_QUOTE)),
      adminLink(ctx, 'inbox', idOf(conversation)),
    ]);
  },
  'chat.handoff'(payload, ctx) {
    const conversation = record(payload.conversation);
    const reason = oneLine(payload.reason);
    if (reason === CONTACT_LIMIT) {
      return message([
        `Contact details in ${chatTitle(conversation)} need your attention`,
        field('From', person(conversation, record(payload.customer))),
        'Too many were typed from the same place, so they were not stored as a customer. You find them in the chat.',
        adminLink(ctx, 'inbox', idOf(conversation)),
      ]);
    }
    if (reason === NUMBER_UNCONFIRMED) {
      return message([
        `A request in ${chatTitle(conversation)} waits for you`,
        field('From', person(conversation, record(payload.customer))),
        field('Number as typed, not confirmed', oneLine(payload.number, 60)),
        quoted(oneLine(payload.text, MAX_QUOTE)),
        adminLink(ctx, 'inbox', idOf(conversation)),
      ]);
    }
    if (Object.hasOwn(STOPPED, reason)) {
      const id = idOf(conversation);
      return message([
        `The assistant stopped answering in ${chatTitle(conversation)}: ${STOPPED[reason]}.`,
        field('From', person(conversation, record(payload.customer))),
        `The person was told that your team takes over. If you do not answer, the assistant goes on ${STOP_ENDS[reason]}`
          + `${id === null ? '.' : `, or at once with "ai on ${id}".`}`,
        adminLink(ctx, 'inbox', id),
      ]);
    }
    return message([
      `Someone wants a person in ${chatTitle(conversation)}`,
      field('From', person(conversation, record(payload.customer))),
      field('Reason', Object.hasOwn(REASONS, reason) ? REASONS[reason] : reason.replace(/_/g, ' ')),
      quoted(oneLine(payload.text, MAX_QUOTE)),
      adminLink(ctx, 'inbox', idOf(conversation)),
    ]);
  },
  'interest.created'(payload, ctx) {
    const interest = record(payload.interest);
    const customer = record(payload.customer);
    const name = oneLine(customer.name, 120);
    const title = KIND_TITLES[interest.kind] ?? KIND_TITLES.inquiry;
    const offering = oneLine(interest.offering_name, 100);
    return message([
      name ? `${title} from ${name}` : title,
      requestedBy(interest, name),
      field('Phone', reach(customer)),
      field('E-mail', oneLine(customer.email, 254)),
      field('About', offering),
      field('Quantity', oneLine(interest.quantity, 10)),
      quoted(oneLine(interest.message, MAX_QUOTE)),
      adminLink(ctx, 'leads', idOf(interest)),
    ]);
  },
  'order.created'(payload, ctx) {
    const order = record(payload.order);
    const { business } = ctx.config;
    return message([
      `New order ${displayCode(order.code)}`.trim(),
      oneLine(order.title, 200),
      field('Customer', person({}, record(payload.customer))),
      requestedBy(order, oneLine(record(payload.customer).name, 120)),
      field('Amount', typeof order.amount === 'number'
        ? formatMoney(order.amount, order.currency || business.currency, business.locale) : ''),
      adminLink(ctx, 'orders', idOf(order)),
    ]);
  },
};

/* ---------------------------------------------------------------------------------------- customer */

/** Looks like an address: "://", "www.", "@" or "word.word" (not "Dr. Smith"), also with the ideographic full stop. */
const LINK_LIKE = /:\/\/|\bwww\b|@|[\p{L}\p{N}_-]\s?[.\u3002]\p{L}{2,}/iu;

/**
 * The name for a greeting. Anybody can type any "name" together with somebody else's address, and the message comes
 * from the business: one that contains an address or a phone number is left out. The name on the record of a customer
 * is told to nobody who may only have typed the address: a request is answered with the name that came with it.
 * @param {Record<string, any>} request enquiry or order @param {Record<string, any>} customer
 */
function greetingName(request, customer) {
  const name = oneLine(request.contact_bound ? request.contact_name : customer.name, 120);
  const plain = name.normalize('NFKC');
  return LINK_LIKE.test(plain) || plain.replace(/\D/g, '').length >= 5 ? '' : name;
}

/**
 * The message of the order's stage. Starts with the business name, because the sender may be an unknown number.
 * @param {Record<string, any>} payload @param {TemplateContext} ctx @param {string} extra note or title
 */
function stageMessage(payload, ctx, extra) {
  const order = record(payload.order);
  const { business, orderStages } = ctx.config;
  const stage = orderStages.find(({ key }) => key === order.status);
  const template = stage?.customerMessage ?? (order.status === CANCELLED
    ? 'Your order {code} has been cancelled.' : 'Your order {code} is now: {status}.');
  const link = trackingLink(ctx, order.code);
  const text = ellipsize(fillPlaceholders(template, {
    code: displayCode(order.code),
    name: greetingName(order, record(payload.customer)),
    business: business.name,
    status: statusLabel(ctx, order.status),
    link,
  }), MAX_STAGE_MESSAGE);
  const head = [text.includes(business.name) ? '' : business.name, text].filter(Boolean).join('\n');
  // A long message with a link in it may have lost it above, so look at the text and not at the template.
  const tail = link && !text.includes(link) ? `Track your order: ${link}` : '';
  const room = MAX_CHARS - head.length - tail.length - 2;
  return message([head, ellipsize(extra, room), tail]);
}

/** @type {Record<string, (payload: Record<string, any>, ctx: TemplateContext) => string>} */
const CUSTOMER = {
  'interest.created'(payload, ctx) {
    const interest = record(payload.interest);
    return message([
      fillPlaceholders('Hi {name}, thank you for contacting {business}.', {
        name: greetingName(interest, record(payload.customer)), business: ctx.config.business.name,
      }),
      fillPlaceholders(`We have received your ${KIND_NOUNS[interest.kind] ?? KIND_NOUNS.inquiry} ({offering}) `
        + 'and will get back to you as soon as we can.', { offering: oneLine(interest.offering_name, 100) }),
    ]);
  },
  'order.created': (payload, ctx) => stageMessage(payload, ctx, oneLine(record(payload.order).title, 200)),
  'order.status': (payload, ctx) => stageMessage(payload, ctx, multiLine(payload.note)),
};

/**
 * @param {Record<string, (payload: Record<string, any>, ctx: TemplateContext) => string>} templates
 * @param {string} eventType @param {unknown} payload @param {TemplateContext} ctx
 */
function render(templates, eventType, payload, ctx) {
  return Object.hasOwn(templates, eventType) ? templates[eventType](record(payload), ctx) : null;
}

/**
 * Alert for the owner.
 * @param {string} eventType @param {unknown} payload payload of the bus event; `customer` may be added to chat events
 * @param {TemplateContext} ctx
 * @returns {string | null} null when the owner gets no message about this event
 */
export function renderOwner(eventType, payload, ctx) {
  return render(OWNER, eventType, payload, ctx);
}

/**
 * Confirmation or update for the customer.
 * @param {string} eventType @param {unknown} payload @param {TemplateContext} ctx
 * @returns {string | null} null when customers get no message about this event
 */
export function renderCustomer(eventType, payload, ctx) {
  return render(CUSTOMER, eventType, payload, ctx);
}

/**
 * Subject line for the e-mail version of a message.
 * @param {'owner' | 'customer'} audience @param {string} eventType @param {unknown} payload
 * @param {TemplateContext} ctx
 */
export function renderSubject(audience, eventType, payload, ctx) {
  const business = oneLine(ctx.config.business.name, 60);
  if (audience === 'owner') {
    const title = renderOwner(eventType, payload, ctx)?.split('\n')[0] ?? '';
    return oneLine(title.includes(business) ? title : `${title} – ${business}`, 150);
  }
  const order = record(record(payload).order);
  if (!order.code) return `Thank you for contacting ${business}`;
  const text = fillPlaceholders('Your order {code}: {status}', {
    code: displayCode(order.code), status: statusLabel(ctx, order.status),
  });
  return oneLine(`${text} – ${business}`, 150);
}
