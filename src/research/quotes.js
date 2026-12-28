// @ts-check
/**
 * Whether a quote really stands in a text.
 *
 * Models change numbers, add a "not" and join sentences that have nothing to do with each other when they copy. So the
 * whole quote has to occur in one piece. Only what does not change the meaning may differ: white space, the form of
 * quotation marks and dashes, soft hyphens, capitals, and the Markdown signs of emphasis.
 */

/**
 * The text as it is compared. Letters, digits, their order and all other punctuation stay.
 * @param {string} text
 * @returns {string}
 */
export function comparable(text) {
  return text
    .normalize('NFKC')
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[\u2018\u2019\u201a\u201b\u2032\u00b4]/g, "'")
    .replace(/[\u201c-\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    // Emphasis and code: `**word**`, `_word_`, or a word in back quotes. A sign between two letters or digits
    // (`snake_case`, `2*3`) is part of the text.
    .replace(/(?<![\p{L}\p{N}])[*_`]+(?=\S)|(?<=\S)[*_`]+(?![\p{L}\p{N}])/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * @param {string} quote
 * @param {string} text the page, or `comparable(page)` when several quotes are looked up (it is the same thing twice)
 * @returns {boolean} false for a quote without a letter or digit
 */
export function isQuoteFrom(quote, text) {
  const wanted = comparable(quote).replace(/^["'\s]+|["'\s]+$/g, '');
  if (!/[\p{L}\p{N}]/u.test(wanted)) return false;
  const page = comparable(text);
  for (let at = page.indexOf(wanted); at !== -1; at = page.indexOf(wanted, at + 1)) {
    if (!cutsBefore(page, at) && !cutsAfter(page, at + wanted.length)) return true;
  }
  return false;
}

/**
 * Whether a word or a number is cut in two at this place: "5 percent" is no quote from "15 percent", "1.5 percent" or
 * "-5 percent".
 * @param {string} text @param {number} at index of the first character that is taken
 */
function cutsBefore(text, at) {
  if (!/[\p{L}\p{N}]/u.test(text[at])) return false;
  const before = text.slice(Math.max(0, at - 3), at);
  if (/[\p{L}\p{N}]$/u.test(before)) return true;
  return /\d/.test(text[at]) && (/\d[.,]$/.test(before) || /(?:^|[\s(])-$/.test(before));
}

/** @param {string} text @param {number} end index behind the last character that is taken */
function cutsAfter(text, end) {
  if (!/[\p{L}\p{N}]/u.test(text[end - 1])) return false;
  const after = text.slice(end, end + 2);
  return /^[\p{L}\p{N}]/u.test(after) || (/\d/.test(text[end - 1]) && /^[.,]\d/.test(after));
}
