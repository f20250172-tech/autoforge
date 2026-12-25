// @ts-check
/** Customers: search, contact details, everything that happened with one person, export and deletion. */
import { api, download, get } from '../api.js';
import { h, icon } from '../dom.js';
import { customerName, dateTime, LABELS, money, phone, plural, shortTime } from '../format.js';
import { recordList } from '../list.js';
import { busy, button, card, confirmDialog, empty, field, form, notice, pill, toast } from '../ui.js';
import { orderDialog } from './order-dialog.js';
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

/** @param {any} customer @param {() => Promise<void>} reload */
function customerForm(customer, reload) {
  const fields = {
    name: field('Name', { value: customer.name, maxlength: 120, autocomplete: 'off' }),
    phone: field('Phone', {
      type: 'tel', value: phone(customer.phone), autocomplete: 'off', hint: 'With country code, such as +1 555 '
        + '010 0200.',
    }),
    email: field('E-mail', { type: 'email', value: customer.email, autocomplete: 'off' }),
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
      const remove = () => confirmDialog({
        title: 'Delete personal data?',
        text: [h('p', {}, `Name, phone, e-mail and notes of ${customerName(customer)} are removed for good, earlier `
          + 'ones, too, and also from old messages. Orders stay, without the person.'),
        h('p', {}, 'This cannot be undone.')],
        confirm: 'Delete personal data',
        danger: true,
        typed: 'DELETE',
        async action() {
          await api('DELETE', `customers/${id}`);
          toast('The personal data was deleted.');
          await reload();
        },
      });
      return {
        title: customerName(customer),
        subtitle: `Customer #${id} · since ${dateTime(customer.created_at)}`,
        actions: gone ? null : button('New order', { icon: 'plus', kind: 'primary', onClick: () => orderDialog({
          customer, notify: data.notify,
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
          gone ? null : card('Contact details', {}, customerForm(customer, reload)),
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
              gone ? null : button('Delete personal data', { kind: 'danger', small: true, onClick: remove }))),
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
