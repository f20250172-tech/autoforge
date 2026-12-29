// @ts-check
/**
 * Page text without what only a browser needs: link addresses, images, tags, comments, footnote marks.
 *
 * There are two forms. `tidy` is for reading: everything of that kind is gone. `literalPieces` is for quoting: it gives
 * only words that stand in the page as they are, and leaves a gap where something was taken out.
 */
import { isQuoteFrom } from '../quotes.js';

const IMAGE = String.raw`!\[[^[\]]{0,300}\]\([^()]{0,500}\)`;
const ADDRESS = String.raw`\((?:[^()\s]|\([^()]{0,100}\)){0,500}(?:\s"[^"]{0,200}")?\)`;
/** `label (https://…)`: this is how links of an HTML page stand in its text. */
const PLAIN_ADDRESS = String.raw`\s?\((?:https?:\/\/|mailto:)[^\s)]{1,2000}\)`;
/** A short tag such as `<sup>` is no reason for a gap in a quote. */
const LONG_TAG = String.raw`<\/?[a-z][^<>]{8,600}>|<\/a>`;
const TAKEN_OUT = new RegExp([
  IMAGE, String.raw`(?<=\[[^[\]]{0,300}\p{L}[^[\]]{0,300}\])(?:${ADDRESS}|\[[^[\]]{0,100}\])`, PLAIN_ADDRESS, LONG_TAG,
].join('|'), 'giu');
/** At the ends of a piece nobody misses them. */
const OUTER_SIGNS = /^(?:(?:[-*+•‣–>|]|#{1,6}) |<[a-z][^<>]{0,7}> ?|\|)+|(?: ?\|| ?<\/?[a-z][^<>]{0,7}>)+$/gi;

/** @type {Record<string, string>} */
const ENTITIES = { nbsp: ' ', lt: '<', gt: '>', quot: '"', amp: '&' };

/**
 * @param {string} text
 * @param {string} mark what stands in the place of a comment
 * @returns {string} a comment that never ends stays
 */
function withoutComments(text, mark) {
  const pieces = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf('<!--', from);
    const end = at === -1 ? -1 : text.indexOf('-->', at);
    if (end === -1) break;
    pieces.push(text.slice(from, at), mark);
    from = end + 3;
  }
  return pieces.join('') + text.slice(from);
}

/**
 * @param {string} text of one sentence, heading, item or row
 * @returns {string} one line, as a person reads it
 */
export function tidy(text) {
  return withoutComments(text, ' ')
    .replace(/\n[ \t]{0,20}>+/g, ' ') // a quotation goes on
    .replace(/\s+/g, ' ')
    .replace(/ ?<sup> ?(?:\[[^\]]{0,40}\]|:[^<]{0,12}) ?<\/sup>/g, '')
    .replace(/(?<=[\p{L}\p{N}.,;:)"”])(?:\[(?:\d{1,3}|citation needed ?)\])+(?!\()/gu, '')
    // A page that numbers its own lines must not be mistaken for our numbers.
    .replace(/^ ?\[(\d{1,4})\](?= )/, '($1)')
    .replace(/<sup> ?([\d+\-–−]{1,20}) ?<\/sup>/g, '^$1')
    .replace(new RegExp(IMAGE, 'g'), ' ')
    .replace(new RegExp(String.raw`\[([^[\]]{1,300})\](?:${ADDRESS}|\[[^[\]]{0,100}\])`, 'g'), '$1')
    .replace(new RegExp(PLAIN_ADDRESS, 'g'), '')
    .replace(/<\/?[a-z][^<>]{0,600}>/gi, ' ')
    .replace(/(?<![\p{L}\p{N}*])(\*{1,3}|_{1,2})(?=\S)([^*]{0,300}?\S)\1(?![\p{L}\p{N}*])/gu, '$2')
    .replace(/^(?: ?>)+ ?/, '').replace(/^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/, '').replace(/\\(?= ?$)/, '')
    .replace(/&#(\d{1,7});/g, (_, code) => (Number(code) <= 0x10ffff ? String.fromCodePoint(Number(code)) : ' '))
    .replace(/&(nbsp|lt|gt|quot|amp);/g, (_, name) => ENTITIES[name])
    .replace(/^ ?\| ?| ?\| ?$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * @param {string} text a piece of the page
 * @param {string} around the same piece with a little of the page on both sides, to see whether a word is cut in two
 * @param {boolean} isCode where nothing is markup
 * @returns {string[]} pieces that stand in the page word for word; none when nothing there can be quoted
 */
export function literalPieces(text, around, isCode) {
  const pieces = isCode ? [text] : withoutComments(text, '\0').replace(TAKEN_OUT, '\0').split('\0');
  const found = pieces.map((piece) => piece.replace(/\s+/g, ' ').trim()).filter((piece) => /[\p{L}\p{N}]/u.test(piece))
    .map((piece) => (isCode ? piece : piece.replace(OUTER_SIGNS, '')));
  if (found.every((piece) => isQuoteFrom(piece, around))) return found;
  return [text.replace(/\s+/g, ' ').trim()].filter((piece) => isQuoteFrom(piece, around));
}
