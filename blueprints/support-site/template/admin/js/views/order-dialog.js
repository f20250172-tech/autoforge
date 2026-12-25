// @ts-check
/** Dialog for a new order: from a lead, for a known customer, or for somebody who called. */
import { ApiError, get, post, withQuery } from '../api.js';
import { debounce, fill, h } from '../dom.js';
import { customerName, dateInput, phone } from '../format.js';
import { button, clearErrors, dialog, field, form, notice, report, toast } from '../ui.js';

const NOT_CONFIRMED = 'typed by a visitor, never confirmed';

/** Addresses of a customer in one line, with a mark on those nobody has confirmed. @param {any} customer */
export const markedAddresses = (customer) => [
  ...customer.phone ? [[phone(customer.phone), 'phone']] : [], ...customer.email ? [[customer.email, 'email']] : [],
].map(([text, kind]) => (customer.unconfirmed?.includes(kind) ? `${text} (${NOT_CONFIRMED})` : text)).join(', ');

/** Where the confirmation of an order for an enquiry goes: to the addresses that came with it. @param {any} notify */
function confirmationText(notify) {
  const ways = [notify.whatsapp && `${phone(notify.whatsappTo) || 'the customer’s account'} by WhatsApp`,
    notify.email && `${notify.emailTo} by e-mail`].filter(Boolean);
  return ways.length > 0 ? `Confirmation goes to: ${ways.join(' and ')}, with the tracking link.`
    : `No confirmation is sent. ${notify.reason}`;
}

/**
 * The addresses of a known customer that this order will use. What only a visitor typed may belong to somebody else, so
 * the owner can leave it out.
 * @param {any} data customer, notify and unconfirmed, as `customers/:id` answers
 */
function targets({ customer, notify, unconfirmed }) {
  /** @param {string} text @param {'phone' | 'email'} kind @param {string} problem */
  const line = (text, kind, problem) => {
    const label = `${text}${problem ? ` – not possible now: ${problem}` : ''}`;
    if (!unconfirmed.includes(kind)) return { el: h('p', {}, label), isUsed: () => true };
    const box = field(label, { type: 'checkbox', value: true, hint: `This address was ${NOT_CONFIRMED}. Untick it when `
      + 'you do not know it.' });
    return { el: box.el, isUsed: () => box.value() };
  };
  const byPhone = customer.phone || customer.wa_user_id ? line(
    `${phone(customer.phone) || 'The account the customer wrote from'} by WhatsApp`, 'phone',
    notify.whatsapp ? '' : notify.reason) : null;
  const byEmail = customer.email ? line(`${customer.email} by e-mail`, 'email', notify.email ? '' : notify.emailReason)
    : null;
  return {
    el: h('fieldset', { class: 'choices' }, h('legend', {}, 'Confirmation goes to:'), byPhone?.el, byEmail?.el,
      byPhone || byEmail ? null : h('p', { class: 'muted' }, 'Nobody: this customer has no phone number and no e-mail '
        + 'address.')),
    value: () => ({
      phone: byPhone?.isUsed() ? customer.phone ?? '' : '', email: byEmail?.isUsed() ? customer.email : '',
      whatsappAccount: Boolean(byPhone?.isUsed() && customer.wa_user_id),
    }),
  };
}

/**
 * Search and choose an existing customer.
 * @param {{ without?: number, onChoose?: (customer: any) => void, nobody?: string }} [options]
 *   `onChoose`: also called with null when the choice is taken back
 */
export function customerPicker({ without, onChoose = () => {}, nobody = 'Nobody found.' } = {}) {
  /** @type {any} */
  let chosen = null;
  const results = h('div', { class: 'picker-results' });
  const search = field('Customer', {
    type: 'search', placeholder: 'Name, phone or e-mail', autocomplete: 'off',
    hint: 'Type a part of the name and choose from the list.',
  });
  const show = async () => {
    const q = search.value().trim();
    const { items } = await get(withQuery('customers', { q, limit: 5 }));
    if (q !== search.value().trim() || chosen) return;
    const usable = items.filter((/** @type {any} */ customer) => !customer.anonymized_at && customer.id !== without)
      .slice(0, 4);
    fill(results, usable.length === 0 ? h('p', { class: 'muted' }, nobody)
      : usable.map((/** @type {any} */ customer) => h('button', {
        type: 'button', class: 'picker-item',
        on: { click: () => {
          chosen = customer;
          search.input.value = customerName(customer);
          search.setError('');
          fill(results, h('p', { class: 'picked' }, [phone(customer.phone),
            customer.email].filter(Boolean).join(' · ')));
          onChoose(customer);
        } },
      }, h('span', {}, customerName(customer)),
      h('span', { class: 'muted' }, [phone(customer.phone), customer.email].filter(Boolean).join(' · ')))));
  };
  const showSoon = debounce(() => void show().catch(() => {}), 250);
  search.input.addEventListener('input', () => {
    if (chosen) onChoose(null);
    chosen = null;
    showSoon();
  });
  void show().catch(() => {});
  return { field: search, el: h('div', {}, search.el, results), get id() { return chosen?.id ?? null; } };
}

/**
 * @param {{ customer?: any, interest?: any, notify?: any, unconfirmed?: string[], onDone: (order: any) => void }} options
 *   without `customer` the dialog asks for one
 */
