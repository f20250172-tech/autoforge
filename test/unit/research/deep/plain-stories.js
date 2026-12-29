/**
 * Short stories about single ways in which a right statement misleads: a question that stays open, a thing that is
 * taken for granted, a list that nobody confirms, a page of an old season. All places, programs and numbers are
 * made up.
 */

/** @typedef {import('./world.js').Story} Story */

/** The rest of a page. Every page has other words, or two pages would be copies of one text. */
const REST = 'the weather in spring, the way to the station, old boats, a market, two benches, the school and a mill'
  .split(', ');

/** @param {string} title @param {string} text @param {number} [n] which words come first in the rest of the page */
export const pageOf = (title, text, n = 0) => ({
  title, text: `${text} ${[...REST.slice(n), ...REST.slice(0, n)].map((words, i) =>
    `This page also has something to say about ${words}, and that takes ${i + n + 2} lines.`).join(' ')}`,
});

/** @param {string} want @param {string} form @param {string} [slot] */
export const point = (want, form, slot = 'one') => ({ slot, want, form, enough: 'one primary source' });

/** @param {string} kind @param {Array<[string, object[], string[]]>} parts @param {object} [more] */
export const planOf = (kind, parts, more = {}) => ({
  kind, takenForGranted: [], demands: [], ...more,
  parts: parts.map(([part, slots, queries]) => ({ part, slots, queries })),
});

/** The entry of a register, in the words of the right program of the kit. @param {string} name @param {string} version
 * @param {string} day @param {string} [more] */
export const packageEntry = (name, version, day, more = '') => ({
  title: `${name} ${version}`, kind: 'package', url: `https://www.npmjs.com/package/${name}`, snippet: '', date: day,
  text: `The newest version of ${name} on npm is ${version}, published on ${day}. `
    + `The licence of ${name} ${version} is MIT.${more}`,
});

/** @param {string} full "owner/name" @param {string} day @param {string} [more] */
export const projectEntry = (full, day, more = '') => ({
  title: full, kind: 'repository', url: `https://github.com/${full}`, snippet: '', date: day,
  text: `The licence of ${full} is MIT. The code of ${full} was last changed on ${day}.${more}`,
});

/** @param {Record<string, object>} entries by the exact name @param {string} [host] */
export const registerOf = (entries, host = 'registry.npmjs.org') => ({
  name: host === 'api.github.com' ? 'code' : 'npm',
  offers: { role: 'research.search', goodFor: ['software'], hosts: [host],
    asks: host === 'api.github.com' ? 'few words' : 'name' },
  run: async (/** @type {{ query: string }} */ { query }) => ({ results: entries[query] ? [entries[query]] : [] }),
});

/** @param {string} question @param {string} want @param {string} part @param {string} says @param {string} claim
 * @param {string} [value] @returns {Story} a question for yes or no, and one page about its thing */
export const yesOrNo = (question, want, part, says, claim, value) => ({
  question, gaps: [], plan: planOf('claim check', [[part, [point(want, 'yes or no')], [part]]]),
  pages: { 'https://harbour.example/rules': pageOf(part, says) },
  facts: [{ says, asked: /./, claim, value }],
});
