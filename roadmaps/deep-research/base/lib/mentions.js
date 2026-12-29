// @ts-check
/** Texts in Markdown, as people write them on GitHub, without the names of people. */

/**
 * Code is taken as a whole and stays as it is: an "@Column" or "@next" in it is no person, and GitHub sees none there
 * either. Then a name: "@anna", but not "a@b.example", "@scope/package" and the "@" of an address in memory.
 */
const CODE = '```[^]*?(?:```|$)|~~~[^]*?(?:~~~|$)|`[^`\\n]*`';
const NAME = '(?<![\\w/.@])@(?!(?:\\d+|0x[\\da-f]+)\\b)[\\w-]+(?![\\w/-])';
const CODE_OR_NAME = new RegExp(`${CODE}|${NAME}`, 'gi');

/**
 * @param {unknown} markdown what is no text gives ""
 * @returns {string} the same with "@user" for each name of a user
 */
export function withoutUsers(markdown) {
  return typeof markdown === 'string'
    ? markdown.replace(CODE_OR_NAME, (found) => (found[0] === '@' ? '@user' : found)) : '';
}
