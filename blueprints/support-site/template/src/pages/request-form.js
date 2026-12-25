// @ts-check
/**
 * The enquiry / quote / order form (part of the home page) and `POST /interest`, its way without JavaScript.
 *
 * With JavaScript public/js/site.js sends the same fields to `POST /api/interest`. Without it the browser posts the
 * form here and gets a page back: a confirmation, or the form again with everything that was typed and what is wrong.
 */
import { readInterest, saveInterest } from '../api/public.js';
import { isSameOrigin, tooManyRequests } from '../http/security.js';
import { INTEREST_KINDS } from '../orders.js';
import { HttpError } from '../util.js';
import { VISITOR_COOKIE } from '../visitors.js';
import { html, icon, renderPage, trusted } from './render.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../http/router.js').Context} Context */
/** @typedef {import('./render.js').Site} Site */
/** @typedef {import('../orders.js').InterestKind} InterestKind */

/**
 * @typedef {object} FormState
 * @property {Record<string, string>} [values]   what was typed, by field name
 * @property {Record<string, string>} [errors]   messages by field name
 * @property {string} [message]                  message about the form as a whole
 */

const FIELDS = Object.freeze([
  'kind', 'offeringKey', 'message', 'quantity', 'name', 'phone', 'email', 'consent', 'website',
]);

const KIND_LABELS = Object.freeze({ inquiry: 'Ask a question', quote: 'Request a quote', order: 'Place an order' });

const MAX_MESSAGE = 2000;

/** Same counters and limits as `POST /api/interest`: the two ways together must not allow twice as much. */
const TEN_MINUTES_MS = 10 * 60 * 1000;
const RULES = Object.freeze({
  'interest.attempt': { limit: 30, windowMs: TEN_MINUTES_MS },
  interest: { limit: 5, windowMs: TEN_MINUTES_MS },
});

/* ---------------------------------------------------------------------------------------------- form */

/**
 * @param {App['config']} config
 * @param {FormState} [state]
 */
export function requestForm(config, { values = {}, errors = {}, message = '' } = {}) {
  const { offerings, legal } = config;
  /** @param {string} name */
  const value = (name) => values[name] ?? '';
  /** @param {string} name @param {string} [hint] whether a hint with the id `hint-<name>` exists */
  const describe = (name, hint) => html`aria-describedby="${hint ? `hint-${name} ` : ''}error-${name}"${
    errors[name] && trusted(' aria-invalid="true"')}`;
  /** @param {string} name */
  const error = (name) => html`<p class="field-error" id="error-${name}" data-error-for="${name}"${
    !errors[name] && trusted(' hidden')}>${errors[name]}</p>`;
  const kind = Object.hasOwn(KIND_LABELS, value('kind')) ? value('kind') : 'quote';
  const problems = Object.keys(errors).length;

  return html`<form class="request-form" id="request-form" method="post" action="/interest" accept-charset="utf-8">
<div class="form-message" id="form-message" role="alert" tabindex="-1"${!message && !problems && trusted(' hidden')}>${
  message || (problems > 0 && 'Please check the highlighted fields.')}</div>
<fieldset class="field kind-field" aria-describedby="error-kind"><legend>What can we do for you?</legend>
<div class="segmented">${INTEREST_KINDS.map((key) => html`<label><input type="radio" name="kind" value="${key}"${
  key === kind && trusted(' checked')}><span>${KIND_LABELS[/** @type {InterestKind} */ (key)]}</span></label>`)}</div>
${error('kind')}</fieldset>
<div class="field-row">
<div class="field"><label for="field-offeringKey">What is it about?</label>
<select id="field-offeringKey" name="offeringKey" ${describe('offeringKey')}>
<option value="">Something else, or not sure yet</option>${offerings.map(({ key, name }) => html`
<option value="${key}"${key === value('offeringKey') && trusted(' selected')}>${name}</option>`)}
</select>${error('offeringKey')}</div>
<div class="field field-quantity" id="quantity-field"><label for="field-quantity">Quantity <span class="optional"
>optional</span></label>
<input id="field-quantity" name="quantity" type="number" inputmode="numeric" min="1" max="9999" step="1" value="${
  value('quantity')}" ${describe('quantity')}>${error('quantity')}</div>
</div>
<div class="field"><label for="field-message">Your message <span class="optional">optional</span></label>
<textarea id="field-message" name="message" rows="4" maxlength="${MAX_MESSAGE}" ${describe('message', 'hint')}>${
  /* The parser drops one line break right after the tag. */ trusted('\n')}${value('message')}</textarea>
<p class="hint" id="hint-message">Sizes, dates, wishes: whatever helps us to give you a good answer.</p>${
  error('message')}</div>
<div class="field"><label for="field-name">Your name</label>
<input id="field-name" name="name" type="text" autocomplete="name" minlength="2" maxlength="80" required value="${
  value('name')}" ${describe('name')}>${error('name')}</div>
<fieldset class="contact-fields"><legend>How can we reach you?</legend>
<p class="hint" id="hint-contact">A phone number or an e-mail address is enough.</p>
<div class="field-row">
<div class="field"><label for="field-phone">Phone or WhatsApp</label>
<input id="field-phone" name="phone" type="tel" autocomplete="tel" maxlength="40" value="${value('phone')}" ${
  describe('phone', 'hint')}>
<p class="hint" id="hint-phone">Please include the country code, for example
<span class="nowrap">+1 555 010 0200</span></p>${
  error('phone')}</div>
<div class="field"><label for="field-email">E-mail</label>
<input id="field-email" name="email" type="email" autocomplete="email" maxlength="254" value="${value('email')}" ${
  describe('email')}>${error('email')}</div>
</div></fieldset>
<div class="hp" aria-hidden="true"><label for="field-website">Leave this field empty</label>
<input id="field-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div class="field consent-field"><label class="checkbox"><input id="field-consent" name="consent" type="checkbox"
 value="yes" required${value('consent') === 'yes' && trusted(' checked')} ${describe('consent')}>
<span>${legal.consentText}</span></label>
<p class="hint">How we handle your details: <a href="/privacy">privacy information</a>.</p>${error('consent')}</div>
<button class="button button-large" type="submit" id="request-submit">Send request</button>
</form>`;
}

