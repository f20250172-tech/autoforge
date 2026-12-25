// @ts-check
/** Settings: notifications, assistant, WhatsApp, e-mail, password and backups. Each section is saved by itself. */
import { ApiError, api, download, get, post } from '../api.js';
import { fill, h } from '../dom.js';
import { dateTime } from '../format.js';
import {
  busy, button, card, confirmDialog, externalLink, field, form, notice, report, toast,
} from '../ui.js';
import { DRIVERS } from './whatsapp.js';

/** @typedef {import('../ui.js').Field} Field */
/** @typedef {{ value: any, source: string, secret: boolean, isSet: boolean, locked: boolean }} Setting */
/** @typedef {{ type?: string, hint?: import('../dom.js').Child, options?: [string, string][],
 *   [attribute: string]: any }} FieldOptions */

const LOCKED = 'Set in the server’s environment (.env file), so it cannot be changed here.';

/**
 * Fields of one settings section, bound to the values of the server.
 * @param {string} section @param {Record<string, Setting>} settings @param {() => Promise<void>} reload
 */
function sectionFields(section, settings, reload) {
  /** @type {Record<string, Field>} by the names in error answers */
  const fields = {};
  /** @type {Record<string, () => any>} */
  const readers = {};
  /**
   * @param {string} name @param {string} label @param {FieldOptions} [options] @returns {HTMLElement}
   */
  const add = (name, label, { hint, ...options } = {}) => {
    const { value, locked, secret, isSet } = settings[name];
    const note = locked ? LOCKED : hint;
    const item = secret
      ? field(label, { ...options, type: 'password', autocomplete: 'new-password', spellcheck: 'false',
        placeholder: isSet ? `saved ${value}` : '', disabled: locked,
        hint: locked ? LOCKED : isSet ? ['Saved. Leave empty to keep it. ', removeLink(name, label),
          hint ? h('br') : null, hint]
          : hint })
      : field(label, { ...options, value: value ?? '', disabled: locked, hint: note });
    fields[`${section}.${name}`] = item;
    const first = item.value();
    readers[name] = () => {
      const now = item.value();
      if (locked || now === first || (secret && now === '')) return undefined;
      return now === '' ? null : now;
    };
    return item.el;
  };
  /** @param {string} name @param {string} label */
  const removeLink = (name, label) => h('button', { type: 'button', class: 'link-button',
    on: { click: () => confirmDialog({
    title: `Remove: ${label}?`, text: h('p', {}, 'The saved value is deleted.'), confirm: 'Remove', danger: true,
    async action() {
      await api('PUT', 'settings', { body: { [section]: { [name]: null } } });
      toast('Removed.');
      await reload();
    },
  }) } }, 'Remove it');

  const save = async () => {
    const changes = Object.fromEntries(Object.entries(readers).map(([name, read]) => [name, read()])
      .filter(([, value]) => value !== undefined));
    if (Object.keys(changes).length === 0) {
      toast('Nothing was changed.');
      return;
    }
    await api('PUT', 'settings', { body: { [section]: changes } });
    toast('Saved.');
    await reload();
  };
  return { fields, add, save };
}

/** @param {Record<string, Setting>} settings @param {() => Promise<void>} reload */
function notificationsCard(settings, reload) {
  const { fields, add, save } = sectionFields('notifications', settings, reload);
  const hour = settings.dailySummaryHour;
  const hours = Array.from({ length: 24 }, (_, n) => /** @type {[string, string]} */ ([
    String(n), `Every day at ${String(n).padStart(2, '0')}:00`]));
  const content = [
    h('fieldset', {}, h('legend', {}, 'Tell me about'),
      add('owner.newVisitor', 'New visitors', { type: 'select', options: [['off', 'Never'],
        ['digest', 'In an hourly summary'], ['instant', 'At once, each visitor']],
      hint: 'At once means at most one message a minute and 30 a day.' }),
      add('owner.chatStarted', 'New chats', { type: 'switch' }),
      add('owner.handoff', 'People who want to talk to a person', { type: 'switch' }),
      add('owner.interest', 'New leads', { type: 'switch' }),
      add('owner.order', 'New orders', { type: 'switch' }),
      hour ? add('dailySummaryHour', 'Daily summary', { type: 'select', options: [['', 'Off'], ...hours] }) : null),
    h('fieldset', {}, h('legend', {}, 'Tell customers about'),
      add('customer.interestConfirmation', 'Their request has arrived', { type: 'switch' }),
      add('customer.orderUpdates', 'The progress of their order', { type: 'switch' }),
      h('p', { class: 'hint' }, 'Only customers who agreed to WhatsApp messages get them there.')),
  ];
  return card('Notifications', { class: 'settings-card' }, form(fields, { submit: 'Save notifications',
    onSubmit: save },
    content));
}

