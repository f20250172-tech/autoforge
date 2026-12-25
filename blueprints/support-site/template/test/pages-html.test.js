// @ts-check
/** Public pages: content, escaping, SEO data, theme, static files. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { html, trusted } from '../src/pages/render.js';
import { contrast, mix, readableShade, textOn, themeColors } from '../src/pages/theme.js';
import { loginAsAdmin, minimalConfig, startTestApp } from './helpers.js';

const EVIL = `<script>alert(1)</script>"'\`</script><!--`;
const HOSTILE = minimalConfig({
  business: { name: EVIL, tagline: EVIL, description: `${EVIL}\nline two`, address: `${EVIL}\nCity`, hours: EVIL,
    email: 'a&b@shop.example', phone: '+1 (555) 010-0200', whatsappNumber: '15550100200', locale: 'de-CH',
    currency: 'CHF' },
  brand: { logoText: EVIL },
  hero: { headline: EVIL, subheadline: EVIL, ctaLabel: `<b>"go"`, secondaryCtaLabel: `<i>'x'` },
  offerings: [{ key: 'table', name: EVIL, description: EVIL, priceFrom: 1234.5, priceNote: 'ab', leadTime: '<u>3 w</u>',
    tags: [`<s>"t"`] }],
  process: [{ title: EVIL, text: EVIL }],
  testimonials: [{ quote: EVIL, name: EVIL, role: EVIL }],
  faq: [{ q: EVIL, a: `${EVIL}\n\nsecond` }],
  orderStages: ['a', 'b', 'c'].map((key) => ({ key, label: `<em>"${key}"` })),
  chat: { assistantName: `<b>"M"`, greeting: EVIL, quickReplies: [`"><img src=x>`] },
  legal: { consentText: EVIL, privacyContact: `javascript:alert(1)//<b>"` },
});

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startTestApp>[0]} [options] */
async function start(t, options) {
  const site = await startTestApp(options);
  t.after(site.close);
  return site;
}

/** Undo the escaping of attributes and text. @param {string} text */
const decode = (text) => text.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

test('html tag: values are escaped, nested markup is not, empty values vanish', () => {
  const list = ['<a>', 'b"'].map((x) => html`<li title="${x}">${x}</li>`);
  assert.equal(String(html`<ul>${list}</ul>${null}${undefined}${false}${true}${0}`),
    '<ul><li title="&lt;a&gt;">&lt;a&gt;</li><li title="b&quot;">b&quot;</li></ul>0');
  assert.equal(String(html`${trusted('<br>')}${{ text: '<x>' }}`), '<br>[object Object]');
});

