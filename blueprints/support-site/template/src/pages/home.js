// @ts-check
/** The home page (SPEC §5): everything comes from site.config.json; sections without content are left out. */
import { priceText } from '../chat/rules.js';
import {
  html, icon, initial, lines, mailHref, paragraphs, phoneHref, renderPage, whatsappHref,
} from './render.js';
import { requestForm } from './request-form.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../http/router.js').Context} Context */
/** @typedef {App['config']} Config */

/**
 * @param {import('./render.js').Site} site @param {Context} ctx
 * @returns {string}
 */
export function renderHome(site, ctx) {
  const { config } = site.app;
  const { business } = config;
  return renderPage(site, ctx, {
    home: true,
    title: business.tagline ? `${business.name} · ${business.tagline}` : business.name,
    path: '/',
    main: html`${hero(config)}${offerings(config)}${process(config)}${testimonials(config)}${faq(config)}${
      request(config, ctx.query.get('offering') ?? '')}`,
  });
}

/** @param {Config} config */
function hero({ hero: text, business, orderStages }) {
  return html`<section class="hero"><div class="wrap hero-grid">
<div class="hero-copy">
${business.tagline && text.headline !== business.tagline && html`<p class="eyebrow">${business.tagline}</p>`}
<h1>${text.headline}</h1>
${text.subheadline && html`<p class="lead">${lines(text.subheadline)}</p>`}
<p class="button-row"><a class="button button-large" href="#request">${text.ctaLabel}</a>
<a class="button button-large button-quiet" href="/track">${text.secondaryCtaLabel}</a></p>
${business.hours && html`<p class="hero-note">${icon('clock')}<span>${business.hours}</span></p>`}
</div>
<div class="hero-card card"><h2>Follow your order at every step</h2>
<p>You get a tracking code with every order. It always shows the current stage.</p>
<ol class="stage-preview">${orderStages.map(({ label }) => html`<li>${label}</li>`)}</ol></div>
</div></section>`;
}

/** @param {Config} config */
function offerings(config) {
  return html`<section class="section" id="offerings" aria-labelledby="offerings-title"><div class="wrap">
<div class="section-head"><h2 id="offerings-title">What we offer</h2>
${config.business.description && html`<div class="lead">${paragraphs(config.business.description)}</div>`}</div>
<ul class="offering-grid">${config.offerings.map((offering) => {
    const price = priceText(offering, config);
    return html`<li class="card offering">
<h3 id="offering-${offering.key}">${offering.name}</h3>
${offering.description && html`<p class="offering-text">${lines(offering.description)}</p>`}
${offering.tags.length > 0 && html`<ul class="tags" aria-label="Keywords">${
  offering.tags.map((tag) => html`<li>${tag}</li>`)}</ul>`}
<div class="offering-foot">
${(price || offering.leadTime) && html`<dl class="facts">
${price && html`<div><dt>Price</dt><dd class="price">${price}</dd></div>`}
${offering.leadTime && html`<div><dt>Lead time</dt><dd>${offering.leadTime}</dd></div>`}</dl>`}
<a class="button button-quiet button-block" href="/?offering=${offering.key}#request-card"
 data-offering="${offering.key}" aria-describedby="offering-${offering.key}">Ask about this${icon('arrow')}</a>
</div></li>`;
  })}</ul>
</div></section>`;
}

/** @param {Config} config */
function process({ process: steps }) {
  return steps.length > 0 && html`<section class="section section-tint" id="process" aria-labelledby="process-title">
<div class="wrap"><div class="section-head"><h2 id="process-title">How it works</h2></div>
<ol class="steps">${steps.map(({ title, text }, i) => html`<li><span class="step-number" aria-hidden="true">${
  String(i + 1)}</span>
<h3>${title}</h3>${text && html`<p>${lines(text)}</p>`}</li>`)}</ol>
</div></section>`;
}

/** @param {Config} config */
function testimonials({ testimonials: items }) {
  return items.length > 0 && html`<section class="section" id="testimonials" aria-labelledby="testimonials-title">
<div class="wrap"><div class="section-head"><h2 id="testimonials-title">What customers say</h2></div>
<div class="testimonial-grid">${items.map(({ quote, name, role }) => html`<figure class="card testimonial">
<blockquote>${paragraphs(quote)}</blockquote>
<figcaption><span class="avatar" aria-hidden="true">${initial(name)}</span>
<span><strong>${name}</strong>${role && html`<br>${role}`}</span></figcaption></figure>`)}</div>
</div></section>`;
}

/** @param {Config} config */
function faq({ faq: items, chat }) {
  return items.length > 0 && html`<section class="section" id="faq" aria-labelledby="faq-title">
<div class="wrap faq-grid"><div class="section-head"><h2 id="faq-title">Questions and answers</h2>
<p>Something missing? Send us your question with the form below${chat.enabled && ', or ask in the chat'}.</p>
${chatButton(chat)}</div>
<div class="faq-list">${items.map(({ q, a }) => html`<details class="faq-item"><summary><span>${q}</span>${
  icon('plus')}</summary><div class="faq-answer">${paragraphs(a)}</div></details>`)}</div>
</div></section>`;
}

/** The chat needs JavaScript, so its button stays hidden until the widget is there. @param {Config['chat']} chat */
function chatButton(chat) {
  return chat.enabled && html`<button class="button button-quiet" type="button" data-open-chat hidden>${
    icon('chat')}Chat with us</button>`;
}

/** @param {Config} config @param {string} offeringKey offering to preselect */
function request(config, offeringKey) {
  const { hero: text } = config;
  return html`<section class="section section-tint" id="request" aria-labelledby="request-title">
<div class="wrap request-grid">
<div class="request-side"><h2 id="request-title" tabindex="-1">${text.ctaLabel}</h2>
<p class="lead">Tell us what you have in mind. A question, a quote or an order all start here.</p>
${contact(config)}</div>
<div class="card form-card" id="request-card">${requestForm(config, { values: { offeringKey } })}</div>
</div></section>`;
}

/** @param {Config} config */
function contact({ business, chat }) {
  const { email, phone, address, whatsappNumber, hours, name } = business;
  /** @type {[Parameters<typeof icon>[0], string, import('./render.js').SafeHtml][]} */
  const rows = [];
  if (phone) rows.push(['phone', 'Phone', html`<a href="${phoneHref(phone)}">${phone}</a>`]);
  if (whatsappNumber) {
    rows.push(['chat', 'WhatsApp', html`<a href="${whatsappHref(whatsappNumber, `Hi ${name}! I have a question.`)}"
 target="_blank" rel="noopener noreferrer">Write to us on WhatsApp</a>`]);
  }
  if (email) rows.push(['mail', 'E-mail', html`<a href="${mailHref(email)}">${email}</a>`]);
  if (address) rows.push(['pin', 'Address', html`<address>${lines(address)}</address>`]);
  if (hours) rows.push(['clock', 'Opening hours', html`${hours}`]);
  return html`<div class="contact" id="contact">
${rows.length > 0 && html`<h3>Contact</h3><dl class="contact-list">${rows.map(([symbol, label, value]) => html`<div>${
  icon(symbol)}<div><dt>${label}</dt><dd>${value}</dd></div></div>`)}</dl>`}
${chatButton(chat)}</div>`;
}

