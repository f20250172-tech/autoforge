// @ts-check
/** Times, amounts, numbers and names as people read them. */

let locale = 'en';
let currency = 'USD';

/** @param {{ locale: string, currency: string }} site */
export function setFormats(site) {
  try {
    new Intl.DateTimeFormat(site.locale);
    locale = site.locale;
  } catch {
    locale = 'en'; // unknown to this browser
  }
  currency = site.currency;
}

/** @param {number | null | undefined} ms @param {Intl.DateTimeFormatOptions} options */
function format(ms, options) {
  return ms === null || ms === undefined ? '' : new Intl.DateTimeFormat(locale, options).format(ms);
}

/** @param {number | null | undefined} ms */
export const dateTime = (ms) => format(ms, { dateStyle: 'medium', timeStyle: 'short' });
/** @param {number | null | undefined} ms */
export const date = (ms) => format(ms, { dateStyle: 'medium' });
/** @param {number | null | undefined} ms */
export const clockTime = (ms) => format(ms, { timeStyle: 'short' });

/** @param {number} a @param {number} b @returns {boolean} */
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

/** Heading above the messages of one day. @param {number} ms */
export function dayName(ms) {
  if (sameDay(ms, Date.now())) return 'Today';
  if (sameDay(ms, Date.now() - 86_400_000)) return 'Yesterday';
  return format(ms, { weekday: 'long', day: 'numeric', month: 'long' });
}

/** Short time for lists: the clock today, the weekday this week, else the date. @param {number | null} ms */
export function shortTime(ms) {
  if (!ms) return '';
  const now = Date.now();
  if (sameDay(ms, now)) return clockTime(ms);
  if (now - ms < 6 * 86_400_000 && ms < now) return format(ms, { weekday: 'short' });
  const thisYear = new Date(ms).getFullYear() === new Date(now).getFullYear();
  return format(ms, { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }) });
}

/** @param {number | null | undefined} amount @param {string} [unit] currency of the record */
export function money(amount, unit = currency) {
  if (amount === null || amount === undefined) return '';
  try {
    const whole = Number.isInteger(amount) ? { minimumFractionDigits: 0 } : {};
    return new Intl.NumberFormat(locale, { style: 'currency', currency: unit, ...whole }).format(amount);
  } catch {
    return `${amount} ${unit}`;
  }
}

/** @param {number} value */
export const count = (value) => new Intl.NumberFormat(locale).format(value);

/** @param {number} n @param {string} one @param {string} [many] */
export const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/** @param {string | null | undefined} digits */
export const phone = (digits) => (digits && /^\d+$/.test(digits) ? `+${digits}` : digits || '');

/** Value of a date field for a time, and back. Noon, so that no time zone turns it into another day. */
export const dateInput = {
  /** @param {number | null} ms */
  from(ms) {
    if (ms === null) return '';
    const d = new Date(ms);
    return [String(d.getFullYear()).padStart(4, '0'), d.getMonth() + 1, d.getDate()]
      .map((part) => String(part).padStart(2, '0')).join('-');
  },
  /** @param {string} value */
  to: (value) => (value === '' ? null : new Date(`${value}T12:00:00`).getTime()),
};

/** @param {Record<string, any> | null} customer */
export function customerName(customer) {
  if (!customer) return '';
  if (customer.anonymized_at) return `Deleted customer #${customer.id}`;
  return customer.name || phone(customer.phone) || customer.email || `Customer #${customer.id}`;
}

/** Who a conversation is with. @param {Record<string, any>} conversation */
export function personOf(conversation) {
  return conversation.customer_name || phone(conversation.customer_phone ?? conversation.wa_phone)
    || conversation.customer_email || `Visitor in chat #${conversation.id}`;
}

export const LABELS = Object.freeze({
  /** @type {Record<string, string>} */
  conversation: { open: 'Open', pending_human: 'Waiting for you', closed: 'Closed' },
  /** @type {Record<string, string>} */
  interest: { new: 'New', contacted: 'Contacted', qualified: 'Qualified', converted: 'Converted', lost: 'Lost' },
  /** @type {Record<string, string>} */
  kind: { inquiry: 'Enquiry', quote: 'Quote request', order: 'Order request' },
  /** @type {Record<string, string>} */
  source: { web_form: 'Website form', web_chat: 'Website chat', whatsapp: 'WhatsApp', admin: 'Added by you' },
  /** @type {Record<string, string>} */
  delivery: {
    queued: 'Waiting to be sent', sending: 'Sending', sent: 'Sent', delivered: 'Delivered', read: 'Read',
    failed: 'Not delivered', simulated: 'Simulated', received: 'Received',
  },
  /** @type {Record<string, string>} */
  purpose: {
    owner_alert: 'Alert to you', customer_update: 'Update to customer', chat_reply: 'Chat reply', test: 'Test',
    inbound: 'Incoming',
  },
  /** @type {Record<string, string>} */
  actor: { system: 'automatically', admin: 'by you', owner_whatsapp: 'by you on WhatsApp' },
});
