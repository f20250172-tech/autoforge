// @ts-check
/** Orders: the list, and one order with its stages, history and messages to the customer. */
import { api, download, get, post } from '../api.js';
import { h, icon } from '../dom.js';
import { customerName, date, dateInput, dateTime, LABELS, money, phone, shortTime } from '../format.js';
import { recordList } from '../list.js';
import {
  busy, button, card, confirmDialog, copyButton, facts, field, form, pill, showErrors, toast,
} from '../ui.js';
import { contactFacts } from './leads.js';
import { orderDialog } from './order-dialog.js';
import { detailPage, recordName } from './record.js';

const CANCELLED = 'cancelled';

/** @param {any} order @param {any} site */
function stagePill(order, site) {
  const last = order.stage_index === site.stages.length - 1;
  return pill(order.status === CANCELLED ? CANCELLED : last ? 'converted' : 'open', order.status_label);
}

/** @param {import('../../admin.js').ViewContext} ctx */
function orderList({ signal, overview }) {
  const { site } = overview;
  const list = recordList({
    path: 'orders',
    label: 'Orders',
    signal,
    search: 'Search code, title or customer',
    filters: [{ name: 'status', label: 'Stage', options: [
      ...site.stages.map((/** @type {any} */ stage) => /** @type {[string, string]} */ ([stage.key, stage.label])),
      [CANCELLED, 'Cancelled'],
    ] }],
    refreshOn: (type) => type.startsWith('order.'),
    empty: { title: 'No orders yet', text: 'Orders come from the form on your website, from leads you convert, or from '
      + '“New order” when somebody calls.' },
    columns: [
      { name: 'Order', class: 'cell-main', cell: (order) => [
        h('a', { href: `#/orders/${order.id}`, class: 'row-link' }, order.title),
        h('span', { class: 'cell-sub code' }, order.code),
      ] },
      { name: 'Customer', cell: (order) => recordName(order) },
      { name: 'Stage', cell: (order) => stagePill(order, site) },
      { name: 'Amount', class: 'cell-number', cell: (order) => money(order.amount, order.currency) || '–' },
      { name: 'Created', class: 'cell-time', cell: (order) => (
        h('time', { title: dateTime(order.created_at) }, shortTime(order.created_at))) },
    ],
  });
  return h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', { tabindex: '-1' }, 'Orders'), h('div', { class: 'page-actions' },
      button('Export CSV', { icon: 'download', onClick: (b) => void busy(b, () => download('export/orders.csv')) }),
      button('New order', { icon: 'plus', kind: 'primary', onClick: () => orderDialog({
        onDone: (order) => {
          location.hash = `#/orders/${order.id}`;
        },
      }) }))),
    list.el);
}

/** @param {any} data */
function stepper({ order, stages }) {
  if (order.status === CANCELLED) {
    return h('p', { class: 'cancelled' }, 'This order is cancelled. Moving it to a stage opens it again.');
  }
  return h('ol', { class: 'stepper' }, stages.map((/** @type {any} */ stage, /** @type {number} */ index) => {
    const state = index < order.stage_index ? 'done' : index === order.stage_index ? 'current' : 'next';
    return h('li', { class: `step-${state}`, 'aria-current': state === 'current' ? 'step' : null },
      h('span', { class: 'step-mark' }, state === 'done' ? icon('check') : index + 1),
      h('span', { class: 'step-name' }, stage.label, state === 'done'
        ? h('span', { class: 'visually-hidden' }, ' (done)') : null),
      h('time', {}, stage.reachedAt ? shortTime(stage.reachedAt) : ''));
  }));
}