/** @param {Record<string, Setting>} settings @param {any} ai @param {() => Promise<void>} reload */
function aiCard(settings, ai, reload) {
  const { fields, add, save } = sectionFields('ai', settings, reload);
  return card('AI replies', { class: 'settings-card' },
    h('p', { class: 'muted' }, 'Optional. With an OpenAI-compatible service the assistant writes its own answers '
      + 'from your '
      + 'business data and knowledge base. Without one it uses built-in rules.'),
    ai.enabled && ai.lastError && ai.consecutiveFailures > 0 ? notice('warning', h('p', {},
      `The last attempt failed (${dateTime(ai.lastErrorAt)}): ${ai.lastError}`)) : null,
    form(fields, { submit: 'Save AI settings', onSubmit: save }, [
      add('baseUrl', 'Address of the service', { type: 'url', placeholder: 'http://localhost:3001/v1',
        hint: 'Leave empty to switch AI replies off.' }),
      add('apiKey', 'API key', { hint: 'Stored on your server and never shown again.' }),
      add('model', 'Model', { hint: '“auto” lets the service choose.' }),
    ]));
}

/** @param {Record<string, Setting>} settings @param {() => Promise<void>} reload */
function whatsappCard(settings, reload) {
  const { fields, add, save } = sectionFields('whatsapp', settings, reload);
  const driver = add('driver', 'Connection', { type: 'select',
    options: Object.entries(DRIVERS).map(([key, label]) => /** @type {[string, string]} */ ([key, label])) });
  const guide = 'Step-by-step guide: the file docs/WHATSAPP.md in the folder of your site.';
  /** @type {Record<string, HTMLElement>} */
  const parts = {
    mock: h('p', { class: 'hint' }, 'Nothing is sent. Use the simulator on the WhatsApp page to try everything out.'),
    cloud: h('div', { class: 'form' },
      h('p', { class: 'muted' }, 'The official way. You need a Meta developer account and a phone number that is '
        + 'not used in the '
        + 'WhatsApp app. ', guide, ' ',
      externalLink('https://developers.facebook.com/docs/whatsapp/cloud-api/get-started', 'Meta’s own guide')),
      add('cloudPhoneNumberId', 'Phone number ID', { hint: 'A long number from Meta’s dashboard, not the phone '
        + 'number.' }),
      add('cloudAccessToken', 'Access token', { hint: 'Use a permanent token of a system user.' }),
      add('cloudAppSecret', 'App secret', { hint: 'Lets the site check that messages really come from Meta.' }),
      add('cloudVerifyToken', 'Verify token', { hint: 'A word you make up; enter the same one in Meta’s webhook '
        + 'settings.' }),
      add('templateOwner', 'Template for alerts to you', { hint: 'Name of an approved template, used when you have not '
        + 'written to the business number within 24 hours.' }),
      add('templateUpdate', 'Template for updates to customers'),
      add('templateLang', 'Language of the templates', { placeholder: 'en' }),
      h('details', {}, h('summary', {}, 'Advanced'), h('div', { class: 'form' },
        add('cloudApiVersion', 'API version'), add('cloudApiBase', 'API address', { type: 'url' })))),
    baileys: h('div', {}, h('p', { class: 'muted' }, 'Links the site to an existing WhatsApp account, like '
      + 'WhatsApp Web. Not '
      + 'supported by WhatsApp; accounts can be blocked. Needs one command on the computer that runs the site: ',
    h('code', {}, 'npm install baileys'), '. After saving, link the phone on the ', h('a', { href: '#/whatsapp' },
      'WhatsApp page'),
    '. ', guide)),
    callmebot: h('div', { class: 'form' }, h('p', { class: 'muted' }, 'A free service that can only write to you, '
      + 'not to '
      + 'customers. ', guide, ' ', externalLink('https://www.callmebot.com/blog/free-api-whatsapp-messages/',
      'How to get a key')), add('callmebotApiKey', 'CallMeBot key')),
  };
  const showPart = () => {
    const chosen = fields['whatsapp.driver'].value();
    for (const [key, element] of Object.entries(parts)) element.hidden = key !== chosen;
  };
  fields['whatsapp.driver'].input.addEventListener('change', showPart);
  showPart();
  return card('WhatsApp', { class: 'settings-card' }, form(fields, { submit: 'Save WhatsApp settings',
    onSubmit: save }, [
    add('ownerNumber', 'Your WhatsApp number', { type: 'tel', placeholder: '+1 555 010 0200',
      hint: 'Alerts go there, and messages from this number are commands. Include the country code.' }),
    driver, ...Object.values(parts),
    add('autoReply', 'Automatic replies on WhatsApp', { type: 'select', options: [
      ['customers_only', 'Only to known customers'], ['all', 'To everybody'], ['off', 'Never']],
    hint: 'On a private number choose “Only to known customers”, so friends do not get answers from the assistant.' }),
    add('defaultCountry', 'Country code for local numbers', { inputmode: 'numeric', placeholder: '44',
      hint: 'Added when a customer types a number without one.' }),
  ]));
}

