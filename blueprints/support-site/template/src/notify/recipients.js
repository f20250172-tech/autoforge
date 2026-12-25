// @ts-check
/**
 * Where messages about one enquiry or order may go (SPEC §7).
 *
 * Anybody can type anybody's address into a form. A stranger may have created the record of a customer, with the
 * stranger's own number in it, before the real person ever wrote. So a customer record alone says nothing about who may
 * read about an order: a message goes only to an address that came with that very request AND is on the record. Orders
 * that the owner entered or released (`contact_bound` = 0) use every address on the record.
 */
import { samePhone } from '../whatsapp/phone.js';

/**
 * @typedef {{ contact_phone: string | null, contact_email: string | null, contact_wa_user_id: string | null,
 *   contact_bound: number }} Binding columns of `orders` and `interests`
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
  const { phone, wa_user_id: userId, email } = customer;
  const bound = record?.contact_bound ? record : null;
  const mayUse = {
    phone: phone && (!bound || samePhone(bound.contact_phone, phone)),
    userId: userId && (!bound || bound.contact_wa_user_id === userId),
    email: email && (!bound || bound.contact_email === email),
  };

  /** @type {WhatsappAddress | null} */
  const address = phone && mayUse.phone ? { to: phone } : userId && mayUse.userId ? { userId } : null;
  let whatsappReason = '';
  if (!address) {
    if (bound?.contact_phone) {
      whatsappReason = `The phone number that came with this ${noun} is not on the customer’s record.`;
    } else if (bound) whatsappReason = `This ${noun} came without a phone number.`;
    else whatsappReason = 'This customer has no phone number.';
  } else if (!customer.wa_opt_in) whatsappReason = 'This customer has not agreed to WhatsApp messages.';

  let emailReason = '';
  if (!mayUse.email) {
    if (bound?.contact_email) {
      emailReason = `The e-mail address that came with this ${noun} is not on the customer’s record.`;
    } else if (bound) emailReason = `This ${noun} came without an e-mail address.`;
    else emailReason = 'This customer has no e-mail address.';
  }
  return {
    whatsapp: whatsappReason === '' ? address : null,
    email: mayUse.email ? email : null,
    whatsappReason,
    emailReason,
  };
}
