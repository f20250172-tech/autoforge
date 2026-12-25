// @ts-check
/** WhatsApp: connection, this month's use, the outbox and, in demo mode, the simulator. */
import { get, post } from '../api.js';
import { debounce, fill, h } from '../dom.js';
import { count, dateTime, LABELS, phone, shortTime } from '../format.js';
import { recordList } from '../list.js';
import { live } from '../live.js';
import {
  busy, button, card, confirmDialog, copyButton, externalLink, facts, field, form, notice, pill, report, toast,
} from '../ui.js';
import { createSimulator } from './simulator.js';

export const DRIVERS = Object.freeze(/** @type {Record<string, string>} */ ({
  mock: 'Demo mode', cloud: 'WhatsApp Business (Meta Cloud API)', baileys: 'Linked phone (unofficial)',
  callmebot: 'CallMeBot (alerts to you only)',
}));

/** @type {Record<string, string>} */
const STATES = {
  ready: 'Connected', connecting: 'Connecting', disconnected: 'Not connected', unconfigured: 'Not set up yet',
  error: 'Problem',
};

/** @param {any} status @returns {{ label: string, short: string }} */
export function connectionText({ driver, state, detail }) {
  if (driver === 'mock') return { label: 'Demo mode', short: 'Messages are only recorded here; nothing is sent.' };
  return { label: STATES[state] ?? state, short: detail || DRIVERS[driver] };
}

/** What to do now, in plain words. @param {any} status */
function guidance({ driver, state }) {
  if (driver === 'mock') {
    return ['Nothing leaves this computer. Try the whole flow with the simulator below. When you are ready, ',
      h('a', { href: '#/settings' }, 'choose a real connection in the settings'), '.'];
  }
  if (state === 'ready') {
    return driver === 'callmebot' ? ['Alerts to you are sent. CallMeBot cannot write to customers and cannot receive '
      + 'messages.'] : ['Messages are sent and received. Nothing to do.'];
  }
  if (state === 'connecting') return ['This usually takes a few seconds. Messages wait until the connection is ready.'];
  if (state === 'unconfigured') {
    return driver === 'baileys' ? ['Something is missing on the computer that runs the site; see the message above.']
      : ['Some access data is missing. ', h('a', { href: '#/settings' }, 'Complete it in the settings'),
        '; the setup guide docs/WHATSAPP.md in the site’s folder explains where to find it.'];
  }
  if (driver === 'baileys') {
    return state === 'error' ? ['Solve the problem named above, then press “Reconnect”.']
      : ['Link the phone with a pairing code, as described below. Waiting messages are sent afterwards.'];
  }
  return ['Check the access data in the ', h('a', { href: '#/settings' }, 'settings'), ', then press “Reconnect”. '
    + 'Waiting messages are tried again automatically.'];
}

/** @param {any} usage */
function usageCard({ freeForm, template, freeServiceMessages: allowance }) {
  const near = freeForm >= allowance * 0.8;
  return card('This month', {}, h('div', { class: 'usage' },
    h('p', {}, h('strong', {}, count(freeForm)), ` of ${count(allowance)} free messages used`),
    h('meter', { min: 0, max: allowance, high: allowance * 0.8, value: freeForm,
      'aria-label': `${freeForm} of ${allowance} free messages used` }),
    h('p', { class: 'muted' }, `${count(template)} template messages (always billed by Meta).`),
    near ? notice('warning', h('p', {}, freeForm >= allowance ? 'The free allowance is used up. Meta bills further '
      + 'messages.' : 'You are close to the free allowance. Meta bills messages beyond it.')) : null,
    h('p', { class: 'hint' }, 'The allowance applies to the official WhatsApp Business connection. Simulated '
      + 'messages do '
      + 'not count.')));
}

/** Linking a phone (driver baileys). @param {any} status @param {() => Promise<void>} reload */
function pairingCard({ state }, reload) {
  if (state === 'ready') {
    return card('Linked phone', {}, h('p', {}, 'The site is a linked device of your WhatsApp account.'),
      button('Unlink this site', { kind: 'danger', small: true, onClick: () => confirmDialog({
        title: 'Unlink the phone?', confirm: 'Unlink', danger: true,
        text: h('p', {}, 'The site can no longer send or receive messages until you link a phone again.'),
        async action() {
          await post('whatsapp/logout');
          toast('The phone was unlinked.');
          await reload();
        },
      }) }));
  }
  const result = h('div', { class: 'pair-result', role: 'status' });
  const number = field('Number of the WhatsApp account', {
    type: 'tel', placeholder: '+1 555 010 0200', required: true, hint: 'The number of the phone you want to link.',
  });
  return card('Link a phone', {},
    form({ phone: number }, {
      submit: 'Get pairing code',
      async onSubmit() {
        fill(result, h('p', {}, 'Asking WhatsApp for a code. This can take a minute …'));
        try {
          const { code } = await post('whatsapp/pair', { phone: number.value() });
          fill(result, h('p', {}, 'Your pairing code:'), h('p', { class: 'pair-code' }, code),
            h('ol', { class: 'plain-steps' }, h('li', {}, 'Open WhatsApp on that phone.'),
              h('li', {}, 'Go to Settings, then Linked devices, then Link a device.'),
              h('li', {}, 'Choose “Link with phone number instead” and enter the code.')));
        } catch (err) {
          fill(result);
          throw err;
        }
      },
    }), result,
    notice('warning', h('p', {}, 'This way is not offered by WhatsApp itself. Accounts that send many messages to '
      + 'strangers '
      + 'can be blocked. Use it only for a small number of real customers.')));
}

