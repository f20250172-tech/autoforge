// @ts-check
/**
 * Characters that nobody sees. The approval by a person is what protects builds from a harmful lesson, and it is worth
 * nothing when the text holds more than the person can read.
 */

/**
 * Characters that a person who reads a lesson cannot see, but a model gets: control characters, zero-width and other
 * invisible ones, direction overrides, variation selectors and the Unicode tags that can spell a whole hidden sentence.
 * White space is not among them, because it is normalised; what a one-line field may not hold is checked there.
 */
const INVISIBLE = /[\p{Cc}\p{Default_Ignorable_Code_Point}\ufff9-\ufffb]/gu;
/** Inside an emoji they are part of what is seen: a heart in colour, a family in one picture. */
const PICTURE = '\\p{Extended_Pictographic}(?:\\ufe0f|\\p{Emoji_Modifier})?';
const EMOJI = new RegExp(`${PICTURE}(?:\\u200d${PICTURE})*`, 'gu');
const WHITE_SPACE = new Set(['\n', '\r', '\t']);

/**
 * The invisible characters of a text, written as code points.
 * @param {string} text @param {{ oneLine?: boolean }} [options] `oneLine`: a line break or tab is one of them, too
 * @returns {string[]} each one once, e.g. ['U+200B']
 */
export function invisibleCharacters(text, { oneLine: isLine = false } = {}) {
  const found = text.replace(EMOJI, '').match(INVISIBLE) ?? [];
  return [...new Set(found.filter((char) => isLine || !WHITE_SPACE.has(char)).map(codePoint))];
}

/**
 * A text with its invisible characters made visible, for screens and messages: `[U+200B]`.
 * @param {string} text @returns {string}
 */
export function showInvisible(text) {
  // Every second part is an emoji.
  return text.split(new RegExp(`(${EMOJI.source})`, 'gu'))
    .map((part, i) => (i % 2 === 1 ? part : part.replace(INVISIBLE, (char) => (WHITE_SPACE.has(char) ? char : `[${codePoint(char)}]`))))
    .join('');
}

/** @param {string} char @returns {string} */
function codePoint(char) {
  return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
}
