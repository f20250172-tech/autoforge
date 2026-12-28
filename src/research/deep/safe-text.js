// @ts-check
/**
 * Text from web pages and models inside the Markdown of a report.
 *
 * A page can hold anything: a heading, a link with a false name, HTML, signs that turn the direction of the text. In a
 * report it is only text. The dashboard makes no HTML at all, but a report is also copied into other programs. As few
 * signs as possible are added, because the terminal shows them.
 */

/** Signs that nobody sees and that change the order of what is shown, or hide a word from a search. */
const HIDDEN = new RegExp(`[${[
  '\\u0000-\\u0008', '\\u000e-\\u001f', '\\u007f-\\u009f', '\\u00ad', '\\u061c', '\\u200b', '\\u200e\\u200f',
  '\\u202a-\\u202e', '\\u2060', '\\u2066-\\u2069', '\\ufeff',
].join('')}]`, 'g');
/** With a "|" inside it would end a cell of a table in some programs, and not in others. */
const CODE = /(`[^`|]+`)/;

/**
 * @param {string} text
 * @returns {string} one line that is shown as it is; only code between back quotes keeps its form
 */
export function safeText(text) {
  const line = text.replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
  return line.split(CODE).map((piece, i) => (i % 2 === 1 ? piece : escaped(piece))).join('')
    // What starts a heading, a quotation, a list or a line only counts at the beginning.
    .replace(/^(?=#{1,6}(?: |$)|>|[-+](?:[ -]|$)|=+$)/, '\\')
    .replace(/^(\d{1,9})(?=[.)](?: |$))/, '$1\\');
}

/** @param {string} text */
const escaped = (text) => text
  // A single back quote would swallow the next cells of a table, even with a sign before it.
  .replaceAll('`', "'")
  .replace(/\\|[*~|]|\[(?!\.\.\.\](?![([:]))|(?<!\[\.\.\.)\]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\$&')
  .replace(/<(?=[a-z!?/])/gi, '\\<')
  .replace(/&(?=#?\w+;)/g, '\\&')
  // Many programs make a link of every address.
  .replace(/(https?:)(?=\/\/)/gi, '$1\\').replace(/\bwww(?=\.)/gi, '$&\\');

/** @param {string} title @returns {string} a line of its own */
export const safeHeading = (title) => `## ${safeText(title).replace(/ (?=#+$)/, ' \\')}`;

/**
 * @param {string} label the host when empty
 * @param {string} url
 * @returns {string} a link, or only the label when the address is no web address
 */
export function safeLink(label, url) {
  const address = URL.canParse(url) ? new URL(url) : null;
  const text = safeText(label || hostOf(url));
  // "https://bank.example@evil.example" looks like one site and opens another.
  if (!address || !/^https?:$/.test(address.protocol) || address.username || address.password) return text;
  const href = address.href.replace(/[()[\]|\\`<>"']/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`);
  return `[${text}](${href})`;
}

/** @param {string} url @returns {string} the name of the site, or what was given when it is no address */
export const hostOf = (url) => (URL.canParse(url) ? new URL(url).hostname.replace(/^www\./, '') : url);

/** @param {string} text @param {number} length @returns {string} */
export function shorten(text, length) {
  if (text.length <= length) return text;
  const cut = text.slice(0, length - 1);
  return `${cut.includes(' ') ? cut.slice(0, cut.lastIndexOf(' ')) : cut}…`;
}
