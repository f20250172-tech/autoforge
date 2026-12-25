// @ts-check
/**
 * Public pages and static files (SPEC §5, §13): `/`, `/track`, `/privacy`, `/interest` (the form without JavaScript),
 * `/theme.css`, `/favicon.svg`, `/robots.txt`, `/sitemap.xml`, `/assets/*`, `/admin/*` and the HTML error page.
 */
import fs from 'node:fs';
import path from 'node:path';
import { staticFiles } from '../http/static.js';
import { errorMessage, readTextFile, sha256 } from '../util.js';
import { renderHome } from './home.js';
import { renderPrivacy } from './privacy.js';
import { renderErrorPage } from './render.js';
import { submitForm } from './request-form.js';
import { robotsTxt, sitemapXml } from './seo.js';
import { renderThemeCss, textOn } from './theme.js';
import { trackPage } from './track.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../http/router.js').Context} Context */

/** Files of public/ that pages link to. */
const LINKED_FILES = Object.freeze(['css/site.css', 'js/site.js', 'js/chat-widget.js']);

/** Marks the icon that comes with the site; only this one is painted in the brand colours. */
const ICON_MARKER = '<!-- brand colours -->';

/** @param {string | Uint8Array} content */
const fingerprint = (content) => sha256(content).slice(0, 12);

/**
 * Generated text with an ETag, kept by browsers for a year when the address carries its fingerprint.
 * @param {string} body @param {string} type
 * @returns {import('../http/router.js').Handler}
 */
function generated(body, type) {
  const version = fingerprint(body);
  const etag = `"${version}"`;
  return (ctx) => {
    const headers = {
      ETag: etag,
      'Cache-Control': ctx.query.get('v') === version ? 'public, max-age=31536000, immutable' : 'no-cache',
    };
    const sent = String(ctx.req.headers['if-none-match'] ?? '');
    const known = sent.split(',').map((tag) => tag.trim().replace(/^W\//, ''));
    if (known.includes(etag) || known.includes('*')) {
      ctx.res.writeHead(304, headers).end();
      return;
    }
    ctx.send(200, body, type, headers);
  };
}

/** @param {string} publicDir @param {App['config']['brand']} brand @returns {string} */
function readIcon(publicDir, brand) {
  const svg = readTextFile(path.join(publicDir, 'favicon.svg'));
  if (!svg.includes(ICON_MARKER)) return svg; // the owner's own logo
  const onBrand = textOn(brand.primaryColor);
  return svg.replace(/#0f766e|#fefefe/g, (color) => (color === '#0f766e' ? brand.primaryColor : onBrand));
}

/**
 * Registers the pages.
 * @param {App} app
 */
export function install(app) {
  const { router, config, log } = app;
  const publicDir = path.join(app.rootDir, 'public');
  const themeCss = renderThemeCss(config.brand);
  /** @type {string} */
  let icon = '';
  /** @type {Map<string, string>} */
  const versions = new Map([['theme.css', fingerprint(themeCss)]]);
  // A missing file spoils the looks, not the site: customers must still be able to write.
  try {
    icon = readIcon(publicDir, config.brand);
    versions.set('favicon.svg', fingerprint(icon));
    for (const file of LINKED_FILES) {
      versions.set(file, fingerprint(fs.readFileSync(path.join(publicDir, ...file.split('/')))));
    }
  } catch (err) {
    log.error(`Files of the web site are missing. Restore the folder "public": ${errorMessage(err)}`);
  }

  /** @type {import('./render.js').Site} */
  const site = {
    app,
    asset: (file) => `${file.includes('/') ? '/assets/' : '/'}${file}?v=${versions.get(file) ?? app.version}`,
  };

  router.get('/', (ctx) => ctx.html(200, renderHome(site, ctx)));
  router.get('/track', trackPage(site));
  router.get('/privacy', (ctx) => ctx.html(200, renderPrivacy(site, ctx)));
  router.post('/interest', submitForm(site));
  // Somebody reloads or bookmarks the confirmation page.
  router.get('/interest', (ctx) => ctx.redirect('/#request'));

  router.get('/theme.css', generated(themeCss, 'text/css; charset=utf-8'));
  if (icon) {
    router.get('/favicon.svg', generated(icon, 'image/svg+xml; charset=utf-8'));
    router.get('/favicon.ico', (ctx) => ctx.redirect('/favicon.svg', 302));
  }
  router.get('/robots.txt', (ctx) => ctx.text(200, robotsTxt(app), { 'Cache-Control': 'no-cache' }));
  router.get('/sitemap.xml', (ctx) => (
    ctx.send(200, sitemapXml(app), 'application/xml; charset=utf-8', { 'Cache-Control': 'no-cache' })));

  router.get('/assets/*', staticFiles({ root: publicDir, index: null }));
  router.get('/admin/*', staticFiles({ root: path.join(app.rootDir, 'admin') }));
  router.setErrorPage((ctx, error) => renderErrorPage(site, ctx, error));
}
