// @ts-check
/** Dialog for a new order: from a lead, for a known customer, or for somebody who called. */
import { get, post, withQuery } from '../api.js';
import { debounce, fill, h } from '../dom.js';
import { customerName, dateInput, phone } from '../format.js';
import { button, clearErrors, dialog, field, form, toast } from '../ui.js';

/** What the customer will receive. @param {any} notify answer of the server @param {any} customer */
function confirmationText(notify, customer) {
  const ways = [notify.whatsapp ? 'WhatsApp' : '', notify.email ? 'e-mail' : ''].filter(Boolean);
  return ways.length > 0 ? `${customerName(customer)} gets a confirmation with the tracking link by `
    + `${ways.join(' and ')}.`
    : `No confirmation is sent. ${notify.reason}`;
}

/** Search and choose an existing customer. */
function customerPicker() {
  /** @type {any} */
  let chosen = null;
  const results = h('div', { class: 'picker-results' });
  const search = field('Customer', {
    type: 'search', placeholder: 'Name, phone or e-mail', autocomplete: 'off',
    hint: 'Type a part of the name and choose from the list.',
  });
  const show = async () => {
    const q = search.value().trim();
    const { items } = await get(withQuery('customers', { q, limit: 4 }));
    if (q !== search.value().trim() || chosen) return;
    const usable = items.filter((/** @type {any} */ customer) => !customer.anonymized_at);
    fill(results, usable.length === 0 ? h('p', { class: 'muted' }, 'Nobody found. Choose “New customer” above.')
      : usable.map((/** @type {any} */ customer) => h('button', {
        type: 'button', class: 'picker-item',
        on: { click: () => {
          chosen = customer;
          search.input.value = customerName(customer);
          search.setError('');
          fill(results, h('p', { class: 'picked' }, [phone(customer.phone),
            customer.email].filter(Boolean).join(' · ')));
        } },
      }, h('span', {}, customerName(customer)),
      h('span', { class: 'muted' }, [phone(customer.phone), customer.email].filter(Boolean).join(' · ')))));
  };
  const showSoon = debounce(() => void show().catch(() => {}), 250);
  search.input.addEventListener('input', () => {
    chosen = null;
    showSoon();
  });
  void show().catch(() => {});
  return { field: search, el: h('div', {}, search.el, results), get id() { return chosen?.id ?? null; } };
}

/**
 * @param {{ customer?: any, interest?: any, notify?: any, onDone: (order: any) => void }} options
 *   without `customer` the dialog asks for one
 */
export function orderDialog({ customer, interest, notify, onDone }) {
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

  const picker = customer ? null : customerPicker();
  const person = {
    name: field('Name', { autocomplete: 'off', maxlength: 120 }),
    phone: field('Phone', { type: 'tel', autocomplete: 'off', placeholder: '+1 555 010 0200' }),
    email: field('E-mail', { type: 'email', autocomplete: 'off' }),
    waOptIn: field('Has agreed to receive WhatsApp messages', { type: 'checkbox' }),
  };
  let isNew = false;
  const existing = h('div', {}, picker?.el);
  const fresh = h('div', { class: 'form', hidden: true }, Object.values(person).map((item) => item.el));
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
        answer = await post('orders', { ...body, ...whom });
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
  customer && notify ? h('p', { class: 'muted' }, confirmationText(notify, customer)) : null));
}