/** Address for Meta's notifications (driver cloud). @param {any} webhook */
const webhookCard = ({ url, signed }) => card('Receiving messages', {},
  h('p', { class: 'muted' }, 'Enter this address and your verify token as webhook in Meta’s app dashboard and '
    + 'subscribe to '
    + '“messages”.'),
  h('p', { class: 'link-box' }, url), h('div', { class: 'form-actions' }, copyButton(url, 'Copy address'),
    externalLink('https://developers.facebook.com/docs/whatsapp/cloud-api/get-started', 'Meta’s guide')),
  url.startsWith('https://') ? null : notice('warning', h('p', {}, 'Meta needs a public https address. Set '
    + 'PUBLIC_URL to the '
    + 'address of your site.')),
  signed ? null : notice('warning', h('p', {}, 'Without the app secret the site cannot check that notifications '
    + 'really come '
    + 'from Meta. ', h('a', { href: '#/settings' }, 'Add it in the settings'), '.')));

/** @param {any} item */
const partner = (item) => (item.phone === 'anonymized' ? 'Deleted customer' : phone(item.phone) || 'WhatsApp user');

/** @param {AbortSignal} signal */
function outbox(signal) {
  const list = recordList({
    path: 'whatsapp/messages',
    label: 'WhatsApp messages',
    signal,
    search: 'Search text or number',
    filters: [
      { name: 'status', label: 'Status', options: ['queued', 'sent', 'delivered', 'read', 'failed', 'simulated',
        'received'].map((key) => [key, LABELS.delivery[key]]) },
      { name: 'purpose', label: 'Kind', options: Object.entries(LABELS.purpose) },
    ],
    refreshOn: (type) => type === 'wa.status' || type === 'wa.inbound',
    empty: { title: 'No messages yet', text: 'Everything the site sends or receives on WhatsApp is listed here.' },
    columns: [
      { name: 'Message', class: 'cell-main', cell: (item) => [
        h('span', { class: 'wa-body' }, item.body),
        item.error ? h('span', { class: 'cell-sub cell-error' }, item.error) : null,
      ] },
      { name: 'With', cell: (item) => [h('span', {}, `${item.direction === 'in' ? 'From' : 'To'} ${partner(item)}`),
        h('span', { class: 'cell-sub' }, LABELS.purpose[item.purpose])] },
      { name: 'Status', cell: (item) => [pill(item.status, LABELS.delivery[item.status] ?? item.status),
        item.status === 'failed' ? button('Send again', { small: true, onClick: (b) => void busy(b, async () => {
          await post(`whatsapp/retry/${item.id}`);
          toast('The message is sent again.');
          list.reload();
        }) }) : null] },
      { name: 'Time', class: 'cell-time', cell: (item) => (
        h('time', { title: dateTime(item.created_at) }, shortTime(item.created_at))) },
    ],
  });
  return card('Messages', { class: 'card-wide' }, list.el);
}

/** @param {import('../../admin.js').ViewContext} ctx @returns {import('../../admin.js').View} */
export function whatsappView({ signal }) {
  const top = h('div', { class: 'stack' }, h('p', { class: 'loading' }, 'Loading …'));
  const extra = h('div', { class: 'stack' });
  /** @type {ReturnType<typeof createSimulator> | null} */
  let simulator = null;
  let shown = '';
  let shownExtra = '';

  const load = async () => {
    const status = await get('whatsapp/status', { signal });
    const key = JSON.stringify(status);
    if (key === shown) return;
    shown = key;
    const { driver, state, detail } = status;
    fill(top, h('div', { class: 'columns' },
      card('Connection', { actions: pill(driver === 'mock' ? 'connecting' : state, connectionText(status).label) },
        driver === 'mock' ? null : [h('p', { class: 'driver-name' }, DRIVERS[driver] ?? driver),
          detail ? h('p', {}, detail) : null], h('p', { class: 'muted' }, guidance(status)),
        facts([['Alerts go to', status.ownerNumber || h('a', { href: '#/settings' }, 'Enter your number')]]),
        h('div', { class: 'form-actions' },
          button('Send me a test message', { small: true, onClick: (b) => void busy(b, async () => {
            await post('whatsapp/test');
            toast(driver === 'mock' ? 'Demo mode: the test message was only recorded below.'
              : 'The test message is on its way. Its state is shown below.');
          }) }),
          driver === 'mock' ? null : button('Reconnect', { small: true, onClick: (b) => void busy(b, async () => {
            await post('whatsapp/reconnect');
            await load();
          }) }))),
      usageCard(status.usage)));
    // The part with input fields is drawn again only when it changes, or typed text would be lost.
    const extraKey = JSON.stringify([driver, driver === 'baileys' ? state === 'ready' : null, status.webhook,
      status.ownerNumber, status.autoReply]);
    if (extraKey === shownExtra) return;
    shownExtra = extraKey;
    simulator = driver === 'mock' ? createSimulator(status, signal) : null;
    fill(extra, simulator?.el, driver === 'baileys' ? pairingCard(status, load) : null,
      driver === 'cloud' ? webhookCard(status.webhook) : null);
  };
  const refresh = debounce(() => {
    simulator?.refresh();
    load().catch((err) => {
      if (shown === '') report(err);
    });
  }, 250, signal);
  load().catch(report);
  live.on((type) => {
    if (type === 'poll' || type.startsWith('wa.')) refresh();
  }, signal);
  // The state of a connection changes without any event.
  const timer = setInterval(refresh, 5000);
  signal.addEventListener('abort', () => clearInterval(timer));

  return {
    title: 'WhatsApp',
    el: h('div', { class: 'page' }, h('header', { class: 'page-head' }, h('h1', { tabindex: '-1' }, 'WhatsApp')), top,
      extra,
      outbox(signal)),
  };
}