/** @param {Record<string, Setting>} settings @param {() => Promise<void>} reload */
function emailCard(settings, reload) {
  const { fields, add, save } = sectionFields('email', settings, reload);
  return card('E-mail', { class: 'settings-card' },
    h('p', { class: 'muted' }, 'Optional second way for alerts to you and confirmations to customers. Your e-mail '
      + 'provider '
      + 'lists these values under “SMTP”.'),
    form(fields, { submit: 'Save e-mail settings', onSubmit: save }, [
      add('ownerEmail', 'Send alerts to', { type: 'email', placeholder: 'you@example.com' }),
      add('host', 'Mail server', { placeholder: 'smtp.example.com', hint: 'Leave empty to switch e-mail off.' }),
      add('port', 'Port', { type: 'number', min: 1, max: 65535, hint: 'Usually 587 or 465.' }),
      add('secure', 'Encrypted from the start (port 465)', { type: 'switch' }),
      add('user', 'User name', { autocomplete: 'off' }),
      add('pass', 'Password'),
      add('from', 'Sender', { placeholder: 'My shop <hello@example.com>' }),
    ]));
}

function passwordCard() {
  const fields = {
    currentPassword: field('Current password', { type: 'password', autocomplete: 'current-password', required: true }),
    newPassword: field('New password', {
      type: 'password', autocomplete: 'new-password', required: true, hint: 'At least 8 characters.',
    }),
    repeat: field('New password again', { type: 'password', autocomplete: 'new-password', required: true }),
  };
  const { currentPassword, newPassword, repeat } = fields;
  return card('Password', { class: 'settings-card' }, form(fields, {
    submit: 'Change password',
    async onSubmit() {
      if (newPassword.value() !== repeat.value()) {
        throw new ApiError(400, '', { fields: { repeat: 'The two new passwords are not the same.' } });
      }
      await post('password', { currentPassword: currentPassword.value(), newPassword: newPassword.value() });
      for (const item of Object.values(fields)) item.input.value = '';
      toast('The password was changed. Other devices were signed out.');
    },
  }),
  h('p', { class: 'muted' }, 'Lost a phone or used a computer that is not yours? This signs out every browser, '
    + 'this one included. All other browsers count as new for the sign-in limit; this one stays known.'),
  h('div', { class: 'form-actions' }, button('Sign out everywhere', { kind: 'danger',
    onClick: (b) => void busy(b, async () => {
      await post('logout-everywhere');
      location.reload();
    }) })));
}

function dataCard() {
  const result = h('p', { class: 'hint', role: 'status' });
  return card('Your data', { class: 'settings-card' },
    h('p', { class: 'muted' }, 'A backup is a copy of the whole database in the folder “backups” next to it, on '
      + 'the computer '
      + 'that runs the site. The newest seven are kept; copy one to another place now and then.'),
    h('div', { class: 'form-actions' }, button('Back up now', { kind: 'primary', onClick: (b) => void busy(b,
      async () => {
      const { file, size } = await post('backup');
      result.textContent = `Saved as ${file} (${Math.max(1, Math.round(size / 1024))} KB).`;
    }) })), result,
    h('p', { class: 'muted' }, 'Lists for Excel and other spreadsheets:'),
    h('div', { class: 'form-actions' }, [['customers', 'Customers'], ['interests', 'Leads'], ['orders', 'Orders']]
      .map(([entity, label]) => button(label, { icon: 'download', small: true,
        onClick: (b) => void busy(b, () => download(`export/${entity}.csv`)) }))));
}

