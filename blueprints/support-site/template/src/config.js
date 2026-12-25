// @ts-check
/**
 * Business content: load, validate and normalise `site.config.json` (SPEC §2.1).
 *
 * The result always has every field, so pages and services never test for missing keys: optional texts are '',
 * an unknown price is `null`, optional lists are []. Validation reports all problems at once with their field paths.
 */
import { ConfigError, deepFreeze, errorMessage, isPlainObject, readTextFile } from './util.js';

/**
 * @typedef {{ key: string, name: string, description: string, priceFrom: number | null, priceNote: string,
 *   leadTime: string, tags: string[] }} Offering
 * @typedef {{ key: string, label: string, customerMessage: string }} OrderStage
 * @typedef {{ quote: string, name: string, role: string }} Testimonial
 *
 * @typedef {object} SiteConfig
 * @property {{ name: string, tagline: string, description: string, industry: string, email: string, phone: string,
 *   address: string, whatsappNumber: string, hours: string, currency: string, locale: string }} business
 *   `whatsappNumber` is digits only
 * @property {{ primaryColor: string, accentColor: string, logoText: string }} brand
 * @property {{ headline: string, subheadline: string, ctaLabel: string, secondaryCtaLabel: string }} hero
 * @property {Offering[]} offerings
 * @property {{ title: string, text: string }[]} process
 * @property {Testimonial[]} testimonials
 * @property {{ q: string, a: string }[]} faq
 * @property {OrderStage[]} orderStages
 * @property {{ enabled: boolean, assistantName: string, greeting: string, quickReplies: string[],
 *   handoffMessage: string, tone: string }} chat
 * @property {{ owner: { newVisitor: 'instant' | 'digest' | 'off', chatStarted: boolean, interest: boolean,
 *   order: boolean, handoff: boolean },
 *   customer: { interestConfirmation: boolean, orderUpdates: boolean } }} notifications
 * @property {{ consentText: string, privacyContact: string }} legal
 */

/** Placeholders allowed in `orderStages[].customerMessage`. */
export const MESSAGE_PLACEHOLDERS = Object.freeze(['code', 'name', 'business', 'status', 'link']);

/** Order status that exists besides the configured stages. */
export const CANCELLED = 'cancelled';

const DEFAULT_STAGES = [
  { key: 'received', label: 'Order received', customerMessage: 'We have received your order {code}.' },
  { key: 'confirmed', label: 'Confirmed', customerMessage: 'Your order {code} is confirmed.' },
  { key: 'in_progress', label: 'In progress', customerMessage: 'We are working on your order {code}.' },
  { key: 'ready', label: 'Ready', customerMessage: 'Your order {code} is ready.' },
  { key: 'shipped', label: 'On its way', customerMessage: 'Your order {code} is on its way.' },
  { key: 'delivered', label: 'Delivered', customerMessage: 'Your order {code} was delivered. Thank you!' },
];

const DEFAULT_QUICK_REPLIES = ['What do you offer?', 'Get a quote', 'Track my order', 'Talk to a person'];

/** @typedef {{ max: number, min?: number, required?: boolean, fallback?: string, multiline?: boolean }} TextRule */

/**
 * @param {unknown} value
 * @param {TextRule} rule lengths are counted in characters, not UTF-16 units
 * @param {(message: string) => void} fail
 * @returns {string} trimmed text, or the fallback when it is missing or blank
 */
function readText(value, rule, fail) {
  const fallback = rule.fallback ?? '';
  const min = rule.min ?? 1;
  if (value !== undefined && value !== null && typeof value !== 'string') {
    fail('must be text');
    return fallback;
  }
  const text = (value ?? '').replace(/\r\n?/g, '\n').trim();
  if (text === '') {
    if (rule.required) fail(`is required (${min}–${rule.max} characters)`);
    return fallback;
  }
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) fail('must not contain control characters');
  if (!rule.multiline && /[\n\t]/.test(text)) fail('must be a single line');
  const length = [...text].length;
  if (length > rule.max || length < min) fail(`must be ${min}–${rule.max} characters long (it has ${length})`);
  return text;
}

/** Reads the fields of one JSON object and records every problem with its full path. */
class Section {
  /**
   * @param {unknown} value @param {string} path '' for the document itself
   * @param {string[]} problems @param {string[]} unknown receives paths of keys nobody read
   */
  constructor(value, path, problems, unknown) {
    this.path = path;
    this.problems = problems;
    this.unknown = unknown;
    /** @type {Set<string>} */
    this.seen = new Set();
    if (value !== undefined && value !== null && !isPlainObject(value)) {
      problems.push(`${path || 'the document'}: must be an object`);
    }
    /** @type {Record<string, unknown>} */
    this.data = isPlainObject(value) ? value : {};
  }