/* --------------------------------------------------------------------------------- without JavaScript */

/**
 * Fields of a form sent by the browser itself.
 * @param {Context} ctx
 * @returns {Promise<Record<string, string>>}
 */
async function readForm(ctx) {
  const type = String(ctx.req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') {
    throw new HttpError(415, 'Please send this form from the page of our web site.');
  }
  const sent = new URLSearchParams((await ctx.readRaw()).toString('utf8'));
  return Object.fromEntries(FIELDS.map((name) => [name, (sent.get(name) ?? '').replace(/\r\n?/g, '\n')]));
}

/** @param {App} app @param {Context} ctx @param {keyof typeof RULES} name @throws {HttpError} 429 */
function count({ limiter }, ctx, name) {
  const vid = ctx.cookies[VISITOR_COOKIE];
  for (const key of [ctx.ipKey, vid ? `v:${vid.slice(0, 64)}` : null]) {
    const result = key ? limiter.hit(`${name}:${key}`, RULES[name]) : null;
    if (result && !result.allowed) {
      throw tooManyRequests(result.retryAfterMs, 'We received several requests from you. Please try again later.');
    }
  }
}

/**
 * Handler of `POST /interest`.
 * @param {Site} site
 * @returns {import('../http/router.js').Handler}
 */
export function submitForm(site) {
  const { app } = site;
  return async (ctx) => {
    // JSON routes are protected by their content type; a plain form could be sent by any other site.
    if (!isSameOrigin(ctx.req, { publicUrl: app.publicUrl })) {
      throw new HttpError(403, 'Please send this form from the page of our web site.');
    }
    const values = await readForm(ctx);
    try {
      count(app, ctx, 'interest.attempt');
      if (values.website.trim() !== '') {
        // Only programs fill in the hidden field; an answer like a success gives them no reason to try again.
        count(app, ctx, 'interest');
        ctx.html(200, confirmationPage(site, ctx, {}), NO_STORE);
        return;
      }
      const form = readInterest(app, { ...values, consent: values.consent === 'yes' });
      count(app, ctx, 'interest');
      ctx.html(200, confirmationPage(site, ctx, saveInterest(app, ctx, form)), NO_STORE);
    } catch (err) {
      if (!(err instanceof HttpError) || err.status >= 500) throw err;
      const state = { values, errors: err.fields, message: err.message };
      ctx.html(err.status, formPage(site, ctx, state), { ...NO_STORE, ...err.headers });
    }
  };
}

/** Pages that show personal data must not stay in a shared browser's cache. */
const NO_STORE = Object.freeze({ 'Cache-Control': 'no-store' });

/** @param {Site} site @param {Context} ctx @param {FormState} state */
function formPage(site, ctx, state) {
  return renderPage(site, ctx, {
    title: 'Please check your request',
    path: '',
    index: false,
    main: html`<section class="section"><div class="wrap narrow">
<h1>Almost there</h1>
<p class="lead">Your request was not sent yet. Nothing you typed is lost.</p>
<div class="card form-card">${requestForm(site.app.config, state)}</div>
</div></section>`,
  });
}

/**
 * @param {Site} site @param {Context} ctx
 * @param {{ orderCode?: string, whatsappLink?: string, whatsappNote?: string, confirmationNote?: string }} result
 *   answer of `saveInterest`
 */
function confirmationPage(site, ctx, { orderCode: code, whatsappLink, whatsappNote, confirmationNote }) {
  const title = code ? 'Thank you, we have your order' : 'Thank you, we have your request';
  return renderPage(site, ctx, {
    title,
    path: '',
    index: false,
    main: html`<section class="section"><div class="wrap narrow"><div class="card success-panel">
<span class="success-mark">${icon('check')}</span>
<h1>${title}</h1>
${code ? html`<p>Your tracking code is</p><p class="tracking-code">${code}</p>
<p>Keep it: with this code you can see at any time how far your order is.</p>`
    : html`<p>We will read it and get back to you with the contact details you gave us.</p>`}
${code && confirmationNote && html`<p class="hint">${confirmationNote}</p>`}
${whatsappNote && html`<p class="hint">${whatsappNote}</p>`}
<p class="button-row">${code && html`<a class="button" href="/track?code=${code}">Track this order</a>`}
${whatsappLink && html`<a class="button button-quiet" href="${whatsappLink}" target="_blank"
 rel="noopener noreferrer">${icon('chat')}Continue on WhatsApp</a>`}
<a class="button button-quiet" href="/">Back to the home page</a></p>
</div></div></section>`,
  });
}
