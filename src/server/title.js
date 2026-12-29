// @ts-check
/** The title of what a person asks for, in the dashboard and on the command line. */

const MAX_TITLE_CHARS = 80;

/** First words of a request or question. @param {string} text @returns {string} */
export function titleFrom(text) {
  const line = text.trim().split('\n', 1)[0].replace(/\s+/g, ' ').trim();
  const chars = [...line]; // not code units: cutting an emoji in half would leave garbage
  if (chars.length <= MAX_TITLE_CHARS) return line;
  const cut = chars.slice(0, MAX_TITLE_CHARS - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${space > MAX_TITLE_CHARS / 2 ? cut.slice(0, space) : cut}…`;
}