export function orderDialog({ customer, interest, notify, unconfirmed = [], onDone }) {
  const title = field('What is ordered', {
    required: true, maxlength: 200, value: interest?.offering_name ?? '',
    hint: 'The customer sees this on the tracking page.',
  });
  const details = field('Details', {
    type: 'textarea', maxlength: 4000,
    value: interest ? [interest.quantity ? `Quantity: ${interest.quantity}` : '', interest.message].filter(Boolean)
      .join('\n') : '',
    hint: 'Only you see this.',
  });
  const amount = field('Amount', { type: 'number', min: 0, step: 'any', inputmode: 'decimal' });
  const eta = field('Expected date', { type: 'date' });

  /** Where the confirmation goes; null while no customer is chosen. @type {ReturnType<typeof targets> | null} */
  let sendTo = null;
  const panel = h('div', {});
  /** @param {any} data */
  const showTargets = (data) => {
    sendTo = data && targets(data);
    fill(panel, sendTo?.el);
  };
  if (customer && !interest) showTargets({ customer, notify, unconfirmed });
  const loadTargets = async (/** @type {number} */ id) => {
    const data = await get(`customers/${id}`);
    if (picker?.id === id) showTargets(data);
  };
  const picker = customer ? null : customerPicker({
    nobody: 'Nobody found. Choose “New customer” above.',
    onChoose: (chosen) => {
      showTargets(null);
      if (chosen) loadTargets(chosen.id).catch(report);
    },
  });
  const person = {
    name: field('Name', { autocomplete: 'off', maxlength: 120 }),
    phone: field('Phone', { type: 'tel', autocomplete: 'off', placeholder: '+1 555 010 0200' }),
    email: field('E-mail', { type: 'email', autocomplete: 'off' }),
    waOptIn: field('Has agreed to receive WhatsApp messages', { type: 'checkbox' }),
  };
  let isNew = false;
  /** The record that the owner agreed to use for the typed details. @type {number | undefined} */
  let confirmed;
  const question = h('div', { role: 'status' });
  const takeBack = () => {
    confirmed = undefined;
    fill(question);
  };
  for (const item of Object.values(person)) item.input.addEventListener('input', takeBack);
  const existing = h('div', {}, picker?.el, panel);
  const fresh = h('div', { class: 'form', hidden: true }, Object.values(person).map((item) => item.el),
    h('p', { class: 'muted' }, 'Messages about this order go to the addresses you enter here.'), question);
  /** The details belong to a record that names further addresses. Nothing was stored yet.
   * @param {ApiError} err @param {HTMLFormElement | null} element */
  const ask = ({ message, details }, element) => {
    const [match] = details.matches;
    const use = button(`Use customer #${match.id}`, { small: true, onClick: () => {
      confirmed = match.id;
      element?.requestSubmit();
    } });
    fill(question, notice('warning', h('p', {}, message),
      h('p', {}, `On record: ${customerName(match)}, ${markedAddresses(match) || 'a WhatsApp account'}.`),
      h('p', {}, 'The order is added to this customer. Messages about it go only to the addresses you entered above.'),
      h('div', { class: 'form-actions' }, use)));
    use.focus();
  };
  /** @param {string} value @param {string} label */
  const choice = (value, label) => h('label', { class: 'choice' }, h('input', {
    type: 'radio', name: 'customer-kind', value, checked: value === 'existing',
    on: { change: () => {
      isNew = value === 'new';
      existing.hidden = isNew;
      fresh.hidden = !isNew;
    } },
  }), h('span', {}, label));

  const fields = { title, details, amount, eta, ...person, ...(picker ? { customerId: picker.field } : {}) };
  dialog(interest ? 'Convert to order' : 'New order', (close) => form(fields, {
    submit: 'Create order',
    extra: button('Cancel', { onClick: close }),
    async onSubmit() {
      if (amount.input.validity.badInput) {
        amount.setError('Enter a number, such as 450 or 99.50.');
        amount.input.focus();
        return;
      }
      const body = {
        title: title.value(), details: details.value(),
        amount: amount.value() === '' ? null : Number(amount.value()), eta: dateInput.to(eta.value()),
      };
      /** @type {any} */
      let answer;
      if (interest) answer = await post(`interests/${interest.id}/convert`, body);
      else {
        const whom = customer ? { customerId: customer.id } : isNew ? { customer: {
          name: person.name.value(), phone: person.phone.value(), email: person.email.value(),
          waOptIn: person.waOptIn.value(),
        } } : { customerId: picker?.id };
        try {
          answer = await post('orders', {
            ...body, ...whom, ...(isNew && !customer ? { confirmCustomerId: confirmed } : { sendTo: sendTo?.value() }),
          });
        } catch (err) {
          if (err instanceof ApiError && err.code === 'customer_exists') {
            ask(err, title.input.form);
            return;
          }
          if (err instanceof ApiError && err.code === 'contact_changed') {
            // Shown again as they are now, and the owner decides once more.
            showTargets(await get(`customers/${customer?.id ?? picker?.id}`));
          }
          throw err;
        }
      }
      clearErrors(fields);
      close();
      toast(`Order ${answer.order.code} created.`);
      onDone(answer.order);
    },
  },
  customer ? h('p', { class: 'muted' }, 'For ', h('strong', {}, customerName(customer)))
    : [h('fieldset', { class: 'choices' }, h('legend', {}, 'For whom?'), choice('existing', 'Existing customer'),
      choice('new', 'New customer')), existing, fresh],
  title.el, details.el, h('div', { class: 'form-row' }, amount.el, eta.el),
  interest && notify ? h('p', { class: 'muted' }, confirmationText(notify)) : customer ? panel : null));
}
