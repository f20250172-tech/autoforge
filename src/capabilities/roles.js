// @ts-check
/**
 * What a tool can be for (`offers.role` in capability.json), and what the program can rely on when it asks such a tool:
 * the form of the question, the form of the answer, and the rights and the time the tool gets.
 */
import { validate } from '../core/schema-validate.js';

/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').ResearchRole} ResearchRole */
/** @typedef {{ input: JsonSchema, output: JsonSchema, risks: import('../types.js').ToolRisk[], maxTimeoutMs: number }} Role */

/** @type {readonly import('../types.js').ResearchField[]} */
export const RESEARCH_FIELDS = Object.freeze([
  'general', 'science', 'medicine', 'software', 'experience', 'numbers', 'law', 'books', 'news', 'archive',
]);

/**
 * How a source wants to be asked: with the words of a search; with few, because it only finds what has every word; or
 * with the name of one thing, as in a register.
 * @type {readonly import('../types.js').ResearchAsk[]}
 */
export const RESEARCH_ASKS = Object.freeze(['words', 'few words', 'name']);

const NOT_EMPTY = '\\S';
const COMPLETE_LINK = '^https?://[^\\s/]+(?:/\\S*)?$';
const ISO_DATE = '^\\d{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\\d|3[01]))?)?$';
/** The patterns in words, for whoever has to change the tool. @type {Record<string, string>} */
const IN_WORDS = {
  [NOT_EMPTY]: 'must not be empty',
  [COMPLETE_LINK]: 'must be a complete link that starts with https:// or http://',
  [ISO_DATE]: 'must be a date such as 2024, 2024-05 or 2024-05-17',
};
/** A tag such as <b>, </p> or <jats:p>. Text such as "a < b" is none. */
const HTML_TAG = /<\/?[a-z][a-z0-9:-]*(?:\s[^<>]*)?\/?>/i;

/** @param {number} maxLength @returns {JsonSchema} */
const text = (maxLength) => ({ type: 'string', pattern: NOT_EMPTY, maxLength });
/** @type {JsonSchema} */
const LINK = { type: 'string', pattern: COMPLETE_LINK, maxLength: 2_000 };
/** @type {JsonSchema} */
const DATE = { type: 'string', pattern: ISO_DATE };
/** @type {JsonSchema} */
const KIND = {
  enum: [
    'paper', 'preprint', 'review', 'question', 'comment', 'article', 'encyclopaedia', 'repository', 'package', 'data', 'law',
    'book', 'page',
  ],
};

/** Unknown fields are refused: a misspelt one would otherwise be lost without a word.
 * @param {string[]} required @param {Record<string, JsonSchema>} properties @returns {JsonSchema} */
const record = (required, properties) => ({ type: 'object', required, additionalProperties: false, properties });

/** @type {JsonSchema} */
const RESULT = record(['title', 'url', 'snippet'], {
  title: text(500),
  url: LINK,
  snippet: { type: 'string', maxLength: 2_000 },
  date: DATE,
  kind: KIND,
  id: text(300),
  authors: text(1_000),
  text: { ...text(50_000), description: 'what may be quoted without opening the link' },
  warning: text(500),
});

/** Nobody watches these tools while they run, so they get no rights beyond asking their hosts (decision R5).
 * @param {JsonSchema} input @param {JsonSchema} output @returns {Role} */
const role = (input, output) => ({ input, output, risks: ['network', 'safe'], maxTimeoutMs: 30_000 });

/** @type {Record<ResearchRole, Role>} */
export const ROLES = {
  'research.search': role(
    record(['query'], {
      query: text(500),
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'most results wanted' },
      since: { ...DATE, description: 'only what is as new as this' },
      language: { type: 'string', pattern: '^[a-z]{2}$' },
    }),
    record(['results'], { results: { type: 'array', maxItems: 50, items: RESULT } }),
  ),
  'research.read': role(
    record(['url'], { url: LINK }),
    record(['url', 'title', 'text'], { url: LINK, title: text(500), text: text(500_000), date: DATE, kind: KIND }),
  ),
  'research.check': role(
    { ...record([], { id: text(300), url: LINK, title: text(500) }), anyOf: ['id', 'url', 'title'].map((name) => ({ required: [name] })) },
    record(['state'], {
      state: { enum: ['found', 'missing', 'withdrawn', 'unclear'] }, title: text(500), url: LINK, date: DATE, note: text(1_000),
    }),
  ),
  'research.date': role(
    record(['url', 'html'], { url: LINK, html: { type: 'string' } }),
    record(['date'], { date: { ...DATE, type: ['string', 'null'] }, from: text(300) }),
  ),
};

/**
 * Everything in which an answer does not have the form of its role.
 *
 * The rule about HTML is for recorded cases, where it is known that the source has none in its texts. A title that is
 * about a tag can look the same, so an answer of a source in real use must not be refused for it.
 * @param {ResearchRole} name @param {Record<string, unknown>} input what was asked @param {unknown} output
 * @returns {Array<{ at: string, rule: string, got: string }>} `at`: such as "results[0].url"; `got`: '' when the rule
 *   says it all
 */
export function formProblems(name, input, output) {
  const { errors } = validate(ROLES[name].output, output);
  const problems = errors.map(({ path, message }) => {
    const [rule, got = ''] = message.split(/, (?:got|has) (.*)/s);
    const pattern = /^must match the pattern (.*)$/s.exec(rule)?.[1] ?? '';
    return { at: placeOf(path), rule: IN_WORDS[pattern] ?? rule, got };
  });
  if (problems.length > 0) return problems;
  const { results } = /** @type {{ results?: unknown[] }} */ (output);
  if (results && typeof input.limit === 'number' && results.length > input.limit) {
    problems.push({ at: 'results', rule: 'must not have more entries than "limit" asks for', got: `${results.length} entries` });
  }
  return [...problems, ...textsIn(output, '').filter(({ value }) => HTML_TAG.test(value))
    .map(({ path, value }) => ({ at: placeOf(path), rule: 'must be plain text without HTML tags', got: HTML_TAG.exec(value)?.[0] ?? '' }))];
}

/** @param {string} path such as "results.0.url" */
const placeOf = (path) => path.replace(/\.(\d+)(?=\.|$)/g, '[$1]') || 'the result';

/** Every text in an answer that people read. @param {unknown} value @param {string} path
 * @returns {Array<{ path: string, value: string }>} */
function textsIn(value, path) {
  if (typeof value === 'string') return /(?:^|\.)url$/.test(path) ? [] : [{ path, value }];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, entry]) => textsIn(entry, path ? `${path}.${key}` : key));
}
