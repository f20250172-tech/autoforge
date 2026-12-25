// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig, normalizeConfig } from '../src/config.js';
import { ConfigError } from '../src/util.js';
import { minimalConfig, removeDir, tempDir } from './helpers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The sample business these tests know. The site's own file may describe any business. */
const SAMPLE = path.join(HERE, 'fixtures', 'sample.config.json');
const OWN = path.resolve(HERE, '..', 'site.config.json');

/** @param {string} dotted e.g. `offerings.0.key` @param {unknown} value @returns {any} minimal config with one change */
function withValue(dotted, value) {
  /** @type {any} */
  const config = structuredClone(minimalConfig());
  const parts = dotted.split('.');
  const last = /** @type {string} */ (parts.pop());
  let target = config;
  for (const [i, part] of parts.entries()) {
    target[part] ??= /^\d+$/.test(parts[i + 1] ?? last) ? [] : {};
    target = target[part];
  }
  target[last] = value;
  return config;
}

/** @param {any} config @returns {string[]} */
function problemsOf(config) {
  try {
    normalizeConfig(config);
  } catch (err) {
    assert.ok(err instanceof ConfigError);
    return err.problems;
  }
  return [];
}

test('the configuration of this site is valid, whatever business it describes', () => {
  const config = loadConfig(OWN);
  assert.ok(config.business.name.length > 0);
  assert.ok(config.offerings.length > 0);
  assert.ok(config.orderStages.length >= 2);
  assert.equal(new Set(config.offerings.map((o) => o.key)).size, config.offerings.length);
});

test('the sample is complete, valid and invents no testimonials', () => {
  /** @type {string[]} */
  const warnings = [];
  const config = loadConfig(SAMPLE, { onWarning: (w) => warnings.push(w) });
  assert.deepEqual(warnings, []);
  assert.equal(config.business.name, 'Maple & Oak Workshop');
  assert.equal(config.offerings.length, 5);
  assert.equal(config.process.length, 4);
  assert.equal(config.faq.length, 8);
  assert.deepEqual(config.testimonials, []);
  assert.equal(config.orderStages.length, 6);
  assert.ok(!JSON.stringify(config).includes('…'), 'no placeholders left');
});

test('defaults fill every optional field', () => {
  const config = normalizeConfig({ business: { name: 'Shop', tagline: 'Nice things' }, offerings: [{ key: 'a', name: 'A' }] });
  assert.deepEqual(config.business, {
    name: 'Shop', tagline: 'Nice things', description: '', industry: '', email: '', phone: '', address: '',
    whatsappNumber: '', hours: '', currency: 'USD', locale: 'en',
  });
  assert.deepEqual(config.brand, { primaryColor: '#0f766e', accentColor: '#b45309', logoText: 'Shop' });
  assert.equal(config.hero.headline, 'Nice things');
  assert.deepEqual(config.offerings[0], {
    key: 'a', name: 'A', description: '', priceFrom: null, priceNote: '', leadTime: '', tags: [],
  });
  assert.deepEqual([config.process, config.testimonials, config.faq], [[], [], []]);
  assert.deepEqual(config.orderStages.map((s) => s.key), ['received', 'confirmed', 'in_progress', 'ready', 'shipped', 'delivered']);
  assert.equal(config.chat.enabled, true);
  assert.equal(config.chat.quickReplies.length, 4);
  assert.match(config.chat.greeting, /Assistant from Shop/);
  assert.deepEqual(config.notifications, {
    owner: { newVisitor: 'digest', chatStarted: true, interest: true, order: true, handoff: true },
    customer: { interestConfirmation: true, orderUpdates: true },
  });
  assert.ok(config.legal.consentText.length > 0);
});

test('the result is frozen, independent of the input, and stable when normalised again', () => {
  const input = structuredClone(minimalConfig());
  const before = structuredClone(input);
  const config = normalizeConfig(input);
  assert.deepEqual(input, before);
  assert.throws(() => { /** @type {any} */ (config.orderStages[0]).label = 'x'; }, TypeError);
  assert.deepEqual(normalizeConfig(structuredClone(config)), config);
});

test('values are normalised', () => {
  const config = normalizeConfig({
    business: { name: '  Shop ', whatsappNumber: '+1 (555) 010-0200', currency: 'eur', locale: 'pt-br', address: 'A\r\nB' },
    brand: { primaryColor: '#ABCDEF' },
    offerings: [{ key: 'a', name: 'A', priceFrom: 0, tags: null }],
    chat: { quickReplies: [], enabled: false },
  });
  assert.equal(config.business.name, 'Shop');
  assert.equal(config.business.whatsappNumber, '15550100200');
  assert.equal(config.business.currency, 'EUR');
  assert.equal(config.business.locale, 'pt-BR');
  assert.equal(config.business.address, 'A\nB');
  assert.equal(config.brand.primaryColor, '#abcdef');
  assert.equal(config.offerings[0].priceFrom, 0);
  assert.equal(config.offerings[0].priceNote, 'from');
  assert.deepEqual(config.chat.quickReplies, [], 'an empty list is a choice, not a missing value');
  assert.equal(config.chat.enabled, false);
});

