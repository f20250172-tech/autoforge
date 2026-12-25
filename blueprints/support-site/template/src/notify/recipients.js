// @ts-check
/**
 * Where messages about one enquiry or order may go (SPEC §7).
 *
 * Anybody can type anybody's address into a form. A stranger may have created the record of a customer, with the
 * stranger's own number in it, before the real person ever wrote. So a customer record alone says nothing about who may
 * read about an order: a message goes to the addresses that came with that very request and to no others, whichever
 * record holds them. A returning customer who adds a second address on another device has two records, and must hear
 * about the order all the same. Requests that the owner released (`contact_bound` = 0) use the customer's record.
 *
 * WhatsApp needs consent: given with the request, or on the record that holds the number, and nobody who asked to stop
 * is written to. Both need a look into the database, which the orders service did when it read the row (`contact_wa`).
 */
import { samePhone } from '../whatsapp/phone.js';

/**
 * @typedef {{ contact_phone: string | null, contact_email: string | null, contact_wa_user_id: string | null,
 *   contact_bound: number, contact_consent?: number, contact_wa?: import('../customers.js').WhatsappConsent }} Binding
 *   columns of `orders` and `interests`, as the orders service returns them
 * @typedef {{ to: string } | { userId: string }} WhatsappAddress
 *
 * @typedef {object} Recipients
 * @property {WhatsappAddress | null} whatsapp
 * @property {string | null} email
 * @property {string} whatsappReason   for the owner: why there is no WhatsApp message; '' when there is one
 * @property {string} emailReason      the same for e-mail
 */

/**
 * @param {import('../customers.js').Customer} customer
 * @param {{ record?: Binding | null, noun?: 'order' | 'enquiry' }} [options]
 *   `record`: the enquiry or order the message is about; without one, all addresses of the customer count
 * @returns {Recipients}
 */
export function recipientsOf(customer, { record = null, noun = 'order' } = {}) {
  const bound = Boolean(record?.contact_bound);
  const ofCustomer = {
    phone: customer.phone, userId: customer.wa_user_id, email: customer.email,
    consent: customer.wa_opt_in ? 'agreed' : customer.wa_opt_out_at ? 'stopped' : 'none',
  };
  const ofRequest = {
    // In the spelling of the record: WhatsApp knows some people under one of two forms of their number only.
    phone: record && samePhone(record.contact_phone, customer.phone) ? customer.phone : record?.contact_phone ?? null,
    userId: record?.contact_wa_user_id ?? null, email: record?.contact_email ?? null,
    consent: record?.contact_wa ?? consentWithoutLookup(customer, record),
  };
  // Released: the record counts, but releasing an order must not take away the way it had.
  const [first, second] = bound ? [ofRequest, null] : [ofCustomer, ofRequest];
  /** @param {typeof ofCustomer | null} source @returns {WhatsappAddress | null} */
  const addressOf = (source) => (
    source?.phone ? { to: source.phone } : source?.userId ? { userId: source.userId } : null);

  const chosen = !bound && ofCustomer.consent !== 'agreed' && ofRequest.consent === 'agreed' && addressOf(ofRequest)
    ? ofRequest : addressOf(first) ? first : second;
  const address = addressOf(chosen);
  let whatsappReason = '';
  if (!address) {
    whatsappReason = bound ? `This ${noun} came without a phone number.` : 'This customer has no phone number.';
  } else if (chosen?.consent !== 'agreed') {
    whatsappReason = `This customer has not agreed to WhatsApp messages${chosen?.consent === 'stopped' ? ' any more' : ''}.`;
  }

  const email = first?.email ?? second?.email ?? null;
  return {
    whatsapp: whatsappReason === '' ? address : null,
    email,
    whatsappReason,
    emailReason: email ? '' : bound ? `This ${noun} came without an e-mail address.`
      : 'This customer has no e-mail address.',
  };
}

/**
 * For a row that was read without the orders service. The outbox checks once more before anything leaves.
 * @param {import('../customers.js').Customer} customer @param {Binding | null} record
 */
function consentWithoutLookup(customer, record) {
  const isTheirs = record !== null && (samePhone(record.contact_phone, customer.phone)
    || (customer.wa_user_id !== null && record.contact_wa_user_id === customer.wa_user_id));
  if (isTheirs && customer.wa_opt_out_at) return 'stopped';
  return record?.contact_consent || (isTheirs && customer.wa_opt_in) ? 'agreed' : 'none';
}
