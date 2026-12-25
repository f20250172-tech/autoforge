// @ts-check
/** Dialog for a new order: from a lead, for a known customer, or for somebody who called. */
import { ApiError, get, post, withQuery } from '../api.js';
import { debounce, fill, h } from '../dom.js';
import { customerName, date, dateInput, phone } from '../format.js';
import { button, clearErrors, dialog, field, form, notice, toast } from '../ui.js';

/** @type {Record<string, string>} */
const TYPED = {
  web_form: 'typed in the website form', web_chat: 'typed in the website chat', whatsapp: 'named in a WhatsApp message',
};

/** Where an address came from and when, in plain words. @param {any} address of `addresses` */
export function originOf({ kind, origin, at, used }) {
  const when = at ? ` on ${date(at)}` : '';
  const text = origin === 'owner' ? `entered by you${when}`
    : origin === 'whatsapp' && kind !== 'email' ? `wrote to you from this ${kind === 'phone' ? 'number' : 'account'}${when}`
      : `${TYPED[origin] ?? 'typed by a visitor'}${when}, never confirmed`;
  return `${text}${used && origin !== 'owner' ? '; you used it for an earlier order' : ''}`;
}

/** Addresses of a customer in one line, each with its origin. @param {any} customer with `addresses` */
export const markedAddresses = (customer) => (customer.addresses ?? []).map((/** @type {any} */ address) => (
  `${address.kind === 'phone' ? phone(address.value) : address.kind === 'email' ? address.value : 'A WhatsApp account'} `
    + `(${originOf(address)})`)).join(', ');

/** Where the confirmation of an order for an enquiry goes: to the addresses that came with it. @param {any} notify */
function confirmationText(notify) {
  const ways = [notify.whatsapp && `${phone(notify.whatsappTo) || 'the customer’s account'} by WhatsApp`,
    notify.email && `${notify.emailTo} by e-mail`].filter(Boolean);
  return ways.length > 0 ? `Confirmation goes to: ${ways.join(' and ')}, with the tracking link.`
    : `No confirmation is sent. ${notify.reason}`;
}

/**
 * The addresses of a known customer that this order may use. Whoever wrote from a number has proved that the number is
 * theirs, not that they are the person behind the e-mail address on the same record. So the owner sees where each one
 * came from and chooses; only what the owner entered or used before is chosen already.
 * @param {any} data as `customers/:id` answers
 */
