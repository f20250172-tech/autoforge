// @ts-check
/** Customers: search, contact details, everything that happened with one person, export and deletion. */
import { api, ApiError, download, get, withQuery } from '../api.js';
import { h, icon } from '../dom.js';
import { customerName, date, dateTime, LABELS, money, phone, plural, shortTime } from '../format.js';
import { recordList } from '../list.js';
import { busy, button, card, confirmDialog, dialog, empty, field, form, notice, pill, toast } from '../ui.js';
import { customerPicker, markedAddresses, orderDialog, originOf } from './order-dialog.js';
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
      { name: 'WhatsApp', cell: (customer) => (customer.wa_opt_out_at ? pill('cancelled', 'Stopped')
        : customer.wa_opt_in ? pill('ready', 'Agreed') : pill('received', customer.request_consent ? 'For a request'
          : 'Not agreed')) },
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

/**
 * Requests on other records carry an address that was corrected. Nothing was stored yet.
 * @param {unknown} err @returns {Promise<string[] | false>} the requests that follow: those that are shown, or none
 */
function askFollow(err) {
  if (!(err instanceof ApiError) || err.code !== 'requests_elsewhere') throw err;
  return new Promise((resolve, reject) => {
    dialog('Change these requests, too?', (close) => {
      /** @param {string[] | false} answer */
      const decide = (answer) => () => {
        resolve(answer);
        close();
      };
      return h('div', { class: 'form' }, h('div', { class: 'prose' }, h('p', {}, err.message),
        h('ul', {}, err.details.requests.map((/** @type {any} */ one) => h('li', {},
          `${one.type === 'order' ? `Order ${one.code}` : 'Lead'}${one.title ? `, ${one.title}` : ''} – customer `
            + `#${one.customer_id}${one.customer_name ? ` ${one.customer_name}` : ''}`))),
        h('p', {}, 'Messages about them go to the address they carry. Leave them as they are when they are somebody '
          + 'else’s.')),
      h('div', { class: 'form-actions' }, button('Change them, too', { kind: 'primary', onClick: decide(
          err.details.requests.map((/** @type {any} */ one) => one.key)) }),
        button('Leave them as they are', { onClick: decide(false) })));
      // Closed without an answer: nothing is saved. After an answer this has no effect.
    }, { onClose: () => reject(new DOMException('cancelled', 'AbortError')) });
  });
}

/** Save a change, and ask when requests of other records could follow it; again when others came while the owner looked.
 * @param {(more: { follow?: string[] | false }) => Promise<any>} send @param {{ follow?: string[] | false }} [answer]
 * @returns {Promise<void>} */
async function sendWithQuestion(send, answer = {}) {
  try {
    await send(answer);
  } catch (err) {
    const follow = await askFollow(err);
    await sendWithQuestion(send, { follow });
  }
}

/** What the person said about WhatsApp messages. A "stop" ends only with a click that says so.
 * @param {any} data @param {() => Promise<void>} reload */
function whatsappWord({ customer, stops }, reload) {
  /** @param {Record<string, boolean>} body @param {string} done */
  const save = async (body, done) => {
    await api('PATCH', `customers/${customer.id}`, { body });
    toast(done);
    await reload();
  };
  if (stops.length > 0) {
    const start = () => confirmDialog({
      title: 'Switch WhatsApp messages on again?',
      text: h('p', {}, `${customerName(customer)} asked to stop. Do this only when the person has told you that they want `
        + 'messages again. They can also send “start” to your WhatsApp number themselves.'),
      confirm: 'Switch on again',
      action: () => save({ waOptIn: true, clearStop: true }, 'WhatsApp messages are switched on again.'),
    });
    return notice('warning',
      stops.map((/** @type {any} */ one) => h('p', {}, `Asked to stop WhatsApp messages on ${dateTime(one.at)}`
        + `${one.phone && one.phone !== customer.phone ? ` (${phone(one.phone)})` : ''}. Nothing is sent there, also `
        + 'nothing about orders, whatever somebody types into the form.')),
      h('div', { class: 'form-actions' }, button('Switch on again', { small: true, onClick: start })));
  }
  if (!customer.phone && !customer.wa_user_id) return null;
  return h('div', { class: 'form-actions' }, button('The person asked to stop WhatsApp messages', {
    small: true, kind: 'quiet', onClick: (b) => void busy(b, () => save({ waStop: true }, 'Nothing more is sent there.')),
  }));
}

