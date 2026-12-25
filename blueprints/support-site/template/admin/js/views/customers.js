// @ts-check
/** Customers: search, contact details, everything that happened with one person, export and deletion. */
import { api, download, get, withQuery } from '../api.js';
import { h, icon } from '../dom.js';
import { customerName, dateTime, LABELS, money, phone, plural, shortTime } from '../format.js';
import { recordList } from '../list.js';
import { busy, button, card, confirmDialog, dialog, empty, field, form, notice, pill, toast } from '../ui.js';
import { customerPicker, markedAddresses, orderDialog } from './order-dialog.js';
import { detailPage } from './record.js';

/** @param {AbortSignal} signal */
function customerList(signal) {
  const list = recordList({
    path: 'customers',
    label: 'Customers',
    signal,
    search: 'Search name, phone or e-mail',
    refreshOn: (type) => type === 'interest.created' || type === 'order.created' || type === 'wa.inbound',
    empty: { title: 'No customers yet', text: 'Everybody who leaves a phone number or an e-mail address is listed '
      + 'here.' },
    columns: [
      { name: 'Name', class: 'cell-main', cell: (customer) => (
        h('a', { href: `#/customers/${customer.id}`, class: 'row-link' }, customerName(customer))) },
      { name: 'Phone', cell: (customer) => phone(customer.phone) || '–' },
      { name: 'E-mail', class: 'cell-break', cell: (customer) => customer.email ?? '–' },
      { name: 'WhatsApp', cell: (customer) => (customer.wa_opt_in ? pill('ready', 'Agreed')
        : pill('received', 'Not agreed')) },
      { name: 'Since', class: 'cell-time', cell: (customer) => (
        h('time', { title: dateTime(customer.created_at) }, shortTime(customer.created_at))) },
    ],
  });
  return h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', { tabindex: '-1' }, 'Customers'),
      button('Export CSV', { icon: 'download', onClick: (b) => void busy(b, () => download('export/customers.csv')) })),
    list.el);
}

const TIMELINE = /** @type {Record<string, { icon: string, href?: (id: number) => string }>} */ ({
  page_view: { icon: 'web' },
  message: { icon: 'inbox', href: (id) => `#/inbox/${id}` },
  interest: { icon: 'leads', href: (id) => `#/leads/${id}` },
  order: { icon: 'orders', href: (id) => `#/orders/${id}` },
  order_event: { icon: 'orders', href: (id) => `#/orders/${id}` },
  whatsapp: { icon: 'whatsapp' },
});

/** @param {any[]} entries */
function timeline(entries) {
  if (entries.length === 0) return empty('Nothing recorded yet');
  /** @type {any[][]} */
  const groups = [];
  // Ten pages in a row say little; they are folded into one line.
  for (const entry of entries) {
    const last = groups.at(-1);
    if (entry.type === 'page_view' && last?.[0].type === 'page_view') last.push(entry);
    else groups.push([entry]);
  }
  return h('ol', { class: 'timeline' }, groups.map((group) => {
    const [entry] = group;
    const { icon: name, href } = TIMELINE[entry.type];
    const title = group.length > 1 ? `Viewed ${plural(group.length, 'page')}` : entry.title;
    const detail = group.length > 1 ? [...new Set(group.map((view) => view.title.replace(/^Viewed /, '')))].join(', ')
      : entry.detail;
    return h('li', {}, h('span', { class: 'timeline-icon' }, icon(name)), h('div', {},
      h('p', { class: 'timeline-title' }, href ? h('a', { href: href(entry.ref.id) }, title) : title,
        h('time', { title: dateTime(entry.at) }, shortTime(entry.at))),
      detail ? h('p', { class: 'timeline-detail' }, detail) : null));
  }));
}

/** @param {any} customer @param {string[]} unconfirmed addresses that only a visitor typed
 * @param {() => Promise<void>} reload */