function targets({ customer, notify, addresses, mixed, stops }) {
  const boxes = addresses.map((/** @type {any} */ address) => {
    const byMail = address.kind === 'email';
    const problem = byMail ? (notify.email ? '' : notify.emailReason)
      : stops.length > 0 ? 'this person asked to stop WhatsApp messages' : customer.wa_opt_in ? notify.reason : '';
    const text = byMail ? `${address.value} by e-mail` : `${phone(address.kind === 'phone' ? address.value : '')
      || 'The account the customer wrote from'} by WhatsApp`;
    const origin = originOf(address);
    return { address, box: field(`${text}${problem ? ` – not possible now: ${problem}` : ''}`, {
      type: 'checkbox', value: address.preselected, hint: `${origin[0].toUpperCase()}${origin.slice(1)}.`,
    }) };
  });
  const isWhatsapp = (/** @type {any} */ { address }) => address.kind !== 'email';
  const consent = boxes.some(isWhatsapp) && !customer.wa_opt_in && stops.length === 0
    ? field('Has agreed to get WhatsApp messages about this order', {
      type: 'checkbox', hint: 'Without this nothing is sent by WhatsApp. Tick it only when the person has said so.',
    }) : null;
  const nobody = boxes.length > 0 ? field('Send no messages about this order', { type: 'checkbox' }) : null;
  /** @param {string} kind */
  const isChosen = (kind) => boxes.some((/** @type {any} */ { address, box }) => address.kind === kind && box.value());
  const seen = h('p', { role: 'status' });
  const none = () => boxes.every((/** @type {any} */ { box }) => !box.value());
  for (const { box } of boxes) {
    box.input.addEventListener('change', () => {
      boxes[0].box.setError('');
      if (box.value() && nobody) nobody.input.checked = false;
    });
  }
  nobody?.input.addEventListener('change', () => {
    boxes[0].box.setError('');
    if (nobody.value()) for (const { box } of boxes) box.input.checked = false;
  });
  return {
    el: h('fieldset', { class: 'choices' }, h('legend', {}, 'Confirmation goes to:'), seen,
      mixed ? notice('warning', h('p', {}, h('strong', {}, 'These may be two people.'), ' Nobody has shown that the '
        + 'number and the e-mail address belong together: anybody can type somebody else’s address into the form. Ask '
        + 'the person you are talking to, and tick only what they confirm.')) : null,
      boxes.map((/** @type {any} */ { box }) => box.el), consent?.el, nobody?.el,
      boxes.length > 0 ? null : h('p', { class: 'muted' }, 'Nobody: this customer has no phone number and no e-mail '
        + 'address.')),
    /** Create order was pressed before the addresses were here. */
    justLoaded() {
      fill(seen, 'The addresses are here now. Check them, then choose “Create order” again.');
      boxes[0]?.box.input.focus();
    },
    /** Nothing is chosen for the owner, so forgetting to choose must not leave the customer without a message.
     * @returns {boolean} */
    check() {
      if (boxes.length === 0 || !none() || nobody?.value()) return true;
      boxes[0].box.setError('Tick where messages about this order go, or “Send no messages about this order”.');
      boxes[0].box.input.focus();
      return false;
    },
    value: () => ({
      sendTo: {
        phone: isChosen('phone') ? customer.phone : '', email: isChosen('email') ? customer.email : '',
        whatsappAccount: Boolean(customer.wa_user_id && (isChosen('phone') || isChosen('account'))),
      },
      waOptIn: Boolean(consent?.value()),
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
 * @param {{ customer?: any, interest?: any, notify?: any, known?: any, onDone: (order: any) => void }} options
 *   without `customer` the dialog asks for one; `known`: the answer of `customers/:id` for that customer
 */
export function orderDialog({ customer, interest, notify, known, onDone }) {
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

  /** Where the confirmation goes; null while the addresses of a customer are not on the screen.
   * @type {ReturnType<typeof targets> | null} */
  let sendTo = null;
  /** Ends when the addresses of the chosen customer are on the screen, or could not be loaded. */
  let loading = Promise.resolve();
  const panel = h('div', {});
  /** @param {any} data */
  const showTargets = (data) => {
    sendTo = data && targets(data);
    fill(panel, sendTo?.el);
  };
  if (customer && !interest) showTargets(known);
  const loadTargets = async (/** @type {number} */ id) => {
    showTargets(null);
    fill(panel, h('p', { class: 'muted', role: 'status' }, 'Loading the addresses of this customer …'));
    try {
      const data = await get(`customers/${id}`);
      if (picker?.id === id) showTargets(data);
    } catch (err) {
      if (picker?.id !== id) return;
      fill(panel, h('div', { role: 'alert' }, notice('warning', h('p', {}, 'The addresses of this customer could not be '
        + `loaded, so the order cannot be created yet. ${err instanceof ApiError ? err.message : ''}`),
      h('div', { class: 'form-actions' }, button('Try again', { small: true, onClick: () => {
        loading = loadTargets(id);
      } })))));
    }
  };
  /** Nobody can choose from what is not on the screen: the order waits until the owner has seen the addresses.
   * @returns {Promise<boolean>} whether they were there already */
  const hasTargets = async () => {
    if (sendTo) return true;
    await loading;
    /** @type {ReturnType<typeof targets> | null} */ (sendTo)?.justLoaded();
    return false;
  };
  const picker = customer ? null : customerPicker({
    nobody: 'Nobody found. Choose “New customer” above.',
    onChoose: (chosen) => {
      showTargets(null);
      if (chosen) loading = loadTargets(chosen.id);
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
        if (!isNew && (customer || picker?.id) && !(await hasTargets())) return;
        if (!isNew && sendTo && !sendTo.check()) return;
        const whom = customer ? { customerId: customer.id } : isNew ? { customer: {
          name: person.name.value(), phone: person.phone.value(), email: person.email.value(),
          waOptIn: person.waOptIn.value(),
        } } : { customerId: picker?.id };
        try {
          answer = await post('orders', {
            ...body, ...whom, ...(isNew && !customer ? { confirmCustomerId: confirmed } : sendTo?.value()),
          });
        } catch (err) {
          if (err instanceof ApiError && err.code === 'customer_exists') {
            ask(err, title.input.form);
            return;
          }
          if (err instanceof ApiError && ['contact_changed', 'choose_addresses'].includes(err.code)) {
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
