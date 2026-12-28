// @ts-check
/**
 * HTML to readable plain text, without dependencies.
 *
 * The input is untrusted and often broken, so there is no tree and no recursion: one forward scan over the tags with
 * a few counters. Every construct that is searched for ahead of time (a tag's `>`, a closing tag) is searched at
 * most once when it is missing, which keeps the running time linear on hostile input.
 */
import { Visibility } from './visibility.js';

/** Elements whose content is not markup: everything up to their closing tag is plain text. */
const RAW_TEXT = new Set(['script', 'style', 'iframe', 'textarea', 'title', 'noframes']);
/** Elements dropped together with the markup inside them, besides hidden ones (visibility.js). */
const DROPPED = new Set(['svg', 'nav', 'footer', 'form', 'select']);
/** Block elements separated from their surroundings by an empty line… */
const PARAGRAPHS = new Set(
  'p blockquote section article figure table ul ol dl hr pre h1 h2 h3 h4 h5 h6'.split(' '),
);
/** …and those that only start a new line. */
const LINES = new Set(
  `address aside body caption center dd details dialog dir div dt fieldset figcaption header hgroup html legend li
   main menu option summary tbody tfoot thead tr`.split(/\s+/),
);
const MAX_LIST_INDENT = 6;
/** Powers and the numbers of notes ("−6", "1,2", "6–8"), also when each is a link; then its address follows. */
const RAISED = /^(?=.{0,40}\d)[\s\d,.;+\-\u2212\u2013]{1,40}?(\s?\([^\s()]*\)\s?)?$/;
const RAISED_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const MAX_LINK_CHARS = 1000;

/**
 * @typedef {{ type: 'text', value: string }
 *   | { type: 'open', name: string, attrs: string, index: number }
 *   | { type: 'close', name: string, index: number }} HtmlToken
 */

/**
 * Convert an HTML page to its title and readable text. Script, style, navigation, footers, forms and similar
 * elements are left out, and so is everything that a visitor of the page does not see (`hidden`, `aria-hidden`,
 * `display: none`…); headings become `# …` lines, list items `- …`, table cells are joined with ` | `, `pre`
 * keeps its layout, raised digits stay raised (10¹⁰), and links are followed by their absolute address in
 * parentheses.
 * @param {string} html
 * @returns {{ title: string, text: string }} title is '' when the page has neither a title nor a heading
 */
export function htmlToText(html) {
  const source = String(html ?? '');
  const result = extract(source, DROPPED);
  if (result.text === '' && /<form[\s>]/i.test(source)) {
    // Some frameworks (ASP.NET Web Forms) wrap the whole page in one form; dropping that would lose everything.
    const withForms = extract(source, new Set([...DROPPED].filter((name) => name !== 'form')));
    if (withForms.text.length >= 200) return withForms;
  }
  return result;
}

/**
 * Split HTML into tags and text. Comments, doctypes and processing instructions are skipped. A tag that never ends
 * (a page cut off in the middle) ends the document, as in browsers.
 * @param {string} html
 * @returns {Generator<HtmlToken, void, void>}
 */
export function* tokenizeHtml(html) {
  const tagStart = /<(\/?)([a-z][^\s/>]{0,31})/iy;
  /** @type {Set<string>} raw-text elements that have no closing tag in the rest of the input */
  const neverClosed = new Set();
  const quotes = { trusted: true };
  let textFrom = 0;
  let pos = 0;
  for (;;) {
    const lt = html.indexOf('<', pos);
    if (lt === -1) break;
    const next = html[lt + 1];
    const isMarkup = next === '!' || next === '?';
    tagStart.lastIndex = lt;
    const tag = isMarkup ? null : tagStart.exec(html);
    if (!isMarkup && !tag) {
      pos = lt + 1; // a literal "<"
      continue;
    }
    if (lt > textFrom) yield { type: 'text', value: html.slice(textFrom, lt) };
    const end = tag ? tagEnd(html, tagStart.lastIndex, quotes) : skipMarkup(html, lt);
    if (end === -1) return;
    pos = end;
    textFrom = end;
    if (!tag) continue;
    const name = tag[2].toLowerCase();
    if (tag[1]) {
      yield { type: 'close', name, index: lt };
      continue;
    }
    yield { type: 'open', name, attrs: html.slice(tagStart.lastIndex, end - 1), index: lt };
    if (!RAW_TEXT.has(name) || neverClosed.has(name)) continue;
    const closing = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
    closing.lastIndex = end;
    const close = closing.exec(html);
    if (close) {
      yield { type: 'text', value: html.slice(end, close.index) };
      pos = close.index;
      textFrom = pos;
    } else if (name === 'title') neverClosed.add(name);
    else return; // what follows is script or style code, never readable text
  }
  if (textFrom < html.length) yield { type: 'text', value: html.slice(textFrom) };
}

