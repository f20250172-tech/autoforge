// @ts-check
/** Turns text with HTML in it, as sources send it, into plain text. */

/** Tags that end a word. Every other tag stands inside one: CO<sub>2</sub> is CO2. */
const BREAKS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table',
  'td', 'th', 'tr', 'ul', 'jats:p', 'jats:title', 'jats:sec', 'jats:list-item', 'title',
]);
const TAG = /<\/?([a-z][\w:-]*)(?:\s(?:"[^"]*"|'[^']*'|[^'">])*)?\/?>/gi;
const HIDDEN = /<(script|style)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', shy: '',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  deg: '°', plusmn: '±', times: '×', middot: '·', bull: '•', micro: 'µ', copy: '©', reg: '®', trade: '™', euro: '€',
  pound: '£', sect: '§', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é',
  egrave: 'è', ecirc: 'ê', agrave: 'à', aacute: 'á', acirc: 'â', ccedil: 'ç', ntilde: 'ñ', oacute: 'ó', ocirc: 'ô',
  iacute: 'í', icirc: 'î', uacute: 'ú', oslash: 'ø', aring: 'å', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ',
  Delta: 'Δ', lambda: 'λ', mu: 'μ', sigma: 'σ', omega: 'ω', le: '≤', ge: '≥', ne: '≠', minus: '−', rarr: '→',
  larr: '←', infin: '∞',
};

/** @param {string} text @returns {string} "&amp;" → "&"; what is no entity stays */
export function decodeEntities(text) {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]*));/gi, (all, decimal, hex, name) => {
    if (name) return /** @type {Record<string, string>} */ (NAMED)[name] ?? all;
    const code = decimal ? Number(decimal) : Number.parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : all;
  });
}

/** @param {string} html @returns {string} the same without tags; entities stay */
export function withoutTags(html) {
  return html.replace(HIDDEN, ' ').replace(TAG, (_all, name) => (BREAKS.has(name.toLowerCase()) ? ' ' : ''));
}

/**
 * @param {string} text plain text
 * @returns {string} in one line. What looks like a tag, such as "<b>" in a text about HTML or "a<b and c>d", becomes
 *   "< b>" and "a< b and c>d": nobody who gets the text may take it for a tag and remove it
 */
export function oneLine(text) {
  return text.replace(/\s+/g, ' ').replace(/<(?=\/?[a-z][^<>]*>)/gi, '< ').trim();
}

/**
 * @param {unknown} html anything; what is no text gives ""
 * @returns {string} without tags, with entities decoded, in one line
 */
export function textOf(html) {
  return typeof html === 'string' ? oneLine(decodeEntities(withoutTags(html))) : '';
}
