// @ts-check
/**
 * HTML building blocks: the escaping template tag, icons and the layout shared by all public pages.
 *
 * Pages are written with the `html` tag, which escapes every inserted value. Only the result of another `html` (or
 * `trusted`) call is inserted as it is, so forgetting to escape something is not possible.
 */
import { escapeAttr } from '../util.js';
import { canonicalUrl, seoTags } from './seo.js';

/** @typedef {import('../app.js').App} App */
/** @typedef {import('../http/router.js').Context} Context */

/** Markup that must not be escaped again. */
class Html {
  /** @param {string} text */
  constructor(text) {
    this.text = text;
  }

  toString() {
    return this.text;
  }
}

/** @typedef {Html} SafeHtml */

/** Declare fixed markup of our own as safe. Never pass anything that contains data. @param {string} text */
export const trusted = (text) => new Html(text);

/** @param {unknown} value @returns {string} */
function insert(value) {
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(insert).join('');
  if (value === null || value === undefined || value === false || value === true) return '';
  // Safe between tags and inside quoted attributes, the only two places where templates may insert values.
  return escapeAttr(value);
}

/**
 * `html\`<a href="${url}">${label}</a>\``. Attribute values must be quoted; `null`, `undefined` and booleans insert
 * nothing, lists are joined.
 * @param {TemplateStringsArray} strings @param {...unknown} values
 * @returns {SafeHtml}
 */
export function html(strings, ...values) {
  return new Html(strings.reduce((out, text, i) => out + insert(values[i - 1]) + text));
}

/** Text with its line breaks; an empty line starts a paragraph. @param {string} text @returns {SafeHtml} */
export function paragraphs(text) {
  const blocks = text.split(/\n{2,}/).filter((block) => block.trim() !== '');
  return html`${blocks.map((block) => html`<p>${lines(block)}</p>`)}`;
}

/** @param {string} text @returns {SafeHtml} the text with `<br>` for line breaks */
export function lines(text) {
  return html`${text.split('\n').map((line, i) => html`${i > 0 ? trusted('<br>') : ''}${line}`)}`;
}

/** @param {string} email @returns {string} */
export const mailHref = (email) => `mailto:${encodeURIComponent(email).replace(/%40/g, '@')}`;

/** @param {string} phone @returns {string} */
export const phoneHref = (phone) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/** @param {string} number digits @param {string} text @returns {string} */
export const whatsappHref = (number, text) => `https://wa.me/${number}?text=${encodeURIComponent(text)}`;

/* ---------------------------------------------------------------------------------------------- icons */

/** Drawn for a 24×24 box with strokes only. */
const ICONS = Object.freeze({
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  chat: '<path d="M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z"/>',
  mail: '<rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="M4 7.5l8 5.5 8-5.5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  phone: '<path d="M6.5 4h3l1.5 4-2 1.5a11 11 0 0 0 5.5 5.5l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A16 16 0 0 1 4.5 6.2 '
    + '2 2 0 0 1 6.5 4z"/>',
  pin: '<path d="M12 21s7-6.2 7-11.5a7 7 0 1 0-14 0C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
});

/** Decorative icon. @param {keyof typeof ICONS} name */
export const icon = (name) => trusted(
  '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" '
    + `stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`,
);

/* --------------------------------------------------------------------------------------------- layout */

/**
 * @typedef {object} Site everything pages need besides their own data
 * @property {App} app
 * @property {(file: string) => string} asset  address of a file in public/ (or of theme.css) that changes with its
 *   content, so that browsers may keep it for a year
 *
 * @typedef {object} Page
 * @property {string} title         without the business name
 * @property {string} [description] for search engines; default: the business description
 * @property {string} path          address of the page without query, e.g. `/track`
 * @property {boolean} [index]      false keeps the page out of search engines
 * @property {boolean} [home]       the home page: its title starts with the business name
 * @property {SafeHtml} main
 */

/**
 * A complete document.
 * @param {Site} site @param {Context} ctx @param {Page} page
 * @returns {string}
 */