/**
 * Index just after the `>` that ends a tag, or -1. A `>` inside a quoted attribute value does not count.
 * @param {string} html
 * @param {number} from
 * @param {{ trusted: boolean }} quotes set to untrusted once quotes turned out to be unbalanced: searching for a
 *   partner that is not there again for every following tag would take quadratic time
 */
function tagEnd(html, from, quotes) {
  const special = /[>"']/g;
  special.lastIndex = from;
  while (quotes.trusted) {
    const match = special.exec(html);
    if (!match) break;
    if (match[0] === '>') return match.index + 1;
    // Only a quote right after "=" delimits a value; <p it's> is a stray apostrophe.
    if (!followsEquals(html, match.index)) continue;
    const partner = html.indexOf(match[0], match.index + 1);
    if (partner === -1) break;
    special.lastIndex = partner + 1;
  }
  quotes.trusted = false;
  const plain = html.indexOf('>', from);
  return plain === -1 ? -1 : plain + 1;
}

/** @param {string} html @param {number} index @returns {boolean} whether `=` and at most a few spaces precede */
function followsEquals(html, index) {
  let i = index - 1;
  while (i > index - 8 && /\s/.test(html[i])) i--;
  return html[i] === '=';
}

/**
 * Index just after a comment, doctype or `<?…>` starting at `from`, or -1.
 * @param {string} html
 * @param {number} from
 */
function skipMarkup(html, from) {
  if (!html.startsWith('<!--', from)) {
    const end = html.indexOf('>', from);
    return end === -1 ? -1 : end + 1;
  }
  const empty = /<!--(?:-?>)/y;
  empty.lastIndex = from;
  if (empty.test(html)) return empty.lastIndex;
  const end = /--!?>/g;
  end.lastIndex = from + 4;
  return end.test(html) ? end.lastIndex : -1;
}

/**
 * Value of one attribute from the text between a tag's name and its `>`, with entities decoded.
 * @param {string} attrs
 * @param {string} name lower case
 * @returns {string | undefined}
 */
export function getAttribute(attrs, name) {
  const attribute = /[\s/]*([^\s=/][^\s=/]*|=)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]*)))?/y;
  for (let match = attribute.exec(attrs); match; match = attribute.exec(attrs)) {
    if (match[1].toLowerCase() === name) return decodeEntities(match[2] ?? match[3] ?? match[4] ?? '', true);
  }
  return undefined;
}

/**
 * @param {string} html
 * @param {Set<string>} dropped
 * @returns {{ title: string, text: string }}
 */
function extract(html, dropped) {
  const lastClose = lastClosingTags(html);
  const out = new TextBuilder();
  const view = new Visibility();
  /** Element being dropped, and how many of that name are open. */
  let skipping = '';
  let skipDepth = 0;
  let raw = '';
  let title = '';

  for (const token of tokenizeHtml(html)) {
    if (token.type === 'text') {
      if (view.isHidden) continue;
      if (raw === 'title' && !skipping) title ||= collapse(decodeEntities(token.value));
      else if (!raw && !skipping) out.text(decodeEntities(token.value));
      continue;
    }
    const { name } = token;
    const open = token.type === 'open';
    if (RAW_TEXT.has(name)) {
      // Without its closing tag a title is not raw text, and must not swallow the page.
      raw = open && lastClosesAfter(lastClose, name, token.index) ? name : '';
      continue;
    }
    const wasHidden = view.isHidden;
    const endsHidden = open ? view.open(name, token.attrs) : view.close(name);
    if (skipping) {
      if (name !== skipping) continue;
      skipDepth += open ? 1 : -1;
      // Unbalanced nesting: after the last closing tag in the page nothing else can end the skipping.
      if (!open && (skipDepth === 0 || !lastClosesAfter(lastClose, name, token.index))) skipping = '';
      continue;
    }
    if (view.isHidden) {
      if (!wasHidden && (PARAGRAPHS.has(name) || LINES.has(name))) out.lineBreak(1);
      continue;
    }
    if (endsHidden) continue; // its opening tag was left out as well
    if (open && dropped.has(name)) {
      // Never closed: dropping it would drop the rest of the page.
      const selfClosing = name === 'svg' && token.attrs.endsWith('/');
      if (lastClosesAfter(lastClose, name, token.index) && !selfClosing) {
        skipping = name;
        skipDepth = 1;
        out.lineBreak(name === 'svg' ? 0 : 1);
      }
      continue;
    }
    if (open) out.open(name, token.attrs, lastClosesAfter(lastClose, name, token.index));
    else out.close(name);
  }
  return { title: title || out.firstHeading, text: out.finish() };
}

