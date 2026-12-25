// @ts-check
/**
 * What search engines and link previews read: meta tags, LocalBusiness data, robots.txt and sitemap.xml.
 */
import { escapeHtml } from '../util.js';
import { html, trusted } from './render.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../http/router.js').Context} Context */

/** Pages listed in the sitemap. */
const PUBLIC_PATHS = Object.freeze(['/', '/track', '/privacy']);

const MAX_DESCRIPTION = 160;

/**
 * Official address of a page. Without PUBLIC_URL the app only knows its local address; telling search engines that a
 * site reached through a tunnel or a domain "really" lives at localhost would remove it from their index.
 * @param {App} app @param {Context} ctx @param {string} path '' for pages without an address of their own
 * @returns {string} '' when it is not known
 */
export function canonicalUrl(app, ctx, path) {
  if (!path) return '';
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(ctx.req.headers.host ?? '');
  return app.env.explicit.includes('PUBLIC_URL') || isLocal ? app.publicUrl + path : '';
}

/** @param {string} text @param {number} max @returns {string} one line, cut between words */
function shorten(text, max) {
  const line = text.replace(/\s+/g, ' ').trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1).toWellFormed().replace(/\uFFFD$/, '');
  return `${cut.replace(/\s+\S*$/, '') || cut}…`;
}

/**
 * @param {App['config']} config
 * @param {{ title: string, canonical: string, description?: string, index?: boolean, home?: boolean }} page
 */
export function seoTags(config, page) {
  const { business } = config;
  const text = page.description || business.description || business.tagline || config.hero.subheadline
    || `${business.name}: ${config.offerings.map((o) => o.name).join(', ')}`;
  const description = shorten(text, MAX_DESCRIPTION);
  return html`<meta name="description" content="${description}">
${page.index === false && html`<meta name="robots" content="noindex">
`}${page.canonical && html`<link rel="canonical" href="${page.canonical}">
<meta property="og:url" content="${page.canonical}">
`}<meta property="og:type" content="website">
<meta property="og:site_name" content="${business.name}">
<meta property="og:title" content="${page.title}">
<meta property="og:description" content="${description}">
<meta property="og:locale" content="${business.locale.replace(/-/g, '_')}">
<meta name="twitter:card" content="summary">
${page.home && jsonLd(localBusiness(config, page.canonical))}`;
}

/**
 * schema.org description of the business. Fields the owner left empty are left out.
 * @param {App['config']} config @param {string} url
 * @returns {Record<string, unknown>}
 */
export function localBusiness({ business, offerings, chat }, url) {
  /** @type {Record<string, unknown>} */
  const data = {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    name: business.name,
    slogan: business.tagline,
    description: business.description,
    url,
    email: business.email,
    telephone: business.phone,
    address: business.address.replace(/\n/g, ', '),
    makesOffer: offerings.map((offering) => ({
      '@type': 'Offer',
      itemOffered: { '@type': 'Service', name: offering.name, ...(offering.description
        ? { description: offering.description } : {}) },
      ...(offering.priceFrom === null ? {} : {
        priceSpecification: {
          '@type': 'PriceSpecification', minPrice: offering.priceFrom, priceCurrency: business.currency,
        },
      }),
    })),
    ...(chat.enabled && url ? {
      contactPoint: { '@type': 'ContactPoint', contactType: 'customer support', url },
    } : {}),
  };
  return Object.fromEntries(Object.entries(data).filter(([, value]) => value !== ''));
}

/**
 * Data block for search engines. Entities are not decoded inside a script element, so "<" is written as a JSON escape:
 * otherwise a text containing "</script>" would end the element.
 * @param {unknown} data
 */
export function jsonLd(data) {
  const json = JSON.stringify(data).replace(/[<>&\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return trusted(`<script type="application/ld+json">${json}</script>`);
}

/** @param {App} app @returns {string} */
export function robotsTxt(app) {
  return `User-agent: *
Disallow: /admin/
Disallow: /api/
Disallow: /interest

Sitemap: ${app.publicUrl}/sitemap.xml
`;
}

/** @param {App} app @returns {string} */
export function sitemapXml(app) {
  const urls = PUBLIC_PATHS.map((path) => `  <url><loc>${escapeHtml(app.publicUrl + path)}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`;
}