  /** @param {string} key */
  at(key) {
    return this.path ? `${this.path}.${key}` : key;
  }

  /** @param {string} key @returns {any} `undefined` for missing and null values */
  raw(key) {
    this.seen.add(key);
    return (Object.hasOwn(this.data, key) ? this.data[key] : undefined) ?? undefined;
  }

  /** @param {string} key @param {string} message */
  fail(key, message) {
    this.problems.push(`${this.at(key)}: ${message}`);
  }

  /**
   * @param {string} key
   * @param {TextRule} rule
   * @returns {string}
   */
  text(key, rule) {
    return readText(this.raw(key), rule, (message) => this.fail(key, message));
  }

  /** @param {string} key @param {boolean} fallback */
  bool(key, fallback) {
    const value = this.raw(key);
    if (value === undefined) return fallback;
    if (typeof value !== 'boolean') this.fail(key, 'must be true or false');
    return value === true;
  }

  /** @param {string} key @param {string} fallback */
  color(key, fallback) {
    const value = this.raw(key);
    if (value === undefined || value === '') return fallback;
    if (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase();
    this.fail(key, 'must be a colour written as #rrggbb, for example #0f766e');
    return fallback;
  }

  /** @param {string} key @returns {Section} */
  child(key) {
    return new Section(this.raw(key), this.at(key), this.problems, this.unknown);
  }

  /**
   * @template T
   * @param {string} key
   * @param {{ min: number, max: number, fallback: T[] }} rule `fallback` applies only when the list is missing
   * @param {(value: unknown, path: string) => T} read
   * @returns {T[]}
   */
  list(key, rule, read) {
    const value = this.raw(key);
    if (value === undefined && rule.min === 0) return rule.fallback;
    if (value === undefined && rule.fallback.length > 0) return rule.fallback;
    if (!Array.isArray(value)) {
      this.fail(key, value === undefined ? `is required (${rule.min}–${rule.max} entries)` : 'must be a list');
      return rule.fallback;
    }
    if (value.length < rule.min || value.length > rule.max) {
      this.fail(key, `must have ${rule.min}–${rule.max} entries (it has ${value.length})`);
      // Do not flood the report with problems of entries that are too many anyway.
      return value.slice(0, rule.max).map((item, i) => read(item, `${this.at(key)}[${i}]`));
    }
    return value.map((item, i) => read(item, `${this.at(key)}[${i}]`));
  }

  /**
   * List of short single-line texts.
   * @param {string} key @param {{ max: number, maxChars: number, fallback: string[] }} rule
   */
  texts(key, rule) {
    return this.list(key, { min: 0, max: rule.max, fallback: rule.fallback }, (value, path) =>
      readText(value, { required: true, max: rule.maxChars }, (message) => this.problems.push(`${path}: ${message}`)));
  }

  /**
   * One entry of a list of objects.
   * @template T
   * @param {(section: Section) => T} read
   * @returns {(value: unknown, path: string) => T}
   */
  entry(read) {
    return (value, path) => {
      if (value === null) this.problems.push(`${path}: must be an object`);
      const section = new Section(value, path, this.problems, this.unknown);
      const result = read(section);
      section.done();
      return result;
    };
  }

  /** Report keys nobody asked for: usually a typing mistake that would otherwise go unnoticed. */
  done() {
    for (const key of Object.keys(this.data)) {
      if (!this.seen.has(key) && !key.startsWith('$') && !key.startsWith('_')) this.unknown.push(this.at(key));
    }
  }
}

/** @param {Section} root @returns {SiteConfig['business']} */
function readBusiness(root) {
  const s = root.child('business');
  const business = {
    name: s.text('name', { required: true, min: 2, max: 60 }),
    tagline: s.text('tagline', { max: 90 }),
    description: s.text('description', { max: 400, multiline: true }),
    industry: s.text('industry', { max: 80 }),
    email: s.text('email', { max: 254 }),
    phone: s.text('phone', { max: 40 }),
    address: s.text('address', { max: 200, multiline: true }),
    whatsappNumber: s.text('whatsappNumber', { max: 30 }),
    hours: s.text('hours', { max: 120 }),
    currency: s.text('currency', { max: 3, fallback: 'USD' }).toUpperCase(),
    locale: s.text('locale', { max: 35, fallback: 'en' }),
  };
  if (business.email && !/^[^\s@<>"',;]+@[^\s@<>"',;]+$/.test(business.email)) {
    s.fail('email', 'must be an e-mail address');
  }
  if (business.phone && !/^\+?[\d\s()./-]*\d[\d\s()./-]*$/.test(business.phone)) {
    s.fail('phone', 'must be a phone number (digits, spaces and + ( ) - . / only)');
  }
  if (business.whatsappNumber) {
    const digits = business.whatsappNumber.replace(/[\s().-]/g, '').replace(/^(\+|00)/, '');
    if (!/^[1-9]\d{6,14}$/.test(digits)) {
      s.fail('whatsappNumber', 'must be the full number with country code, 7–15 digits, for example 15550100200');
    }
    business.whatsappNumber = digits;
  }
  if (!/^[A-Z]{3}$/.test(business.currency)) s.fail('currency', 'must be a three-letter ISO 4217 code such as USD');
  try {
    business.locale = Intl.getCanonicalLocales(business.locale)[0] ?? 'en';
  } catch {
    s.fail('locale', 'must be a language tag such as en, en-GB or pt-BR');
  }
  s.done();
  return business;
}

/** @param {Section} s @returns {Offering} */
function readOffering(s) {
  const price = s.raw('priceFrom');
  const priced = typeof price === 'number' && Number.isFinite(price) && price >= 0;
  if (price !== undefined && !priced) s.fail('priceFrom', 'must be a number of 0 or more, or left out');
  const key = s.text('key', { required: true, max: 40 });
  if (key && !/^[a-z0-9-]+$/.test(key)) s.fail('key', 'may contain only a–z, 0–9 and "-"');
  return {
    key,
    name: s.text('name', { required: true, max: 80 }),
    description: s.text('description', { max: 400, multiline: true }),
    priceFrom: priced ? price : null,
    priceNote: s.text('priceNote', { max: 60, fallback: priced ? 'from' : '' }),
    leadTime: s.text('leadTime', { max: 60 }),
    tags: s.texts('tags', { max: 10, maxChars: 30, fallback: [] }),
  };
}

/** @param {Section} s @returns {OrderStage} */
function readStage(s) {
  const key = s.text('key', { required: true, max: 40 });
  if (key && !/^[a-z_]+$/.test(key)) s.fail('key', 'may contain only a–z and "_"');
  if (key === CANCELLED) {
    s.fail('key', `must not be "${CANCELLED}": every order can be cancelled without a stage for it`);
  }
  const customerMessage = s.text('customerMessage', {
    max: 500,
    multiline: true,
    fallback: 'Your order {code} is now: {status}.',
  });
  for (const [, name] of customerMessage.matchAll(/\{([^{}]*)\}/g)) {
    if (!MESSAGE_PLACEHOLDERS.includes(name)) {
      const allowed = MESSAGE_PLACEHOLDERS.map((p) => `{${p}}`).join(', ');
      s.fail('customerMessage', `uses the unknown placeholder {${name}}; available: ${allowed}`);
    }
  }
  return { key, label: s.text('label', { required: true, max: 40 }), customerMessage };
}

/** @param {{ key: string }[]} items @param {string} path @param {string[]} problems */
function requireUniqueKeys(items, path, problems) {
  /** @type {Map<string, number>} */
  const first = new Map();
  items.forEach(({ key }, i) => {
    if (!key) return;
    const earlier = first.get(key);
    if (earlier === undefined) first.set(key, i);
    else problems.push(`${path}[${i}].key: "${key}" is already used by ${path}[${earlier}]`);
  });
}

/** @param {Section} root @param {string} businessName @returns {SiteConfig['chat']} */
function readChat(root, businessName) {
  const s = root.child('chat');
  const assistantName = s.text('assistantName', { max: 40, fallback: 'Assistant' });
  const chat = {
    enabled: s.bool('enabled', true),
    assistantName,
    greeting: s.text('greeting', {
      max: 500,
      multiline: true,
      fallback: `Hi! I'm ${assistantName} from ${businessName}. Ask me anything, or tell me what you're looking for.`,
    }),
    quickReplies: s.texts('quickReplies', { max: 6, maxChars: 40, fallback: [...DEFAULT_QUICK_REPLIES] }),
    handoffMessage: s.text('handoffMessage', {
      max: 500,
      multiline: true,
      fallback: "I'm bringing in a member of our team. They'll reply here as soon as they can.",
    }),
    tone: s.text('tone', { max: 120, fallback: 'friendly and concise' }),
  };
  s.done();
  return chat;
}

/** @param {Section} root @returns {SiteConfig['notifications']} */
function readNotifications(root) {
  const s = root.child('notifications');
  const owner = s.child('owner');
  const customer = s.child('customer');
  const newVisitor = owner.raw('newVisitor') ?? 'digest';
  if (!['instant', 'digest', 'off'].includes(newVisitor)) {
    owner.fail('newVisitor', 'must be "instant", "digest" or "off"');
  }
  const result = {
    owner: {
      newVisitor,
      chatStarted: owner.bool('chatStarted', true),
      interest: owner.bool('interest', true),
      order: owner.bool('order', true),
      handoff: owner.bool('handoff', true),
    },
    customer: {
      interestConfirmation: customer.bool('interestConfirmation', true),
      orderUpdates: customer.bool('orderUpdates', true),
    },
  };
  for (const section of [owner, customer, s]) section.done();
  return result;
}

/**
 * Validate a parsed configuration and fill in every default. The input is not modified.
 * @param {unknown} obj
 * @param {{ onWarning?: (message: string) => void }} [options] receives a note about unknown fields, which are ignored
 * @returns {Readonly<SiteConfig>} deeply frozen
 * @throws {ConfigError} whose message names the exact path of every wrong field
 */
export function normalizeConfig(obj, options = {}) {
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const unknown = [];
  if (!isPlainObject(obj)) throw new ConfigError('The site configuration must be a JSON object.');
  const root = new Section(obj, '', problems, unknown);

  const business = readBusiness(root);

  const brandSection = root.child('brand');
  const brand = {
    primaryColor: brandSection.color('primaryColor', '#0f766e'),
    accentColor: brandSection.color('accentColor', '#b45309'),
    logoText: brandSection.text('logoText', { max: 60, fallback: business.name }),
  };
  brandSection.done();

  const heroSection = root.child('hero');
  const hero = {
    headline: heroSection.text('headline', { max: 120, fallback: business.tagline || business.name }),
    subheadline: heroSection.text('subheadline', { max: 400, multiline: true, fallback: business.description }),
    ctaLabel: heroSection.text('ctaLabel', { max: 40, fallback: 'Request a quote' }),
    secondaryCtaLabel: heroSection.text('secondaryCtaLabel', { max: 40, fallback: 'Track an order' }),
  };
  heroSection.done();

  const offerings = root.list('offerings', { min: 1, max: 12, fallback: [] }, root.entry(readOffering));
  requireUniqueKeys(offerings, 'offerings', problems);

  const process = root.list('process', { min: 0, max: 6, fallback: [] }, root.entry((s) => ({
    title: s.text('title', { required: true, max: 80 }),
    text: s.text('text', { max: 300, multiline: true }),
  })));
  const testimonials = root.list('testimonials', { min: 0, max: 12, fallback: [] }, root.entry((s) => ({
    quote: s.text('quote', { required: true, max: 500, multiline: true }),
    name: s.text('name', { required: true, max: 80 }),
    role: s.text('role', { max: 80 }),
  })));
  const faq = root.list('faq', { min: 0, max: 20, fallback: [] }, root.entry((s) => ({
    q: s.text('q', { required: true, max: 200 }),
    a: s.text('a', { required: true, max: 1000, multiline: true }),
  })));

  const orderStages = root.list(
    'orderStages',
    { min: 3, max: 10, fallback: DEFAULT_STAGES.map((stage) => ({ ...stage })) },
    root.entry(readStage),
  );
  requireUniqueKeys(orderStages, 'orderStages', problems);

  const chat = readChat(root, business.name);
  const notifications = readNotifications(root);

  const legalSection = root.child('legal');
  const legal = {
    consentText: legalSection.text('consentText', {
      max: 400,
      fallback: 'I agree to be contacted about my enquiry, including on WhatsApp.',
    }),
    privacyContact: legalSection.text('privacyContact', { max: 200 }),
  };
  legalSection.done();
  root.done();

  if (problems.length > 0) {
    const list = problems.join('\n  - ');
    throw new ConfigError(`The site configuration has ${problems.length} problem(s):\n  - ${list}`, problems);
  }
  if (unknown.length > 0) {
    options.onWarning?.(`Ignored unknown fields in the site configuration: ${unknown.join(', ')}`);
  }
  return deepFreeze({
    business, brand, hero, offerings, process, testimonials, faq, orderStages, chat, notifications, legal,
  });
}

/**
 * Read and validate a configuration file.
 * @param {string} file
 * @param {{ onWarning?: (message: string) => void }} [options]
 * @returns {Readonly<SiteConfig>}
 * @throws {ConfigError}
 */
export function loadConfig(file, options = {}) {
  let text;
  try {
    text = readTextFile(file);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
      throw new ConfigError(`Site configuration not found: ${file}`);
    }
    throw new ConfigError(`Cannot read ${file}: ${errorMessage(err)}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`${file} is not valid JSON: ${errorMessage(err)}`);
  }
  try {
    return normalizeConfig(data, options);
  } catch (err) {
    if (err instanceof ConfigError) throw new ConfigError(`${file}: ${err.message}`, err.problems);
    throw err;
  }
}