/** Position of the last closing tag of each element for which it matters. @param {string} html */
function lastClosingTags(html) {
  /** @type {Map<string, number>} */
  const last = new Map();
  const names = [...DROPPED, ...RAW_TEXT, 'pre'].join('|');
  for (const match of html.matchAll(new RegExp(`</(${names})(?=[\\s/>])`, 'gi'))) {
    last.set(match[1].toLowerCase(), match.index);
  }
  return last;
}

/** @param {Map<string, number>} last @param {string} name @param {number} index */
function lastClosesAfter(last, name, index) {
  return (last.get(name) ?? -1) > index;
}

/** Collects inline text and lays it out in lines. */
class TextBuilder {
  firstHeading = '';
  /** @type {string[]} finished lines, each preceded by its line breaks */
  #out = [];
  /** @type {string[]} text of the current line */
  #inline = [];
  /** Line breaks owed before the next line. */
  #breaks = 0;
  /** `# ` or `- ` waiting for the first text of a heading or list item. */
  #prefix = '';
  #heading = false;
  #lists = 0;
  #pre = 0;
  /** Cells seen in the current table row. */
  #cells = 0;
  #inCell = false;
  /** Open link: its address and where its text starts in `#inline`. */
  #link = { href: '', from: 0 };
  /** Where the raised text that is open starts in `#inline`, or -1. */
  #raised = -1;

  /** @param {string} value */
  text(value) {
    this.#inline.push(value);
  }

  /** @param {number} count */
  lineBreak(count) {
    if (count === 0) return;
    this.#flush();
    this.#breaks = Math.max(this.#breaks, count);
  }