/** @param {any} data @param {() => Promise<void>} reload */
function stageForm({ order, stages, customer, notify }, reload) {
  const next = stages[order.stage_index + 1] ?? stages[order.stage_index] ?? stages[0];
  const status = field('Move to stage', {
    type: 'select', value: next.key,
    options: [...stages.map((/** @type {any} */ stage) => [stage.key, stage.key === order.status
      ? `${stage.label} (now)` : stage.label]), [CANCELLED, order.status === CANCELLED ? 'Cancelled '
        + '(now)' : 'Cancelled']],
  });
  const note = field('Note for the customer (optional)', {
    type: 'textarea', rows: 2, maxlength: 1000, hint: 'Shown on the tracking page and part of the message.',
  });
  const ways = [notify.whatsapp ? 'WhatsApp' : '', notify.email ? 'e-mail' : ''].filter(Boolean);
  const possible = ways.length > 0;
  const tell = field(possible ? `Notify the customer on ${ways.join(' and by ')}` : 'Notify the customer on WhatsApp', {
    type: 'checkbox', value: possible, disabled: !possible,
    hint: notify.whatsapp ? null : possible ? `Not on WhatsApp: ${notify.reason}` : notify.reason,
  });
  const fields = { status, note, notifyCustomer: tell };
  const send = async () => {
    const answer = await post(`orders/${order.id}/status`, {
      status: status.value(), note: note.value(), notifyCustomer: possible && tell.value(),
    });
    toast(`Now “${answer.order.status_label}”.${possible && tell.value() ? ` ${customerName(customer)} is being told.`
      : ''}`);
    note.input.value = '';
    await reload();
  };
  return form(fields, {
    submit: 'Update order',
    async onSubmit() {
      if (status.value() !== CANCELLED || order.status === CANCELLED) {
        await send();
        return;
      }
      confirmDialog({
        title: 'Cancel this order?',
        text: [h('p', {}, `Order ${order.code} is marked as cancelled on the tracking page.`,
          possible && tell.value() ? ` ${customerName(customer)} gets a message about it.` : '')],
        confirm: 'Cancel the order',
        danger: true,
        action: () => send().catch((err) => {
          showErrors(fields, err);
        }),
      });
    },
  });
}

/** Where messages about this order go, and the way to widen it.
 * @param {any} data @param {() => Promise<void>} reload */
function updatesCard({ order, customer, notify }, reload) {
  const all = [phone(customer.phone) || (customer.wa_user_id ? 'the customer’s WhatsApp account' : ''), customer.email]
    .filter(Boolean);
  // Nothing to release when the order came with everything that is on the record.
  const isNarrower = order.contact_bound === 1 && !customer.anonymized_at
    && ((customer.phone === null ? customer.wa_user_id !== order.contact_wa_user_id && customer.wa_user_id !== null
      : customer.phone !== order.contact_phone)
      || (customer.email !== null && customer.email !== order.contact_email));
  const release = () => confirmDialog({
    title: 'Use all addresses on the customer’s record?',
    text: [
      h('p', {}, 'Updates for this order may then go to: ', h('strong', {}, all.join(', ')), '.'),
      h('p', {}, 'Do this only when you know that all of them belong to the person who ordered: anybody can type '
        + 'somebody else’s address into the form. You cannot take it back.'),
    ],
    confirm: 'Use all addresses',
    async action() {
      await api('PATCH', `orders/${order.id}`, { body: { contactBound: false } });
      toast('Saved. Updates now use all addresses of the customer.');
      await reload();
    },
  });
  return card('Updates for this order', {},
    facts([
      ['WhatsApp', notify.whatsapp ? phone(notify.whatsappTo) || 'The account the customer wrote from'
        : `No. ${notify.reason}`],
      ['E-mail', notify.email ? notify.emailTo : `No. ${notify.emailReason}`],
    ]),
    isNarrower ? [
      h('p', { class: 'muted' }, 'Updates go only to addresses that came with this order. The customer’s record holds '
        + 'others, too.'),
      h('div', { class: 'form-actions' }, button('Use all addresses on the customer’s record', {
        small: true, onClick: release,
      })),
    ] : null);
}

