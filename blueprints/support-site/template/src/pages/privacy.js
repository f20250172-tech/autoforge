// @ts-check
/**
 * `GET /privacy`: what this site really stores, in plain words (SPEC §5, §9). Services that receive data (AI,
 * WhatsApp, e-mail) are named only while they are switched on. When the data model changes, change this page too.
 */
import { html, lines, mailHref, phoneHref, renderPage } from './render.js';

/** @typedef {import('../app.js').App} App */

/**
 * @param {import('./render.js').Site} site @param {import('../http/router.js').Context} ctx
 * @returns {string}
 */
export function renderPrivacy(site, ctx) {
  const { app } = site;
  const { business, chat } = app.config;
  const whatsapp = app.settings.effective('whatsapp').driver;
  const usesWhatsapp = whatsapp === 'cloud' || whatsapp === 'baileys' || business.whatsappNumber !== '';
  const usesAi = chat.enabled && app.settings.effective('ai').baseUrl !== '';
  const usesEmail = app.settings.effective('email').host !== '';

  /** @type {[string, string, string][]} what, details, why */
  const stored = [
    ['A visitor number',
      'A random number in a cookie called "vid". It says nothing about you and stays in your browser for up to a year.',
      `So that we recognise the same browser${chat.enabled ? ' and can show you your own chat again' : ''}.`],
    ['Your visits',
      'Which pages were opened and when, the page or campaign link you came from, the type of your browser, and a '
        + 'scrambled fingerprint of your internet address. We do not store the address itself.',
      'To see which pages are useful and to stop misuse.'],
    ...(chat.enabled ? [/** @type {[string, string, string]} */ (['Chat messages',
      'Everything you write in the chat, and our answers.',
      'To answer you, and so that a member of our team can take over without asking you everything again.'])] : []),
    ['Contact details',
      'Name, phone number and e-mail address, if you give them to us in the form, in the chat or on WhatsApp, together '
        + 'with the time you agreed to be contacted.',
      'To answer your request and to tell you about your order.'],
    ['Requests and orders',
      'What you asked for or ordered, the price, each step of the order and our notes about it.',
      'To do the work, and to show you the progress on the tracking page. Anyone who has your tracking code can see '
        + 'that page. It shows no name and no contact details.'],
    ...(usesWhatsapp ? [/** @type {[string, string, string]} */ (['WhatsApp messages',
      'Messages between you and us on WhatsApp, with your number and whether they were delivered.',
      'To answer you there. We write first only if you agreed to it, and you can stop it at any time with the reply '
        + '"stop".'])] : []),
  ];

  const receivers = [
    usesAi && 'An AI service: it receives what you write in the chat, together with the recent messages of the same '
      + 'chat, and suggests an answer. Please do not send passwords or card numbers in the chat.',
    usesWhatsapp && 'WhatsApp (Meta): it carries the messages we exchange with you there.',
    whatsapp === 'callmebot' && 'CallMeBot: it carries alerts about new requests and chats to our own phone.',
    usesEmail && 'Our e-mail provider: it carries confirmations, updates and alerts about new requests.',
  ].filter((text) => text !== false);

  return renderPage(site, ctx, {
    title: 'Privacy',
    description: `What the web site of ${business.name} stores about you, why, and how to have it deleted.`,
    path: '/privacy',
    main: html`<section class="section"><div class="wrap narrow prose">
<h1>Privacy</h1>
<p class="lead">This page says in plain words what this web site stores about you, why, and how to have it deleted. The
site is run by ${business.name}.</p>
<h2>What we store and why</h2>
<dl class="data-list">${stored.map(([what, details, why]) => html`<div><dt>${what}</dt><dd><p>${details}</p>
<p><strong>Why:</strong> ${why}</p></dd></div>`)}</dl>
<h2>What we do not do</h2>
<ul><li>No advertising and no tracking by other companies: pages of this site load nothing from other servers.</li>
<li>We do not sell your data.</li></ul>
<h2>Who else receives it</h2>
<p>The company that hosts this site stores the data for us.${receivers.length > 0 && ' We also use:'}</p>
${receivers.length > 0 && html`<ul>${receivers.map((text) => html`<li>${text}</li>`)}</ul>`}
<h2>How long we keep it</h2>
<ul><li>Page visits: the oldest entries are deleted automatically when the list gets long.</li>
<li>Chats, contact details, requests and orders: until you ask us to delete them, or until we no longer need them.</li>
<li>Copies for emergencies (backups) are replaced after some days, so deleted data disappears from them a little
later.</li>
<li>In your own browser${chat.enabled
    ? ': the visitor number for up to a year, and an unsent chat message until you close the tab.'
    : ': the visitor number for up to a year.'}
You can delete both at any time in the settings of your browser.</li></ul>
<h2>Your data, your decision</h2>
<p>You can ask us at any time for a copy of everything we have stored about you, ask us to correct it, or ask us to
delete it. When we delete it we remove your name, phone number, e-mail address and our notes. Records of finished orders
stay without them, because we need those for our books.</p>
${contact(app.config)}
</div></section>`,
  });
}

/** @param {App['config']} config */
function contact({ business, legal, chat }) {
  const { privacyContact } = legal;
  const isEmail = /^[^\s@<>"',;]+@[^\s@<>"',;]+$/.test(privacyContact);
  const isUrl = /^https?:\/\/[^\s"'<>]+$/i.test(privacyContact);
  if (isEmail) return email(privacyContact);
  if (isUrl) return html`<p>Write to us here: <a href="${privacyContact}">${privacyContact}</a></p>`;
  if (privacyContact) return html`<p>Please contact: ${lines(privacyContact)}</p>`;
  if (business.email) return email(business.email);
  if (business.phone) return html`<p>Call us: <a href="${phoneHref(business.phone)}">${business.phone}</a></p>`;
  return html`<p>Use <a href="/#request">the form on our home page</a>${chat.enabled && ' or the chat'} and tell us
which phone number or e-mail address you gave us.</p>`;
}

/** @param {string} address */
const email = (address) => html`<p>Write to <a href="${mailHref(address)}">${address}</a> and tell us which phone number
or e-mail address you gave us.</p>`;