  /** @param {string} name @param {string} attrs @param {boolean} closes whether a closing tag follows somewhere */
  open(name, attrs, closes) {
    if (name === 'sup') {
      this.#raised = this.#inline.length;
      return;
    }
    if (this.#pre > 0) {
      if (name === 'pre') this.#pre++;
      else if (name === 'br') this.#inline.push('\n');
      else this.#preBreak(name);
      return;
    }
    if (name === 'a') {
      this.#endLink();
      const href = linkTarget(getAttribute(attrs, 'href'));
      this.#link = { href, from: this.#inline.length };
    } else if (name === 'br') {
      if (this.#heading || this.#inCell) this.#inline.push(' ');
      else this.lineBreak(1);
    } else if (name === 'td' || name === 'th') {
      if (this.#cells++ > 0) this.#inline.push(' | ');
      this.#inCell = true;
    } else {
      this.#block(name, true);
      if (name === 'pre' && closes) this.#pre = 1;
    }
  }

  /** @param {string} name */
  close(name) {
    if (name === 'sup') {
      this.#endRaised();
      return;
    }
    if (this.#pre > 0) {
      if (name !== 'pre') this.#preBreak(name);
      else if (--this.#pre === 0) this.#flushPre();
      return;
    }
    if (name === 'a') this.#endLink();
    else if (name === 'td' || name === 'th') this.#inCell = false;
    else if (name !== 'br') this.#block(name, false);
  }

  /** @returns {string} */
  finish() {
    if (this.#pre > 0) this.#flushPre();
    this.#flush();
    return this.#out.join('');
  }

  /** @param {string} name @param {boolean} open */
  #block(name, open) {
    const paragraph = PARAGRAPHS.has(name);
    if (!paragraph && !LINES.has(name)) return;
    if (this.#inCell && name === 'div') {
      this.#inline.push(' '); // keeps the cells of a row on one line
      return;
    }
    const isList = name === 'ul' || name === 'ol';
    if (isList && !open) this.#lists = Math.max(0, this.#lists - 1);
    this.lineBreak(paragraph && this.#lists === 0 ? 2 : 1);
    if (isList && open) this.#lists++;
    if (name === 'table' || name === 'tr') {
      this.#cells = 0;
      this.#inCell = false;
    } else if (name === 'li') {
      this.#prefix = open ? `${'  '.repeat(Math.min(MAX_LIST_INDENT, Math.max(0, this.#lists - 1)))}- ` : '';
    } else if (/^h[1-6]$/.test(name)) {
      this.#heading = open;
      this.#prefix = open ? `${'#'.repeat(Number(name[1]))} ` : '';
    }
  }

  /** Highlighters put each line of code in its own block element. @param {string} name */
  #preBreak(name) {
    if (name !== 'div' && name !== 'p' && name !== 'li' && name !== 'tr') return;
    if (this.#inline.length > 0 && !this.#inline[this.#inline.length - 1].endsWith('\n')) this.#inline.push('\n');
  }

  /** 10<sup>10</sup> is not 1010, and the note 2 behind the year 1998 does not make it 19982: use raised digits. */
  #endRaised() {
    const from = this.#raised;
    this.#raised = -1;
    if (from < 1) return;
    const written = this.#inline.slice(from).join('');
    const found = RAISED.exec(written);
    let before = from - 1;
    while (before > 0 && this.#inline[before] === '') before--;
    if (!found || !/[^\s([{]/.test(this.#inline[before].slice(-1))) return;
    const address = found[1] ?? '';
    const raised = written.slice(0, written.length - address.length).replace(/[\s+]/g, '')
      .replace(/[-\u2212\u2013]/g, '⁻').replace(/\d/g, (digit) => RAISED_DIGITS[Number(digit)]);
    this.#inline.length = from;
    this.#inline.push(raised + address);
  }

  /** Append the address of the link that ends here, unless its text already says it. */
  #endLink() {
    const { href, from } = this.#link;
    this.#link = { href: '', from: 0 };
    if (!href) return;
    const label = collapse(this.#inline.slice(from).join(''));
    if (label === '') return;
    if (withoutTrailingSlash(label) === withoutTrailingSlash(href)) return;
    const spaceAfter = /\s/.test(this.#inline[this.#inline.length - 1].slice(-1)) ? ' ' : '';
    this.#inline.push(` (${href})${spaceAfter}`);
  }

  #flush() {
    if (this.#inline.length === 0) return;
    const { href, from } = this.#link;
    // A block inside a link: the address goes behind the first line that has text.
    if (href && collapse(this.#inline.slice(from).join('')) !== '') this.#endLink();
    else this.#link.from = 0;
    let line = collapse(this.#inline.join(''));
    this.#inline = [];
    this.#raised = -1;
    if (this.#cells > 0 && /^[| ]*$/.test(line)) line = '';
    if (line === '') return;
    if (this.#heading) this.firstHeading ||= line;
    this.#emit(this.#prefix + line);
    this.#prefix = '';
  }

  #flushPre() {
    this.#pre = 0;
    const lines = this.#inline.join('').replace(/\r\n?/g, '\n').trimEnd().split('\n');
    this.#inline = [];
    this.#link = { href: '', from: 0 };
    const first = lines.findIndex((line) => line.trim() !== '');
    if (first !== -1) this.#emit(stripControls(lines.slice(first).join('\n')));
    this.#prefix = '';
    this.#breaks = 2;
  }

  /** @param {string} text */
  #emit(text) {
    if (this.#out.length > 0) this.#out.push('\n'.repeat(Math.max(1, this.#breaks)));
    this.#out.push(text);
    this.#breaks = 0;
  }
}

/** @param {string | undefined} href @returns {string} the address when it is worth showing, else '' */
function linkTarget(href) {
  const url = (href ?? '').replace(/[\t\r\n]/g, '').trim();
  return /^https?:\/\/[^/]/i.test(url) && url.length <= MAX_LINK_CHARS ? url.replaceAll(' ', '%20') : '';
}

/** @param {string} url */
function withoutTrailingSlash(url) {
  return url.endsWith('/') ? url.slice(0, -1) : url;
}

/** One line, single spaces, no invisible characters. @param {string} text */
function collapse(text) {
  return stripControls(text.replace(/\s+/g, ' ')).trim();
}

/** @param {string} text */
function stripControls(text) {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u00ad\u200b\u2060\ufeff]/g, '');
}

/* ───────────── entities ───────────── */

/** Names of U+00A0 … U+00FF, in order. These also work without the closing semicolon. */
const LATIN1 = `nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3
  acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring
  AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times
  Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute
  ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc
  uuml yacute thorn yuml`.split(/\s+/);

/** The other names in common use, as `name character` pairs. */
const OTHERS = `quot " amp & lt < gt > apos ' OElig Œ oelig œ Scaron Š scaron š Zcaron Ž zcaron ž Yuml Ÿ fnof ƒ circ ˆ
  tilde ˜ Alpha Α Beta Β Gamma Γ Delta Δ Epsilon Ε Zeta Ζ Eta Η Theta Θ Iota Ι Kappa Κ Lambda Λ Mu Μ Nu Ν Xi Ξ Omicron Ο
  Pi Π Rho Ρ Sigma Σ Tau Τ Upsilon Υ Phi Φ Chi Χ Psi Ψ Omega Ω alpha α beta β gamma γ delta δ epsilon ε zeta ζ eta η
  theta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ omicron ο pi π rho ρ sigmaf ς sigma σ tau τ upsilon υ phi φ chi χ psi ψ
  omega ω ndash – mdash — horbar ― lsquo ‘ rsquo ’ sbquo ‚ ldquo “ rdquo ” bdquo „ dagger † Dagger ‡ bull • hellip …
  permil ‰ prime ′ Prime ″ lsaquo ‹ rsaquo › oline ‾ frasl ⁄ euro € trade ™ larr ← uarr ↑ rarr → darr ↓ harr ↔ crarr ↵
  lArr ⇐ uArr ⇑ rArr ⇒ dArr ⇓ hArr ⇔ forall ∀ part ∂ exist ∃ empty ∅ nabla ∇ isin ∈ notin ∉ ni ∋ prod ∏ sum ∑ minus −
  lowast ∗ radic √ prop ∝ infin ∞ ang ∠ and ∧ or ∨ cap ∩ cup ∪ int ∫ there4 ∴ sim ∼ cong ≅ asymp ≈ ne ≠ equiv ≡
  le ≤ ge ≥ sub ⊂ sup ⊃ nsub ⊄ sube ⊆ supe ⊇
  oplus ⊕ otimes ⊗ perp ⊥ sdot ⋅ lceil ⌈ rceil ⌉ lfloor ⌊ rfloor ⌋ lang ⟨ rang ⟩ loz ◊
  spades ♠ clubs ♣ hearts ♥ diams ♦ check ✓ cross ✗ star ☆ starf ★ phone ☎ num # excl ! dollar $ percnt % lpar ( rpar )
  ast * plus + comma , period . sol / colon : semi ; equals = quest ? commat @ lsqb [ lbrack [ bsol \\ rsqb ] rbrack ]
  Hat ^ lowbar _ grave \` lcub { lbrace { verbar | vert | rcub } rbrace }`.split(/\s+/);

/** @type {Map<string, string>} */
const ENTITIES = new Map([
  ...LATIN1.map((name, i) => /** @type {[string, string]} */ ([name, String.fromCharCode(0xa0 + i)])),
  ...OTHERS.flatMap((name, i) => (i % 2 === 0 ? [/** @type {[string, string]} */ ([name, OTHERS[i + 1]])] : [])),
  ['Tab', '\t'], ['NewLine', '\n'], ['ensp', '\u2002'], ['emsp', '\u2003'], ['thinsp', '\u2009'],
  ['zwnj', '\u200c'], ['zwj', '\u200d'], ['lrm', '\u200e'], ['rlm', '\u200f'],
  ['AMP', '&'], ['LT', '<'], ['GT', '>'], ['QUOT', '"'], ['COPY', '©'], ['REG', '®'],
]);
const WITHOUT_SEMICOLON = new Set([...LATIN1, 'amp', 'lt', 'gt', 'quot', 'AMP', 'LT', 'GT', 'QUOT', 'COPY', 'REG']);

/** What browsers show for the numbers 128 – 159, which old pages take from the Windows-1252 character set. */
const WINDOWS_1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/**
 * Decode named and numeric character references once. Unknown names stay as they are.
 * @param {string} text
 * @param {boolean} [inAttribute] names without a semicolon stay (`?a=1&copy=2` is a query string, not a © sign)
 * @returns {string}
 */
export function decodeEntities(text, inAttribute = false) {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(?:#(?:x([0-9a-f]{1,16})|([0-9]{1,16}))|([a-z][a-z0-9]{1,31}))(;?)/gi,
    (whole, hex, decimal, name, semicolon) => {
      if (name === undefined) return fromCodePoint(hex ? Number.parseInt(hex, 16) : Number(decimal));
      if (!semicolon && (inAttribute || !WITHOUT_SEMICOLON.has(name))) return whole;
      return ENTITIES.get(name) ?? whole;
    },
  );
}

/** @param {number} code */
function fromCodePoint(code) {
  if (code >= 128 && code < 160) return WINDOWS_1252[code - 128];
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd';
  return String.fromCodePoint(code);
}