/** @param {any} data @param {() => Promise<void>} reload */
function orderForm({ order }, reload) {
  const fields = {
    title: field('Title', { value: order.title, maxlength: 200, required: true, hint: 'Shown on the tracking page.' }),
    details: field('Details', {
      type: 'textarea', rows: 4, value: order.details, maxlength: 4000, hint: 'Only you see this.',
    }),
    amount: field(`Amount (${order.currency})`, {
      type: 'number', min: 0, step: 'any', inputmode: 'decimal', value: order.amount,
    }),
    eta: field('Expected date', { type: 'date', value: dateInput.from(order.eta), hint: 'Shown on the tracking '
      + 'page.' }),
  };
  return form(fields, {
    submit: 'Save details',
    async onSubmit() {
      const { title, details, amount, eta } = fields;
      if (amount.input.validity.badInput) {
        amount.setError('Enter a number, such as 450 or 99.50.');
        amount.input.focus();
        return;
      }
      await api('PATCH', `orders/${order.id}`, { body: {
        title: title.value(), details: details.value(),
        amount: amount.value() === '' ? null : Number(amount.value()),
        // An unchanged date keeps the exact time it was stored with.
        ...(eta.value() === dateInput.from(order.eta) ? {} : { eta: dateInput.to(eta.value()) }),
      } });
      toast('Saved.');
      await reload();
    },
  }, fields.title.el, fields.details.el, h('div', { class: 'form-row' }, fields.amount.el, fields.eta.el));
}

/** @param {number} id @param {import('../../admin.js').ViewContext} ctx */
function orderDetail(id, { signal, overview }) {
  return detailPage({
    back: { href: '#/orders', label: 'All orders' },
    missing: 'This order does not exist.',
    signal,
    load: () => get(`orders/${id}`, { signal }),
    refreshOn: (type, data) => type === 'order.status' && data.orderId === id,
    draw(data, reload) {
      const { order, customer, events, trackingUrl } = data;
      return {
        title: order.title,
        subtitle: [h('span', { class: 'code' }, order.code), ' ', stagePill(order, overview.site),
          [money(order.amount, order.currency), order.eta && `expected ${date(order.eta)}`].filter(Boolean)
            .map((part) => ` · ${part}`)],
        main: [
          card('Progress', {}, stepper(data), customer?.anonymized_at && order.status === CANCELLED ? null
            : stageForm(data, reload)),
          card('History', {}, h('ol', { class: 'history' }, [...events].reverse().map((event) => h('li', {},
            h('p', {}, h('strong', {}, event.status_label), ` ${LABELS.actor[event.created_by]}`,
              event.is_public ? null : ' · not visible to the customer'),
            event.note ? h('p', { class: 'history-note' }, event.note) : null,
            h('time', {}, dateTime(event.created_at)))))),
        ],
        side: [
          card('Tracking link', {}, h('p', { class: 'muted' }, 'The customer can follow the order here.'),
            h('p', { class: 'link-box' }, trackingUrl),
            h('div', { class: 'form-actions' }, copyButton(trackingUrl, 'Copy link'),
              h('a', { class: 'button button-quiet button-small', href: trackingUrl, target: '_blank',
                rel: 'noopener' },
                icon('external'), 'Open'))),
          updatesCard(data, reload),
          card('Customer', {}, h('p', {}, h('a', { href: `#/customers/${customer.id}` }, customerName(customer))),
            contactFacts(customer),
            order.interest_id ? h('p', {}, h('a', { href: `#/leads/${order.interest_id}` }, 'The lead of this order'))
              : null),
          card('Order details', {}, orderForm(data, reload), facts([['Created', dateTime(order.created_at)]])),
        ],
      };
    },
  });
}

/** @param {import('../../admin.js').ViewContext} ctx @returns {import('../../admin.js').View} */
export function ordersView(ctx) {
  return ctx.id === null ? { title: 'Orders', el: orderList(ctx) }
    : { title: `Order #${ctx.id}`, el: orderDetail(ctx.id, ctx) };
}
