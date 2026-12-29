// @ts-check
/**
 * The answers that the research bot understands, one form for each role. Anything else is an error that names the field
 * and the rule. Empty fields are left out here, texts that are too long are cut, and names are joined, so that no tool
 * has to do that itself.
 */
import { withoutTags } from './html.js';

/** @typedef {{ required: string[], optional: string[] }} Form */

/** How much of the text becomes the snippet when a source has no snippet of its own. */
const SNIPPET_CHARS = 300;
const MAX_CHARS = { title: 500, snippet: 2_000, id: 300, authors: 1_000, text: 50_000, warning: 500, note: 1_000, from: 300 };
const DATE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/;
const STATES = ['found', 'missing', 'withdrawn', 'unclear'];
const KINDS = [
  'paper', 'preprint', 'review', 'question', 'comment', 'article', 'encyclopaedia', 'repository', 'package', 'data',
  'law', 'book', 'page',
];

/** @param {unknown} value @returns {value is string} */
const isText = (value) => typeof value === 'string';
const isNames = (/** @type {unknown} */ value) => Array.isArray(value) && value.every(isText);
const isEmpty = (/** @type {unknown} */ value) => value === undefined || value === null || value === ''
  || (Array.isArray(value) && value.length === 0);
const oneOf = (/** @type {string[]} */ words) => ({
  rule: `one of ${words.map((word) => `"${word}"`).join(', ')}`,
  test: (/** @type {unknown} */ value) => words.includes(String(value)),
});

/** Field → what it must be, in words, and the test for it. */
const TEXT = { rule: 'text', test: isText };
const FIELDS = {
  title: {
    rule: 'text that is not empty', test: (/** @type {unknown} */ value) => isText(value) && value.trim() !== '',
  },
  url: {
    rule: 'a complete address that starts with https:// or http://',
    test: (/** @type {unknown} */ value) => isText(value) && /^https?:\/\/[^\s/]+/.test(value) && URL.canParse(value),
  },
  date: {
    rule: 'text of the form YYYY-MM-DD, YYYY-MM or YYYY',
    test: (/** @type {unknown} */ value) => isText(value) && DATE.test(value),
  },
  authors: { rule: 'an array of names', test: (/** @type {unknown} */ value) => isText(value) || isNames(value) },
  state: oneOf(STATES),
  kind: oneOf(KINDS),
  snippet: TEXT, id: TEXT, text: TEXT, warning: TEXT, note: TEXT, from: TEXT,
};
/** @type {Record<string, Form>} */
const FORMS = {
  'research.search': {
    required: ['title', 'url'], optional: ['snippet', 'date', 'kind', 'id', 'authors', 'text', 'warning'],
  },
  'research.read': { required: ['url', 'title', 'text'], optional: ['date', 'kind'] },
  'research.check': { required: ['state'], optional: ['title', 'url', 'date', 'note'] },
  'research.date': { required: [], optional: ['date', 'from'] },
};
const MAX_READ_CHARS = 500_000; // a page that is read, not one of many results

const show = (/** @type {unknown} */ value) => (JSON.stringify(value) ?? 'undefined').slice(0, 120);

/** The beginning of a text, up to the end of a word. @param {string} text @param {number} most characters */
function beginningOf(text, most) {
  if (text.length <= most) return text;
  const cut = text.slice(0, most - 4);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), cut.length - 40)).trimEnd()} ...`;
}

/** @param {string} key @param {unknown} value a right value of that field @param {number} [most] */
function tidied(key, value, most = MAX_CHARS[/** @type {keyof typeof MAX_CHARS} */ (key)]) {
  // Some sources send addresses with spaces, and a "\" in one would be read as "/".
  if (key === 'url') return String(value).replace(/[\s"\\]/g, encodeURIComponent);
  // A tag that was overlooked in one text must not make the whole result useless: nobody accepts texts with tags.
  const text = withoutTags(Array.isArray(value) ? value.join(', ') : String(value)).trim();
  return most ? beginningOf(text, most) : text;
}

/** @param {string} at @param {unknown} value @param {Form} form @param {number} [mostText] */
function checkedFields(at, value, form, mostText) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${at} must be an object, not ${show(value)}`);
  }
  const known = [...form.required, ...form.optional];
  /** @type {Record<string, string>} */
  const out = {};
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) {
      throw new TypeError(`${at}.${key} is a field that does not exist: the fields are ${known.join(', ')}`);
    }
  }
  for (const key of known) {
    const content = /** @type {Record<string, unknown>} */ (value)[key];
    if (isEmpty(content) && !form.required.includes(key)) continue;
    const field = FIELDS[/** @type {keyof typeof FIELDS} */ (key)];
    if (!field.test(content)) throw new TypeError(`${at}.${key} must be ${field.rule}, not ${show(content)}`);
    out[key] = tidied(key, content, key === 'text' ? mostText : undefined);
  }
  return out;
}

/**
 * @param {string} role of the tool, such as "research.search"
 * @param {unknown} result what the tool returned
 * @param {Record<string, unknown>} input
 * @returns {Record<string, unknown>} the same without empty fields, never with more results than were asked for
 */
export function checkedResult(role, result, input) {
  const form = FORMS[role];
  if (!form) throw new TypeError(`lib/result.js knows no form for the role "${role}"`);
  if (role === 'research.date') {
    const { date = null, from } = checkedFields('the result', result, form);
    return date && from ? { date, from } : { date }; // "no day" is an answer too, and then there is no place
  }
  if (role !== 'research.search') return checkedFields('the result', result, form, MAX_READ_CHARS);
  const results = /** @type {{ results?: unknown } | null | undefined} */ (result)?.results;
  if (!Array.isArray(results)) throw new TypeError(`the result must be { results: [...] }, not ${show(result)}`);
  const limit = Number.isInteger(input.limit) ? Number(input.limit) : results.length;
  return {
    results: results.slice(0, limit).map((entry, i) => {
      const fields = checkedFields(`results[${i}]`, entry, form);
      return { ...fields, snippet: fields.snippet ?? beginningOf(fields.text ?? '', SNIPPET_CHARS) };
    }),
  };
}