function customerForm(customer, unconfirmed, reload) {
  const mark = 'Typed by a visitor, never confirmed.';
  const fields = {
    name: field('Name', { value: customer.name, maxlength: 120, autocomplete: 'off' }),
    phone: field('Phone', {
      type: 'tel', value: phone(customer.phone), autocomplete: 'off', hint: 'With country code, such as +1 555 '
        + `010 0200.${unconfirmed.includes('phone') ? ` ${mark}` : ''}`,
    }),
    email: field('E-mail', { type: 'email', value: customer.email, autocomplete: 'off',
      hint: unconfirmed.includes('email') ? mark : null }),
    waOptIn: field('Has agreed to receive WhatsApp messages', {
      type: 'checkbox', value: customer.wa_opt_in === 1,
      hint: customer.wa_opt_in_at ? `Since ${dateTime(customer.wa_opt_in_at)}.`
        : customer.wa_opt_out_at ? `Asked to stop on ${dateTime(customer.wa_opt_out_at)}. Tick this only when the `
          + 'person has agreed again; writing “start” on WhatsApp does the same.'
          : 'Tick this only when the person has really agreed.',
    }),
    notes: field('Notes', { type: 'textarea', rows: 4, value: customer.notes, maxlength: 4000, hint: 'Only you '
      + 'see this.' }),
  };
  return form(fields, {
    submit: 'Save',
    async onSubmit() {
      /** @type {Record<string, any>} */
      const before = {
        name: customer.name, phone: phone(customer.phone), email: customer.email ?? '',
          waOptIn: customer.wa_opt_in === 1,
        notes: customer.notes,
      };
      // Only what was changed, so an old value that today's rules refuse does not block the rest.
      const body = Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, item.value()])
        .filter(([key, value]) => value !== before[/** @type {string} */ (key)]));
      if (Object.keys(body).length > 0) await api('PATCH', `customers/${customer.id}`, { body });
      toast('Saved.');
      await reload();
    },
  });
}

/** Two records become one. @param {any} from disappears @param {any} into as `customers/:id` answers
 * @param {() => Promise<void>} reload */
function mergeDialog(from, into, reload) {
  confirmDialog({
    title: 'Are these the same person?',
    text: [
      h('p', {}, h('strong', {}, `#${into.id} ${customerName(into)}`), `: ${markedAddresses(into) || 'no address'}`),
      h('p', {}, h('strong', {}, `#${from.id} ${customerName(from)}`), `: ${markedAddresses(from) || 'no address'}`),
      h('p', {}, `Chats, leads, orders and addresses of #${from.id} move to #${into.id}, and #${from.id} disappears. Do `
        + 'this only when you know that both are one person: anybody can type somebody else’s address into the form.'),
      h('p', {}, 'This cannot be undone.'),
    ],
    confirm: 'Merge the two customers',
    danger: true,
    async action() {
      await api('POST', `customers/${from.id}/merge`, { body: { into: into.id } });
      toast('The two customers are one now.');
      await reload();
    },
  });
}

/** For records that no link connects. @param {any} into @param {() => Promise<void>} reload */
function chooseMerge(into, reload) {
  dialog('Merge with another customer', (close) => {
    const picker = customerPicker({ without: into.id });
    return form({ customerId: picker.field }, {
      submit: 'Continue',
      extra: button('Cancel', { onClick: close }),
      async onSubmit() {
        if (picker.id === null) {
          picker.field.setError('Choose a customer from the list.');
          return;
        }
        const { customer, unconfirmed } = await get(`customers/${picker.id}`);
        close();
        mergeDialog({ ...customer, unconfirmed }, into, reload);
      },
    }, picker.el);
  });
}

const LINKED = /** @type {[string, string][]} */ ([
  ['', 'Choose …'],
  ['together', 'The same person: delete this record as well'],
  ['strip', 'Somebody else: remove the addresses of this customer from it'],
  ['keep', 'Somebody else: keep it exactly as it is'],
]);

/**
 * Delete personal data. Records that are possibly the same person are named, because the owner would miss them; what
 * happens to each is a decision only the owner can take.
 * @param {any} customer @param {any[]} linked @param {() => Promise<void>} reload
 */
