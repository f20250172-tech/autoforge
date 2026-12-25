// @ts-check
/** `GET /track`: enter a code, see the order (SPEC §5). Shows only what `orders.publicTracking` declares public. */
import { rateLimit } from '../http/security.js';
import { formatCode } from '../orders.js';
import { formatDateTime, HttpError, nowIso } from '../util.js';
import { VISITOR_COOKIE } from '../visitors.js';
import { html, icon, lines, renderPage, trusted } from './render.js';

/** @typedef {import('../http/router.js').Context} Context */
/** @typedef {import('./render.js').Site} Site */
/** @typedef {import('../orders.js').PublicTracking} PublicTracking */

const MAX_CODE = 40;

/** Shares its counter with `GET /api/orders/track`: codes must not be guessable by switching between the two. */
const LOOKUP_LIMIT = { limit: 30, windowMs: 60 * 1000 };

/**
 * Handler of `GET /track`.
 * @param {Site} site
 * @returns {import('../http/router.js').Handler}
 */
export function trackPage(site) {
  const { app } = site;
  const countLookup = rateLimit(app.limiter, 'track', LOOKUP_LIMIT, (ctx) => {
    const vid = ctx.cookies[VISITOR_COOKIE];
    return [ctx.ipKey, vid ? `v:${vid.slice(0, 64)}` : null];
  });

  return (ctx) => {
    const typed = ctx.query.get('code');
    if (typed === null) {
      ctx.html(200, renderTrack(site, ctx, {}));
      return;
    }
    const code = typed.trim().slice(0, MAX_CODE);
    // The page belongs to one customer: neither shared caches nor the history of a shared computer should keep it.
    const headers = { 'Cache-Control': 'no-store' };
    if (code === '') {
      ctx.html(400, renderTrack(site, ctx, { code, problem: 'Enter your tracking code.' }), headers);
      return;
    }
    try {
      countLookup(ctx);
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      ctx.html(err.status, renderTrack(site, ctx, { code, problem: err.message }), { ...headers, ...err.headers });
      return;
    }
    const order = app.services.orders.publicTracking(code);
    if (order) ctx.html(200, renderTrack(site, ctx, { code: order.code, order }), headers);
    else {
      const problem = `We could not find an order with the code ${formatCode(code)}. Please compare it with your `
        + 'order confirmation: it has 8 letters and digits, like ABCD-2345.';
      ctx.html(404, renderTrack(site, ctx, { code, problem }), headers);
    }
  };
}

/**
 * @param {Site} site @param {Context} ctx
 * @param {{ code?: string, problem?: string, order?: PublicTracking }} state
 */
function renderTrack(site, ctx, { code = '', problem = '', order }) {
  return renderPage(site, ctx, {
    title: order ? `Order ${order.code}` : 'Track an order',
    description: `See how far your order with ${site.app.config.business.name} is.`,
    path: '/track',
    index: ctx.query.get('code') === null,
    main: html`<section class="section track-page"><div class="wrap narrow">
<h1>${order ? 'Your order' : 'Track an order'}</h1>
${!order && html`<p class="lead">Enter the tracking code from your order confirmation.</p>`}
${order && orderCard(order, site.app.config.business.locale)}
<form class="track-form${order && ' track-form-again'}" method="get" action="/track">
<label for="track-code">${order ? 'Track another order' : 'Tracking code'}</label>
<div class="track-input"><input id="track-code" name="code" type="text" placeholder="ABCD-2345" autocomplete="off"
 autocapitalize="characters" spellcheck="false" maxlength="${MAX_CODE}" required value="${order ? '' : code}"
 aria-describedby="track-error"${problem && trusted(' aria-invalid="true"')}>
<button class="button${order && ' button-quiet'}" type="submit">Show status</button></div>
<p class="field-error" id="track-error"${problem ? trusted(' role="alert"') : trusted(' hidden')}>${problem}</p>
</form>
${problem && html`<p>Lost your code? <a href="/#request">Send us a message</a> and we will look it up for you.</p>`}
</div></section>`,
  });
}

/** @param {number} at @param {string} locale @param {Intl.DateTimeFormatOptions} [options] */
function time(at, locale, options) {
  return html`<time datetime="${nowIso(at)}">${formatDateTime(at, locale, options)}</time>`;
}

/** @param {PublicTracking} order @param {string} locale */
function orderCard(order, locale) {
  const last = order.stageIndex === order.stages.length - 1;
  return html`<article class="card order-card">
<header class="order-head"><div><p class="order-code">${order.code}</p><h2>${order.title}</h2></div>
<p class="badge${order.cancelled ? ' badge-danger' : last && ' badge-ok'}">${order.statusLabel}</p></header>
${order.cancelled && html`<p class="notice">This order was cancelled. If you did not expect this, please <a
 href="/#request">contact us</a>.</p>`}
${order.eta !== null && !order.cancelled && !last && html`<p class="order-eta">${icon('clock')}<span>Expected:
<strong>${time(order.eta, locale, { dateStyle: 'long' })}</strong></span></p>`}
<h3>Progress</h3>
<ol class="stages">${order.stages.map(({ label, reachedAt }, i) => stage(label, {
    reachedAt,
    // A stage that was skipped lies behind the order as well.
    done: reachedAt !== null || i < order.stageIndex,
    current: i === order.stageIndex,
    last: i === order.stages.length - 1,
  }, locale))}</ol>
${order.events.length > 0 && html`<h3>Updates</h3>
<ol class="updates">${order.events.map(({ label, note, at }) => html`<li><p class="update-head"><strong>${
  label}</strong> ${time(at, locale)}</p>${note && html`<p class="update-note">${lines(note)}</p>`}</li>`)}</ol>`}
</article>`;
}

/**
 * @param {string} label @param {{ reachedAt: number | null, done: boolean, current: boolean, last: boolean }} state
 * @param {string} locale
 */
function stage(label, { reachedAt, done, current, last }, locale) {
  const kind = current ? 'stage-current' : done ? 'stage-done' : 'stage-open';
  return html`<li class="stage ${kind}"${current && trusted(' aria-current="step"')}>
<span class="stage-dot" aria-hidden="true">${done && !(current && !last) && icon('check')}</span>
<span class="stage-label">${label}<span class="sr-only"> (${
  current ? 'current stage' : done ? 'done' : 'not reached yet'})</span></span>
${reachedAt !== null && html`<span class="stage-time">${time(reachedAt, locale)}</span>`}</li>`;
}