/**
 * Shows how the owner's own request reached the site. A wrong TRUST_PROXY or a missing PUBLIC_URL is otherwise only
 * noticed when visitors are blocked together or links in messages do not open.
 * @param {AbortSignal} signal
 */
function connectionCard(signal) {
  const body = h('div', {}, h('p', { class: 'loading' }, 'Checking …'));
  get('connection', { signal }).then((info) => {
    const local = /^(127\.|::1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(info.ip);
    const viaProxy = info.forwardedFor !== '';
    /** @type {import('../dom.js').Child[]} */
    const parts = [
      h('p', {}, 'The site sees you as ', h('strong', {}, info.ip || 'unknown'), info.secure
        ? ' over an encrypted connection (https).' : ' over a connection that is not encrypted (http).'),
      h('p', { class: 'muted' }, 'This should be the address of your own device, as any “what is my IP” page shows '
        + 'it. The site uses it to slow down spam and password guessing for each visitor separately.'),
    ];
    if (viaProxy && info.trustProxy === '0') {
      parts.push(notice('warning', h('p', {}, 'A tunnel, proxy or host is in front of the site, but TRUST_PROXY is '
        + '0. All visitors then count as one and block each other. Set TRUST_PROXY in the .env file as '
        + 'docs/DEPLOY.md describes and restart the site.')));
    } else if (viaProxy && local) {
      parts.push(notice('warning', h('p', {}, 'The address above belongs to the proxy, not to you. Raise '
        + 'TRUST_PROXY by one, or set it to the header your host uses for the visitor address (docs/DEPLOY.md).')));
    }
    if (!info.publicUrlSet) {
      parts.push(notice(viaProxy ? 'warning' : 'info', h('p', {}, 'PUBLIC_URL is not set, so links in WhatsApp and '
        + `e-mail messages begin with ${info.publicUrl}. Before the site goes public, set PUBLIC_URL in the .env `
        + 'file to the address your visitors use.')));
    }
    parts.push(h('p', { class: 'hint' }, `TRUST_PROXY=${info.trustProxy}`
      + `${viaProxy ? ` · forwarded for: ${info.forwardedFor}` : ' · no forwarding header'}`));
    fill(body, parts);
  }).catch((err) => {
    fill(body, h('p', { class: 'muted' }, 'The check could not be run.'));
    report(err);
  });
  return card('Visitor address', { class: 'settings-card' }, body);
}

/** @param {import('../../admin.js').ViewContext} ctx @returns {import('../../admin.js').View} */
export function settingsView({ signal, overview, refreshOverview, onOverview }) {
  /** One place per section, so that saving one does not throw away what was typed in another. */
  const places = {
    notifications: h('div', {}), ai: h('div', {}), whatsapp: h('div', {}), email: h('div', {}),
  };
  let { ai } = overview;
  onOverview((latest) => {
    ({ ai } = latest);
  });
  /** @param {any} settings @param {(keyof typeof places)[]} sections */
  const draw = (settings, sections) => {
    /** @param {keyof typeof places} section */
    const again = (section) => async () => {
      await refreshOverview().catch(() => {});
      draw(await get('settings', { signal }), [section]);
      // The button that was pressed is gone; without this the keyboard would start at the top of the page.
      const save = /** @type {HTMLElement | null} */ (places[section].querySelector('button[type=submit]'));
      save?.focus({ preventScroll: true });
    };
    for (const section of sections) {
      const make = {
        notifications: () => notificationsCard(settings.notifications, again('notifications')),
        ai: () => aiCard(settings.ai, ai, again('ai')),
        whatsapp: () => whatsappCard(settings.whatsapp, again('whatsapp')),
        email: () => emailCard(settings.email, again('email')),
      };
      fill(places[section], make[section]());
    }
  };
  const loading = h('p', { class: 'loading' }, 'Loading …');
  get('settings', { signal }).then((settings) => {
    loading.remove();
    draw(settings, ['notifications', 'ai', 'whatsapp', 'email']);
  }).catch((err) => {
    loading.textContent = 'The settings could not be loaded.';
    report(err);
  });
  return {
    title: 'Settings',
    el: h('div', { class: 'page page-narrow' }, h('header', { class: 'page-head' }, h('h1', { tabindex: '-1' },
      'Settings')),
      loading, Object.values(places), passwordCard(), dataCard(), connectionCard(signal)),
  };
}