test('each invalid field is reported with its exact path', () => {
  const offering = { key: 'a', name: 'A' };
  const stage = (/** @type {string} */ key) => ({ key, label: 'L', customerMessage: 'M' });
  /** @type {[string, unknown, string?][]} path, value, expected path when it differs */
  const matrix = [
    ['business.name', undefined], ['business.name', 'x'], ['business.name', 'x'.repeat(61)], ['business.name', 7],
    ['business.name', 'a\nb'], ['business.name', 'a\u0000b'], ['business.name', '   '],
    ['business.tagline', 'x'.repeat(91)], ['business.description', 'x'.repeat(401)], ['business.email', 'nobody'],
    ['business.email', 'a"b@c.test'], ['business.phone', 'call us'], ['business.whatsappNumber', '12'],
    ['business.whatsappNumber', '0044 abc'], ['business.whatsappNumber', 15550100200], ['business.currency', 'dollar'],
    ['business.currency', 'U$'], ['business.locale', 'not a locale'], ['business', 'text'], ['business', []],
    ['brand.primaryColor', '#fff'], ['brand.primaryColor', 'red'], ['brand.accentColor', '#12345g'],
    ['brand.primaryColor', '#000000;}body{display:none'], ['hero.headline', 'x'.repeat(121)],
    ['offerings', undefined], ['offerings', []], ['offerings', {}],
    ['offerings', Array.from({ length: 13 }, (_, i) => ({ key: `k${i}`, name: 'N' }))],
    ['offerings.0.key', 'Dining Table'], ['offerings.0.key', undefined], ['offerings.0.name', ''],
    ['offerings.0.priceFrom', '450'], ['offerings.0.priceFrom', -1], ['offerings.0.priceFrom', Infinity],
    ['offerings.0.tags', 'oak'], ['offerings.0.tags.1', 5], ['offerings.0.tags', ['x'.repeat(31)], 'offerings.0.tags.0'],
    ['offerings', [offering, { ...offering }], 'offerings.1.key'],
    ['process', Array(7).fill({ title: 't' })], ['process.0.title', ''], ['testimonials.0.quote', undefined],
    ['faq', Array(21).fill({ q: 'q', a: 'a' })], ['faq.0.q', 1], ['faq.0.a', null],
    ['orderStages', [stage('a'), stage('b')]], ['orderStages', 'abcdefghijk'.split('').map(stage)],
    ['orderStages', [stage('a'), stage('b'), stage('a')], 'orderStages.2.key'],
    ['orderStages', [stage('a'), stage('b'), stage('c1')], 'orderStages.2.key'],
    ['orderStages', [stage('a'), stage('b'), stage('cancelled')], 'orderStages.2.key'],
    ['orderStages', [stage('a'), stage('b'), { ...stage('c'), customerMessage: '{cdoe}' }], 'orderStages.2.customerMessage'],
    ['chat.enabled', 'yes'], ['chat.quickReplies', Array(7).fill('x')], ['chat.quickReplies.0', ''],
    ['chat.greeting', 'x'.repeat(501)], ['notifications.owner.newVisitor', 'hourly'],
    ['notifications.owner.order', 1], ['notifications.customer', true], ['legal.consentText', ['x']],
  ];
  for (const [where, value, expected = where] of matrix) {
    const config = withValue(where, value);
    if (value === undefined) {
      const parent = where.split('.').slice(0, -1).reduce((o, k) => o[k], config);
      delete parent[/** @type {string} */ (where.split('.').at(-1))];
    }
    const wanted = `${expected.replace(/\.(\d+)/g, '[$1]')}:`;
    const problems = problemsOf(config);
    assert.ok(problems.some((p) => p.startsWith(wanted)), `${where} = ${JSON.stringify(value)}: ${JSON.stringify(problems)}`);
  }
});

test('all problems are listed at once', () => {
  const problems = problemsOf({ business: {}, brand: { primaryColor: 'x' }, offerings: [{ key: 'A' }, null] });
  assert.deepEqual(problems.map((p) => p.split(':')[0]), [
    'business.name', 'brand.primaryColor', 'offerings[0].key', 'offerings[0].name', 'offerings[1]', 'offerings[1].key', 'offerings[1].name',
  ]);
});

test('documents that are not objects are refused, inherited keys are not read', () => {
  for (const bad of [null, [], 'x', 5, undefined]) assert.throws(() => normalizeConfig(bad), ConfigError);
  const polluted = JSON.parse('{"business":{"name":"Shop"},"offerings":[{"key":"a","name":"A","__proto__":{"leadTime":"evil"}}]}');
  assert.equal(normalizeConfig(polluted).offerings[0].leadTime, '');
});

test('unknown fields are reported as a warning and dropped', () => {
  /** @type {string[]} */
  const warnings = [];
  const config = normalizeConfig(
    { $schema: 'x', ...minimalConfig({ business: { name: 'Shop', emial: 'x' } }), extra: 1 },
    { onWarning: (w) => warnings.push(w) },
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /business\.emial, extra$/);
  assert.ok(!('extra' in config));
});

test('loadConfig explains missing, broken and invalid files', (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const file = path.join(dir, 'site.config.json');
  assert.throws(() => loadConfig(file), /not found: .*site\.config\.json/);
  assert.throws(() => loadConfig(dir), ConfigError);
  fs.writeFileSync(file, '{ "business": ');
  assert.throws(() => loadConfig(file), /site\.config\.json is not valid JSON/);
  fs.writeFileSync(file, '{}');
  assert.throws(() => loadConfig(file), (/** @type {any} */ e) => e instanceof ConfigError && /site\.config\.json.*business\.name/s.test(e.message));
  fs.writeFileSync(file, `\uFEFF${JSON.stringify(minimalConfig())}`);
  assert.equal(loadConfig(file).business.name, 'Test Shop');
});
