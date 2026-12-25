// @ts-check
/** Leads: everybody who asked for something, and what became of it. */
import { api, download, get } from '../api.js';
import { h } from '../dom.js';
import { count, customerName, dateTime, LABELS, phone, shortTime } from '../format.js';
import { recordList } from '../list.js';
import { busy, button, card, facts, field, form, pill, toast } from '../ui.js';
import { orderDialog } from './order-dialog.js';
import { detailPage, recordName } from './record.js';

/** @param {any} lead */
const contact = (lead) => phone(lead.customer_phone) || lead.customer_email || '';

/** The name typed with a request, when the customer's record has another one: a family may share an address.
 * @param {any} record @param {string} name on the customer's record */
export const requestedBy = (record, name) => (
  record.contact_name && record.contact_name !== name ? record.contact_name : '');

/** Who asked, and what they typed that the customer's record does not say. @param {any} record @param {any} customer */
export const requestFacts = (record, customer) => facts([
  ['Requested by', requestedBy(record, customer.name)],
  ['Phone given', record.contact_phone !== customer.phone && phone(record.contact_phone)],
  ['E-mail given', record.contact_email !== customer.email && record.contact_email],
]);

/** @param {AbortSignal} signal */
function leadList(signal) {
  const list = recordList({
    path: 'interests',
    label: 'Leads',
    signal,
    search: 'Search names, contacts and messages',
    filters: [{ name: 'status', label: 'Status', options: Object.entries(LABELS.interest) }],
    refreshOn: (type) => type === 'interest.created' || type === 'order.created',
    empty: {
      title: 'No leads yet',
      text: 'When somebody sends the form on your website or asks for a quote in the chat, it appears here.',
    },
    columns: [
      { name: 'From', class: 'cell-main', cell: (lead) => [
        h('a', { href: `#/leads/${lead.id}`, class: 'row-link' }, recordName(lead)),
        requestedBy(lead, lead.customer_name)
          ? h('span', { class: 'cell-sub' }, `Requested by ${lead.contact_name}`) : null,
        h('span', { class: 'cell-sub' }, contact(lead)),
      ] },
      { name: 'About', cell: (lead) => [
        h('span', {}, lead.offering_name || LABELS.kind[lead.kind]),
        h('span', { class: 'cell-sub cell-clip' }, lead.message),
      ] },
      { name: 'Status', cell: (lead) => pill(lead.status, LABELS.interest[lead.status]) },
      { name: 'Received', class: 'cell-time', cell: (lead) => (
        h('time', { title: dateTime(lead.created_at) }, shortTime(lead.created_at))) },
    ],
  });
  return h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', { tabindex: '-1' }, 'Leads'),
      button('Export CSV', { icon: 'download', onClick: (b) => void busy(b, () => download('export/interests.csv')) })),
    list.el);
}

/** @param {number} id @param {AbortSignal} signal */
function leadDetail(id, signal) {
  return detailPage({
    back: { href: '#/leads', label: 'All leads' },
    missing: 'This lead does not exist.',
    signal,
    load: () => get(`interests/${id}`, { signal }),
    refreshOn: (type, data) => type.startsWith('order.') && data !== null,
    draw(data, reload) {
      const { interest, customer } = data;
      const status = field('Status', {
        type: 'select', value: interest.status,
        // "Converted" follows from creating an order; choosing it by hand would promise an order that is not there.
        options: Object.entries(LABELS.interest)
          .filter(([key]) => key !== 'converted' || interest.status === 'converted'),
      });
      const note = field('Your note', {
        type: 'textarea', rows: 4, value: interest.note, maxlength: 4000, hint: 'Only you see this.',
      });
      const convert = button('Convert to order', {
        kind: 'primary',
        onClick: () => orderDialog({
          customer, interest, notify: data.notify,
          onDone: (order) => {
            location.hash = `#/orders/${order.id}`;
          },
        }),
      });
      return {
        title: customerName(customer),
        subtitle: [pill(interest.status, LABELS.interest[interest.status]),
          ` ${LABELS.kind[interest.kind]} · ${dateTime(interest.created_at)}`],
        actions: interest.order_id ? h('a', { class: 'button button-plain', href: `#/orders/${interest.order_id}` },
          `Open order ${interest.order_code}`) : customer?.anonymized_at ? null : convert,
        main: [
          card('Request', {}, facts([
            ['About', interest.offering_name], ['Quantity', interest.quantity && count(interest.quantity)],
            ['Came through', LABELS.source[interest.source_channel]],
          ]), interest.message ? h('blockquote', { class: 'quote' }, interest.message)
            : h('p', { class: 'muted' }, 'No message was written.')),
          card('Follow-up', {}, form({ status, note }, {
            submit: 'Save',
            async onSubmit() {
              await api('PATCH', `interests/${id}`, { body: { status: status.value(), note: note.value() } });
              toast('Saved.');
              await reload();
            },
          })),
        ],
        side: card('Contact', {}, requestFacts(interest, customer), contactFacts(customer),
          h('ul', { class: 'side-links' },
            h('li', {}, h('a', { href: `#/customers/${customer.id}` }, 'Customer and history')),
            interest.conversation_id ? h('li', {}, h('a', { href: `#/inbox/${interest.conversation_id}` },
              'Conversation')) : null)),
      };
    },
  });
}

/** Ways to reach a customer, as links. @param {any} customer */
export function contactFacts(customer) {
  return facts([
    ['Phone', customer.phone && h('a', { href: `tel:+${customer.phone}` }, phone(customer.phone))],
    ['E-mail', customer.email && h('a', { href: `mailto:${encodeURIComponent(customer.email)}` }, customer.email)],
    ['WhatsApp messages', customer.phone ? (customer.wa_opt_out_at
      ? `asked to stop on ${dateTime(customer.wa_opt_out_at)}` : customer.wa_opt_in ? 'agreed'
        : 'only about requests made with consent') : ''],
  ]);
}

/** @param {import('../../admin.js').ViewContext} ctx @returns {import('../../admin.js').View} */
export function leadsView({ id, signal }) {
  return id === null ? { title: 'Leads', el: leadList(signal) } : { title: `Lead #${id}`, el: leadDetail(id, signal) };
}
