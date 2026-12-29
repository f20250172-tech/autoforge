// @ts-check
/** The words of a query for a search in which signs and some words are commands. */

/**
 * A ":" makes a filter of a word, a "-" in front of it leaves out what has the word, AND, OR and NOT in capital letters
 * are commands, and a sign that stands alone is a word that nothing contains. Signs inside a word, as in "c++", stay.
 * @param {string} query
 * @returns {string} the words in small letters, without any of that, with one space between them
 */
export function plainWords(query) {
  return query.toLowerCase().replaceAll(':', ' ').split(/\s+/).map((word) => word.replace(/^-+/, ''))
    .filter((word) => /[\p{L}\p{N}]/u.test(word)).join(' ');
}