/** @param {any} data as `customers/:id` answers @param {() => Promise<void>} reload */
function customerForm({ customer, addresses, stops }, reload) {
  /** @param {string} kind */
  const origin = (kind) => {
    const address = addresses.find((/** @type {any} */ one) => one.kind === kind);
    const text = address ? originOf(address) : '';
    return text && `${text[0].toUpperCase()}${text.slice(1)}.`;
  };
  const fields = {
    name: field('Name', { value: customer.name, maxlength: 120, autocomplete: 'off' }),
    phone: field('Phone', {
      type: 'tel', value: phone(customer.phone), autocomplete: 'off', hint: 'With country code, such as +1 555 '
        + `010 0200.${origin('phone') ? ` ${origin('phone')}` : ''}`,
    }),
    email: field('E-mail', { type: 'email', value: customer.email, autocomplete: 'off',
      hint: origin('email') || null }),
    // While there is a "stop", the notice above the form is the only way.
    ...(stops.length > 0 ? {} : { waOptIn: field('Has agreed to receive WhatsApp messages', {
      type: 'checkbox', value: customer.wa_opt_in === 1,
      hint: customer.wa_opt_in_at ? `Since ${dateTime(customer.wa_opt_in_at)}.`
        : 'Tick this only when the person has really agreed. Consent given in the form counts for that request only.',
    }) }),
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
      if (Object.keys(body).length > 0) {
        await sendWithQuestion((more) => api('PATCH', `customers/${customer.id}`, { body: { ...body, ...more } }));
      }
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
      h('p', {}, 'Each number keeps what its owner said about WhatsApp messages: “stop” or yes.'),
      h('p', {}, 'This cannot be undone.'),
    ],
    confirm: 'Merge the two customers',
    danger: true,
    async action() {
      await sendWithQuestion((more) => api('POST', `customers/${from.id}/merge`, { body: { into: into.id, ...more } }));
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
        const { customer, addresses } = await get(`customers/${picker.id}`);
        close();
        mergeDialog({ ...customer, addresses }, into, reload);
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

/** Why two records are possibly one person, and since when. @param {any} link */
function whyLinked({ how, source, times, created_at: at, last_at: last }) {
  const what = source === 'whatsapp' ? 'WhatsApp message' : source === 'web_chat' ? 'chat' : 'form';
  const text = how === 'owner' ? 'You entered addresses of both together'
    : how === 'both' ? `One ${what} named addresses of both`
      : `One ${what} named an address of the older record together with a new one`;
  return `${text}, ${date(at)}${times > 1 ? `; again on ${plural(times - 1, 'other day')}, last on ${date(last)}` : ''}.`;
}

/** For the owner when forms go on naming addresses of this and other customers. @param {{ unlisted: number }} count */
const unlistedText = ({ unlisted }) => (unlisted === 0 ? null : h('p', { class: 'muted' },
  `${plural(unlisted, 'more message')} named an address of this customer together with one of another customer. These `
    + 'pairs are not listed; search for the address to find all records with it.'));

/**
 * Delete personal data. Records that are possibly the same person are named, because the owner would miss them; what
 * happens to each is a decision only the owner can take.
 * @param {any} data as `customers/:id` answers @param {() => Promise<void>} reload
 */
function deleteDialog({ customer, linked, linkCount }, reload) {
  const others = linkCount.total - linked.length;
  dialog('Delete personal data?', (close) => {
    const choices = linked.map((/** @type {any} */ other) => ({ other, field: field(`#${other.id} ${customerName(other)}`, {
      type: 'select', options: LINKED, value: '', hint: `${markedAddresses(other)}. ${whyLinked(other.link)}`,
    }) }));
    const rest = others > 0 ? field(`All ${plural(others, 'other record')}`, {
      type: 'select', value: '', options: LINKED.map(([key, text]) => [key, text.replace('The same person: delete '
        + 'this record', 'The same person: delete these records').replace('from it', 'from them')
        .replace('keep it exactly as it is', 'keep them exactly as they are')]),
      hint: 'Those that are most likely the same person are listed above. Search for an address of this customer to see '
        + 'all.',
    }) : null;
    const selects = [...choices.map((/** @type {any} */ choice) => choice.field), ...(rest ? [rest] : [])];
    const word = field('Type DELETE to confirm', { autocomplete: 'off', autocapitalize: 'off' });
    /** @param {string} choice */
    const chosen = (choice) => choices.filter((/** @type {any} */ c) => c.field.value() === choice)
      .map((/** @type {any} */ c) => c.other.id).join(',');
    return form({}, {
      submit: 'Delete personal data',
      kind: 'danger',
      extra: button('Cancel', { onClick: close }),
      async onSubmit() {
        word.setError(word.value().trim().toUpperCase() === 'DELETE' ? '' : 'Type the word DELETE.');
        for (const select of selects) select.setError(select.value() ? '' : 'Choose what happens to it.');
        const wrong = [...selects, word]
          .find((item) => item.input.getAttribute('aria-invalid') === 'true');
        if (wrong) {
          wrong.input.focus();
          return;
        }
        await api('DELETE', withQuery(`customers/${customer.id}`, {
          together: chosen('together'), keep: chosen('keep'), strip: chosen('strip'),
          rest: rest?.value(), total: linkCount.total,
        }));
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
    unlistedText(linkCount), selects.map((select) => select.el), word.el);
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
      const { linkCount } = data;
      const linked = gone ? [] : data.linked;
      const more = linkCount.total - linked.length;
      const self = { ...customer, addresses: data.addresses };
      return {
        title: customerName(customer),
        subtitle: `Customer #${id} · since ${dateTime(customer.created_at)}`,
        actions: gone ? null : button('New order', { icon: 'plus', kind: 'primary', onClick: () => orderDialog({
          customer, known: data,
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
          gone ? null : card('Contact details', {}, whatsappWord(data, reload), customerForm(data, reload)),
          linked.length === 0 ? null : card('Possibly the same person', {}, h('ul', { class: 'side-links' },
            linked.map((/** @type {any} */ other) => h('li', {},
              h('a', { href: `#/customers/${other.id}` }, `#${other.id} ${customerName(other)}`),
              h('span', { class: 'muted' }, markedAddresses(other)),
              h('span', { class: 'muted' }, whyLinked(other.link)),
              button('Merge into this customer', { small: true, onClick: () => mergeDialog(other, self, reload) })))),
          more > 0 ? h('p', { class: 'muted' }, `And ${plural(more, 'more record')}. Those with the same name, with `
            + 'orders or with a proved address come first; search for an address of this customer to see all.') : null,
          unlistedText(linkCount)),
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
                onClick: () => deleteDialog(data, reload) }))),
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
