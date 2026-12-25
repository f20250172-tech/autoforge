// @ts-check
/** The country code: what the form says about it, and the reminder for the owner on the admin start page. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginAsAdmin, startTestApp, waitUntil } from './helpers.js';

/** As much of a page as the overview needs. */
class FakeNode {
  /** @param {string} tag */
  constructor(tag) {
    this.tag = tag;
    /** @type {(FakeNode | string)[]} */
    this.children = [];
    /** @type {Record<string, string>} */
    this.attributes = {};
    this.dataset = {};
  }

  /** @param {string} name @param {string} value */
  setAttribute(name, value) { this.attributes[name] = value; }

  addEventListener() {}

  /** @param {...(FakeNode | string)} nodes */
  append(...nodes) { this.children.push(...nodes); }

  replaceChildren() { this.children = []; }

  /** @returns {string} */
  get text() { return this.children.map((child) => (typeof child === 'string' ? child : child.text)).join(' '); }
}

test('the request form asks for the country code', async (t) => {
  const site = await startTestApp({});
  t.after(site.close);
  const page = (await site.request('GET', '/')).text;
  const hint = /id="hint-phone">(.*?)<\/p>/s.exec(page)?.[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');
  assert.equal(hint, 'Please include the country code, for example +1 555 010 0200');
});

test('"Getting started" asks for the country code while none is set', async (t) => {
  const site = await startTestApp({});
  t.after(site.close);
  const admin = await loginAsAdmin(site);
  const globals = /** @type {any} */ (globalThis);
  const before = { document: globals.document, Node: globals.Node, fetch: globals.fetch };
  t.after(() => Object.assign(globals, before));
  const create = (/** @type {unknown} */ _space, /** @type {string} */ tag) => new FakeNode(tag);
  Object.assign(globals, {
    Node: FakeNode,
    document: { addEventListener() {}, createElement: (/** @type {string} */ tag) => new FakeNode(tag),
      createElementNS: create },
    fetch: async (/** @type {string} */ path) => {
      const res = await site.request('GET', new URL(path, `${site.url}/admin/`).pathname, admin);
      return new Response(res.text, { status: res.status });
    },
  });
  const { overviewView } = await import(new URL('../admin/js/views/overview.js', import.meta.url).href);
  const overview = (await site.request('GET', '/admin/api/overview', admin)).json;
  const show = () => overviewView({
    overview, onOverview() {}, refreshOverview: async () => {}, signal: new AbortController().signal,
  }).el;

  const open = show();
  await waitUntil(() => open.text.includes('Enter your country code'));
  assert.match(open.text, /refuses phone numbers that customers type without one/);
  assert.doesNotMatch(open.text, /Enter your country code\s+\(done\)/);

  site.app.settings.setMany({ 'whatsapp.defaultCountry': '44' });
  const done = show();
  await waitUntil(() => /Enter your country code\s+\(done\)/.test(done.text));
  assert.doesNotMatch(done.text, /refuses phone numbers/);
});