export function renderPage({ app, asset }, ctx, page) {
  const { config } = app;
  const { business, brand, chat } = config;
  const title = page.home ? page.title : `${page.title} · ${business.name}`;
  const canonical = canonicalUrl(app, ctx, page.path);
  const document = html`<!doctype html>
<html lang="${business.locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${seoTags(config, { ...page, title, canonical })}
<meta name="theme-color" content="${brand.primaryColor}">
<link rel="icon" href="${asset('favicon.svg')}" type="image/svg+xml">
<link rel="stylesheet" href="${asset('theme.css')}">
<link rel="stylesheet" href="${asset('css/site.css')}">
<script src="${asset('js/site.js')}" defer></script>
${chat.enabled && html`<script src="${asset('js/chat-widget.js')}" defer></script>`}
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
${siteHeader(config, page)}
<main id="main" tabindex="-1">
${page.main}
</main>
${siteFooter(app)}
${chat.enabled && html`<div id="support-chat" data-business="${business.name}" data-assistant="${chat.assistantName}"
 data-greeting="${chat.greeting}" data-replies="${JSON.stringify(chat.quickReplies)}"></div>`}
</body>
</html>
`;
  return document.text;
}

/** @param {App['config']} config @param {Page} page */
function siteHeader({ brand, hero, process, faq }, page) {
  const links = [
    ['/#offerings', 'What we offer'],
    process.length > 0 && ['/#process', 'How it works'],
    faq.length > 0 && ['/#faq', 'Questions'],
    ['/#contact', 'Contact'],
    ['/track', 'Track an order'],
  ].filter(Array.isArray);
  const list = links.map(([href, label]) => html`<li><a href="${href}"${
    href === page.path && trusted(' aria-current="page"')}>${label}</a></li>`);
  return html`<header class="site-header">
<div class="wrap header-row">
<a class="logo" href="/"${page.home && trusted(' aria-current="page"')}><span class="logo-mark" aria-hidden="true">${
  initial(brand.logoText)}</span><span class="logo-text">${brand.logoText}</span></a>
<nav class="nav-wide" aria-label="Main"><ul>${list}</ul></nav>
<a class="button button-small header-cta" href="/#request">${hero.ctaLabel}</a>
<details class="nav-menu"><summary aria-label="Menu">${icon('menu')}</summary>
<nav aria-label="Main, small screens"><ul>${list}<li><a href="/#request">${hero.ctaLabel}</a></li></ul></nav></details>
</div>
</header>`;
}

/** @param {App} app */
function siteFooter({ config, clock }) {
  const { business } = config;
  return html`<footer class="site-footer">
<div class="wrap footer-row">
<div><p class="footer-name">${business.name}</p>${business.tagline && html`<p>${business.tagline}</p>`}</div>
<nav aria-label="Footer"><ul>
<li><a href="/#request">Contact us</a></li>
<li><a href="/track">Track an order</a></li>
<li><a href="/privacy">Privacy</a></li>
</ul></nav>
<p class="footer-legal">© ${new Date(clock.now()).getFullYear()} ${business.name}</p>
</div>
</footer>`;
}

/** First letter or digit, for the square next to the logo text. @param {string} text */
export function initial(text) {
  return (/[\p{L}\p{N}]/u.exec(text)?.[0] ?? '•').toLocaleUpperCase('en');
}

/**
 * Page for an address that does not exist and for errors (router.setErrorPage).
 * @param {Site} site @param {Context} ctx @param {{ status: number, message: string }} error
 * @returns {string}
 */
export function renderErrorPage(site, ctx, { status, message }) {
  const missing = status === 404;
  const title = missing ? 'Page not found' : status === 429 ? 'Please wait a moment' : 'Something went wrong';
  return renderPage(site, ctx, {
    title,
    path: '',
    index: false,
    main: html`<section class="section message-page"><div class="wrap narrow">
<p class="eyebrow">Error ${status}</p>
<h1>${title}</h1>
<p class="lead">${missing
    ? 'The page may have moved, or the address has a typing mistake.' : message}</p>
<p class="button-row"><a class="button" href="/">Go to the home page</a>
<a class="button button-quiet" href="/track">Track an order</a></p>
</div></section>`,
  });
}