test('every text of the configuration is escaped on every page', async (t) => {
  const site = await start(t, { config: HOSTILE });
  const { orders, customers } = site.app.services;
  const customer = customers.upsertByContact({ name: EVIL, email: 'x@y.example' });
  const order = orders.createOrder({ customerId: customer.id, title: EVIL, by: 'admin' });
  orders.setStatus(order.id, 'b', { note: `${EVIL}\nmore`, by: 'admin' });
  for (const address of ['/', '/track', `/track?code=${order.code}`, '/privacy', '/nope', '/%3Cscript%3E',
    `/track?code=${encodeURIComponent(EVIL)}`, `/?offering=${encodeURIComponent(EVIL)}`]) {
    const { text } = await site.request('GET', address);
    // Our own scripts have a src or are the JSON data block; nothing else may open a script element.
    const scripts = text.match(/<script[^>]*>/g) ?? [];
    for (const tag of scripts) {
      assert.match(tag, /^<script (src="\/assets\/js\/|type="application\/ld\+json")/, address);
    }
    assert.ok(!/<(b|i|u|s|em|img)[\s>]/.test(text), address);
    assert.ok(!/<[^>]+\son[a-z]+=|<[^>]+\sstyle=|javascript:alert\(1\)[^<]*">/i.test(text), address);
    assert.ok(!text.includes('<!--'), address);
    assert.match(text, /^<!doctype html>\n<html lang="de-CH">/);
    assert.match(text, /&lt;script&gt;alert\(1\)/);
  }
  assert.deepEqual(site.errors(), []);
});

test('home page: SEO tags and structured data', async (t) => {
  const site = await start(t, { config: HOSTILE, env: { PUBLIC_URL: 'https://shop.example' } });
  const { text, headers } = await site.request('GET', '/');
  assert.match(String(headers['content-security-policy']), /script-src 'self'/);
  assert.match(text, /<link rel="canonical" href="https:\/\/shop\.example\/">/);
  for (const name of ['og:title', 'og:description', 'og:url', 'og:type', 'og:site_name']) {
    assert.match(text, new RegExp(`<meta property="${name}" content="[^"]+">`), name);
  }
  const description = decode(/<meta name="description" content="([^"]*)">/.exec(text)?.[1] ?? '');
  assert.ok(description.startsWith('<script>') && description.length <= 160 && !description.includes('\n'));

  const blocks = [...text.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)];
  assert.equal(blocks.length, 1);
  assert.ok(!blocks[0][1].includes('<'));
  const data = JSON.parse(blocks[0][1]);
  assert.deepEqual([data['@type'], data.name, data.url, data.telephone],
    ['LocalBusiness', EVIL, 'https://shop.example/', '+1 (555) 010-0200']);
  assert.equal(data.makesOffer[0].priceSpecification.minPrice, 1234.5);
  assert.match(decode(text), /ab CHF.1[’']234[.]50/, 'price in the configured locale');
  assert.match(text, /href="tel:\+15550100200"/);
  assert.match(text, /href="mailto:a%26b@shop\.example"/);
});

test('an unknown public address is not announced to search engines', async (t) => {
  const site = await start(t);
  const local = await site.request('GET', '/');
  assert.match(local.text, new RegExp(`rel="canonical" href="${site.app.publicUrl}/"`));
  const tunnel = await site.request('GET', '/', { headers: { host: 'random.trycloudflare.com' } });
  assert.doesNotMatch(tunnel.text, /canonical|localhost/);
});

test('sections without content are left out', async (t) => {
  const site = await start(t, { config: minimalConfig({ chat: { enabled: false } }) });
  const { text } = await site.request('GET', '/');
  for (const id of ['process', 'testimonials', 'faq', 'support-chat']) {
    assert.ok(!text.includes(`id="${id}"`) && !text.includes(`#${id}"`), id);
  }
  assert.doesNotMatch(text, /chat-widget|tel:|mailto:|wa\.me|<h3>Contact|undefined|null|\[object/);
  for (const id of ['offerings', 'request', 'contact']) assert.ok(text.includes(`id="${id}"`), id);
  assert.match(text, /href="\/\?offering=table#request-card"\s+data-offering="table"/);
});

test('ids are unique and every reference has its target', async (t) => {
  const site = await start(t, { config: HOSTILE });
  for (const address of ['/', '/track', '/privacy']) {
    const { text } = await site.request('GET', address);
    const ids = [...text.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, address);
    for (const [, attribute, value] of text.matchAll(/\s(for|aria-describedby|aria-labelledby)="([^"]+)"/g)) {
      for (const id of value.split(' ')) assert.ok(ids.includes(id), `${address}: ${attribute} ${id}`);
    }
    for (const [, id] of text.matchAll(/href="\/?#([^"]+)"/g)) {
      if (address === '/') assert.ok(ids.includes(id), `link to #${id}`);
    }
    assert.equal((text.match(/<h1/g) ?? []).length, 1);
  }
});

test('the offering of the address is preselected', async (t) => {
  const site = await start(t);
  assert.match((await site.request('GET', '/?offering=table')).text, /<option value="table" selected>/);
  assert.doesNotMatch((await site.request('GET', '/?offering=sofa')).text, / selected/);
});

test('privacy page names services only while they are used, and the right contact', async (t) => {
  const plain = await start(t);
  const { text } = await plain.request('GET', '/privacy');
  assert.match(text, /cookie called &quot;vid&quot;|cookie called/);
  assert.doesNotMatch(text, /AI service|Meta|CallMeBot|e-mail provider/);
  assert.match(text, /the form on our home page/);
  const full = await start(t, {
    config: minimalConfig({ business: { name: 'Shop', email: 'info@shop.example' },
      legal: { privacyContact: 'privacy@shop.example' } }),
    env: { AI_BASE_URL: 'http://localhost:3001/v1', WHATSAPP_DRIVER: 'callmebot', SMTP_HOST: 'mail.example' },
  });
  const other = (await full.request('GET', '/privacy')).text;
  assert.match(other, /AI service/);
  assert.match(other, /CallMeBot/);
  assert.match(other, /e-mail provider/);
  assert.match(other, /href="mailto:privacy@shop\.example"/);
});

test('robots.txt and sitemap.xml use the public address', async (t) => {
  const site = await start(t, { env: { PUBLIC_URL: 'https://shop.example/a&b' } });
  const robots = await site.request('GET', '/robots.txt');
  assert.match(robots.text, /^Disallow: \/admin\/$/m);
  assert.match(robots.text, /^Sitemap: https:\/\/shop\.example\/a&b\/sitemap\.xml$/m);
  const map = await site.request('GET', '/sitemap.xml');
  assert.match(String(map.headers['content-type']), /xml/);
  assert.deepEqual([...map.text.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]),
    ['/', '/track', '/privacy'].map((p) => `https://shop.example/a&amp;b${p}`));
});

test('error pages: HTML for people, JSON for programs, no internals', async (t) => {
  const site = await start(t, { setup: (app) => app.router.get('/boom', () => { throw new Error('secret detail'); }) });
  const missing = await site.request('GET', '/no/such/page');
  assert.equal(missing.status, 404);
  assert.match(missing.text, /Page not found/);
  assert.match(missing.text, /name="robots" content="noindex"/);
  const broken = await site.request('GET', '/boom');
  assert.equal(broken.status, 500);
  assert.match(broken.text, /Something went wrong/);
  assert.doesNotMatch(broken.text, /secret detail/);
  assert.equal((await site.request('GET', '/api/none')).json.error.code, 'not_found');
});

/* ------------------------------------------------------------------------------------------------ theme */

const COLOURS = ['#000000', '#ffffff', '#0f766e', '#b45309', '#ffff00', '#ff0000', '#00ff00', '#0000ff', '#777777',
  '#767676', '#808080', '#0b1f3a', '#fef9c3', '#ff69b4', '#8b8b00', '#757575', '#7f7f7f', '#e11d48'];

test('contrast follows WCAG', () => {
  assert.equal(contrast('#000000', '#ffffff'), 21);
  assert.equal(contrast('#123456', '#123456'), 1);
  assert.ok(Math.abs(contrast('#777777', '#ffffff') - 4.478) < 0.01);
  assert.equal(mix('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(textOn('#0f766e'), '#ffffff');
  assert.ok(contrast(readableShade('#ffff00', ['#ffffff']), '#ffffff') >= 4.5);
});

test('any pair of brand colours gives readable text in both themes', () => {
  /** @type {[string, string][]} text and background, as used in site.css */
  const pairs = [['ink', 'page'], ['ink', 'surface'], ['ink', 'subtle'], ['ink', 'brand-tint'], ['muted', 'page'],
    ['muted', 'surface'], ['muted', 'subtle'], ['muted', 'brand-tint'], ['on-brand', 'brand'],
    ['on-brand', 'brand-hover'], ['on-accent', 'accent'], ['brand-ink', 'page'], ['brand-ink', 'surface'],
    ['brand-ink', 'subtle'], ['brand-ink', 'brand-tint'], ['accent-ink', 'accent-tint'], ['accent-ink', 'page'],
    ['accent-ink', 'brand-tint'], ['danger', 'surface'], ['danger', 'danger-tint'], ['ink', 'danger-tint'],
    ['page', 'danger'], ['ok', 'surface']];
  for (const primaryColor of COLOURS) {
    for (const accentColor of COLOURS) {
      for (const theme of /** @type {const} */ (['light', 'dark'])) {
        const c = themeColors({ primaryColor, accentColor }, theme);
        for (const [text, background] of pairs) {
          const ratio = contrast(c[text], c[background]);
          const where = `${primaryColor}/${accentColor} ${theme}: ${text} on ${background}`;
          assert.ok(ratio >= 4.5, `${where} ${ratio.toFixed(2)}`);
        }
        for (const shape of ['brand-edge', 'control']) {
          assert.ok(contrast(c[shape], c.surface) >= 3, `${theme} ${shape}`);
        }
      }
    }
  }
});

test('theme.css and favicon.svg: brand colours, ETag, long life only with the right fingerprint', async (t) => {
  const config = minimalConfig({ brand: { primaryColor: '#fefefe', accentColor: '#123456' } });
  const site = await start(t, { config });
  const page = (await site.request('GET', '/')).text;
  for (const name of ['theme.css', 'favicon.svg']) {
    const address = new RegExp(`href="(/${name.replace('.', '\\.')}\\?v=[0-9a-f]+)"`).exec(page)?.[1] ?? '';
    const res = await site.request('GET', address);
    assert.equal(res.status, 200);
    assert.match(res.text, /#fefefe/);
    assert.match(String(res.headers['cache-control']), /immutable/);
    assert.equal((await site.request('GET', `/${name}?v=1`)).headers['cache-control'], 'no-cache');
    const again = await site.request('GET', `/${name}`, { headers: { 'if-none-match': String(res.headers.etag) } });
    assert.deepEqual([again.status, again.text], [304, '']);
  }
  assert.match((await site.request('GET', '/theme.css')).text, /prefers-color-scheme: dark/);
  assert.match((await site.request('GET', '/favicon.svg')).text, /rx="8" fill="#fefefe".*fill="#17202b"/s);
});

test('no colours outside theme.css and no requests to other hosts', () => {
  const css = fs.readFileSync(new URL('../public/css/site.css', import.meta.url), 'utf8').replace(/\/\*.*?\*\//gs, '');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\s*[;,)]|rgba?\(|url\(|@import|https?:/i);
  const defined = themeColors({ primaryColor: '#0f766e', accentColor: '#b45309' }, 'light');
  for (const [, name] of css.matchAll(/var\(--([a-z-]+)/g)) {
    assert.ok(name in defined || css.includes(`--${name}:`), `--${name} is not defined`);
  }
});

/* ----------------------------------------------------------------------------------------- static files */

test('static files are mounted and confined to their folders', async (t) => {
  const site = await start(t);
  const page = (await site.request('GET', '/')).text;
  const linked = [...page.matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  assert.equal(linked.length, 3);
  for (const address of linked) {
    const res = await site.request('GET', address);
    assert.deepEqual([res.status, res.headers['cache-control']], [200, 'public, max-age=31536000, immutable'], address);
  }
  for (const base of ['/assets/', '/admin/']) {
    for (const attack of ['../package.json', '%2e%2e/package.json', '..%2f..%2fpackage.json', '..%5cpackage.json',
      'css/../../server.js', '%2e%2e%2fsite.config.json', '..%2f.env', '%00', 'css']) {
      const res = await site.request('GET', base + attack);
      assert.ok(res.status === 404 || res.status === 400, `${base}${attack}: ${res.status}`);
      assert.doesNotMatch(res.text, /"scripts"|createApp|"offerings":/, attack);
    }
  }
  assert.equal((await site.request('GET', '/assets/')).status, 404, 'no listing');
  const admin = await site.request('GET', '/admin');
  assert.deepEqual([admin.status, admin.headers.location], [308, '/admin/']);
  const hasAdmin = fs.existsSync(path.join(site.app.rootDir, 'admin', 'index.html'));
  assert.equal((await site.request('GET', '/admin/')).status, hasAdmin ? 200 : 404);
  const session = await loginAsAdmin(site);
  assert.equal((await site.request('GET', '/admin/api/me', session)).status, 200, 'the files do not hide the API');
});
