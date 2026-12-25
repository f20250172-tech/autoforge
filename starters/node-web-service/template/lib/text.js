// @ts-check
/** Text for places that read some characters as commands: HTML, spreadsheets and file names. */

/** @type {Record<string, string>} */
const HTML_ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/**
 * For the rare page that the server builds itself: element content and QUOTED attribute values. It does not make an
 * address safe for `href`.
 * @param {unknown} value `null` and `undefined` become ''
 */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ENTITIES[c]);
}

/** Spreadsheets run a text that begins like this as a formula. The last four are the full-width forms. */
const FORMULA_START = /^[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/;
/** A phone number or an amount does no harm and must stay usable. */
const PLAIN_NUMBER = /^[+-]?\d+(?:[.,]\d+)?$/;

/**
 * The same directly after a character at which some program begins a new cell or line, whatever the file says: with a
 * semicolon as separator, as in most of Europe, `hi;=1+1` is two cells. A plain number stays one here as well, but not
 * before a comma: that is a decimal sign there, and `-2,3+cmd` is a formula.
 */
const FORMULA_INSIDE = /([;,\t\r\n]"*)(?=[=+\-@\uff1d\uff0b\uff0d\uff20])(?![+-]?\d+(?:[.,]\d+)?(?:[;\t\r\n]|$))/g;

/** @param {unknown} value @returns {string} */
function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date ? value.toISOString() : String(value);
  const start = FORMULA_START.test(text) && !PLAIN_NUMBER.test(text) ? `'${text}` : text;
  const safe = start.replace(FORMULA_INSIDE, "$1'");
  return /[",;\r\n]|^\s|\s$/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * A CSV text (RFC 4180) that spreadsheets open correctly and that runs no formula somebody typed into a form.
 * @param {unknown[][] | Record<string, unknown>[]} rows lists of cells with the headings as the first row, or objects,
 *   whose keys then become the headings
 * @returns {string}
 */
export function csv(rows) {
  let table = /** @type {unknown[][]} */ (rows);
  const [first] = rows;
  if (first && !Array.isArray(first)) {
    const keys = Object.keys(first);
    table = [keys, ...rows.map((row) => keys.map((key) => /** @type {Record<string, unknown>} */ (row)[key]))];
  }
  // Without the byte-order mark Excel reads UTF-8 as something else.
  return `\ufeff${table.map((row) => `${row.map(csvCell).join(',')}\r\n`).join('')}`;
}

/** Windows opens these as devices, whatever their extension. */
const DEVICE = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/**
 * A name for a download that no system reads as a folder, a device or a second header.
 * @param {string} name
 * @returns {string} ASCII letters, digits, `.`, `-` and `_`
 */
export function safeFileName(name) {
  const safe = String(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[.-]+|[.-]+$/g, '').slice(-100);
  return safe === '' || DEVICE.test(safe) ? `file-${safe || 'download'}` : safe;
}