function deleteDialog(customer, linked, reload) {
  dialog('Delete personal data?', (close) => {
    const choices = linked.map((other) => ({ other, field: field(`#${other.id} ${customerName(other)}`, {
      type: 'select', options: LINKED, value: '', hint: markedAddresses(other),
    }) }));
    const word = field('Type DELETE to confirm', { autocomplete: 'off', autocapitalize: 'off' });
    /** @param {string} choice */
    const chosen = (choice) => choices.filter((c) => c.field.value() === choice).map((c) => c.other.id).join(',');
    return form({}, {
      submit: 'Delete personal data',
      kind: 'danger',
      extra: button('Cancel', { onClick: close }),
      async onSubmit() {
        word.setError(word.value().trim().toUpperCase() === 'DELETE' ? '' : 'Type the word DELETE.');
        for (const choice of choices) choice.field.setError(choice.field.value() ? '' : 'Choose what happens to it.');
        const wrong = [...choices.map((choice) => choice.field), word]
          .find((item) => item.input.getAttribute('aria-invalid') === 'true');
        if (wrong) {
          wrong.input.focus();
          return;
        }
        const others = { together: chosen('together'), keep: chosen('keep') };
        await api('DELETE', withQuery(`customers/${customer.id}`, others));
        close();
        toast('The personal data was deleted.');
        await reload();
      },
    }, h('div', { class: 'prose' },
      h('p', {}, `Name, phone, e-mail and notes of ${customerName(customer)} are removed for good, earlier ones, too, `
        + 'and also from old messages. Orders stay, without the person.'),
      h('p', {}, 'This cannot be undone.'),
      choices.length > 0 ? h('p', {}, 'These records are possibly the same person, because somebody typed addresses of '
        + 'both together. When addresses are removed from a record, its orders send no more updates there.') : null),
    choices.map((choice) => choice.field.el), word.el);
  });
}

/** @param {number} id @param {AbortSignal} signal */
function customerDetail(id, signal) {
  return detailPage({
    back: { href: '#/customers', label: 'All customers' },
    missing: 'This customer does not exist.',
    signal,
    load: () => get(`customers/${id}`, { signal }),
    refreshOn: (type, data) => data?.customerId === id || type.startsWith('chat.'),
    draw(data, reload) {
      const { customer, interests, orders } = data;
      const gone = customer.anonymized_at !== null;
      const linked = gone ? [] : data.linked;
      const self = { ...customer, unconfirmed: data.unconfirmed };
      return {
        title: customerName(customer),
        subtitle: `Customer #${id} · since ${dateTime(customer.created_at)}`,
        actions: gone ? null : button('New order', { icon: 'plus', kind: 'primary', onClick: () => orderDialog({
          customer, notify: data.notify, unconfirmed: data.unconfirmed,
          onDone: (order) => {
            location.hash = `#/orders/${order.id}`;
          },
        }) }),
        main: [
          gone ? notice('info', h('p', {}, `The personal data was deleted on `
            + `${dateTime(customer.anonymized_at)}.`)) : null,
          card('Timeline', {}, timeline(data.timeline)),
        ],
        side: [
          gone ? null : card('Contact details', {}, customerForm(customer, data.unconfirmed, reload)),
          linked.length === 0 ? null : card('Possibly the same person', {}, h('ul', { class: 'side-links' },
            linked.map((/** @type {any} */ other) => h('li', {},
              h('a', { href: `#/customers/${other.id}` }, `#${other.id} ${customerName(other)}`),
              h('span', { class: 'muted' }, markedAddresses(other)),
              button('Merge into this customer', { small: true, onClick: () => mergeDialog(other, self, reload) }))))),
          interests.length + orders.length === 0 ? null : card('Leads and orders', {}, h('ul', { class: 'side-links' },
            orders.map((/** @type {any} */ order) => h('li', {}, h('a', { href: `#/orders/${order.id}` },
              `${order.code} ${order.title}`), h('span', { class: 'muted' }, [order.status_label,
              money(order.amount, order.currency)].filter(Boolean).join(', ')))),
            interests.map((/** @type {any} */ lead) => h('li', {}, h('a', { href: `#/leads/${lead.id}` },
              lead.offering_name || LABELS.kind[lead.kind]), h('span', { class: 'muted' },
              `Lead, ${LABELS.interest[lead.status].toLowerCase()}`))))),
          card('Privacy', {}, h('p', { class: 'muted' }, 'People may ask what you store about them, or to delete it.'),
            h('div', { class: 'form-actions' },
              button('Export data', { icon: 'download', small: true,
                onClick: (b) => void busy(b, () => download(`customers/${id}/export`)) }),
              gone ? null : button('Merge with another customer', { small: true,
                onClick: () => chooseMerge(self, reload) }),
              gone ? null : button('Delete personal data', { kind: 'danger', small: true,
                onClick: () => deleteDialog(customer, linked, reload) }))),
        ],
      };
    },
  });
}

/** @param {import('../../admin.js').ViewContext} ctx @returns {import('../../admin.js').View} */
export function customersView({ id, signal }) {
  return id === null ? { title: 'Customers', el: customerList(signal) }
    : { title: `Customer #${id}`, el: customerDetail(id, signal) };
}
