// @ts-check
/**
 * Where a sentence ends. "Dr. Smith", "13. März", "v1.2.3", "e.g. this" and "(as of May 2020)" hold full stops that end
 * nothing, and "reduced.Seven" has lost the space behind one that does. English and German; other languages with the
 * same marks work, only with more mistakes at abbreviations.
 */

/** After these a full stop never ends a sentence. */
const TITLES = new Set(`dr prof mr mrs ms mme st vs cf fig figs eq eqs sec ch vol vols pp p approx ca resp incl excl
  dept est gen gov lt col ref refs e.g i.e z.b d.h u.a o.ä s.o s.u v.a i.d.r evtl ggf bzw sog abb nr art abs bd hrsg jh
  jhd vgl p.ej núm rd inkl max min bspw`.split(/\s+/));
/** After these it ends one only when the next word usually opens a sentence. */
const UNCLEAR = new Set(`inc ltd co corp jr sr u.s u.k u.n e.u a.m p.m ph.d b.sc m.sc d.c mio mrd jan feb mar apr jun
  jul aug sep sept oct nov dec okt dez mär tsd`.split(/\s+/));
const OPENERS = new Set(`the a an this that these those it its he she they we you i in on at by for from to with as if
  when while since after before however but and or so then there here most many some all no not both each such other
  others our their his her der die das ein eine einer dieser diese dieses es er sie wir ihr im in am an auf bei für mit
  nach vor seit von zu wenn da als jedoch aber und auch nur so hier dort beide viele einige alle le la les un
  une il elle el los las
  en`.split(/\s+/));
/** "13. März", "19. Jahrhundert": the full stop makes a German ordinal number. */
const AFTER_ORDINAL = new RegExp('^(?:januar|jänner|februar|märz|april|mai|juni|juli|august|september|oktober|november'
  + '|dezember|jahrhundert|auflage|platz|stelle|lebensjahr|weltkrieg)', 'i');

const FOOTNOTE = String.raw`(?:<sup>[^\n]{0,60}?<\/sup>|\[(?:\d{1,3}|[a-z]|citation needed ?|quantify)\])`;
/** The mark, closing quotation marks and brackets, footnote marks, then a space or the end. */
const END = new RegExp(String.raw`(?<![.!?…؟])([.!?…؟]+|[。！？])(?:["'”’»)\]*_]|\s?${FOOTNOTE})*`
  // Chinese and Japanese have no space there.
  + String.raw`(?=\s|$|(?<=[。！？])(?!["'”’»)\]」』）]))`, 'gu');
const LOST_SPACE = /(?<=(?:^|\s)\p{Ll}{3,30}|[)\]%])\.(?=\p{Lu}[\p{Ll}-]{1,40} \p{Ll})/gu;
/** How the tools for registers tell what a package or project says about itself; that can be several sentences. */
const DESCRIPTION = /(?<![\p{L}\p{N}])The description of [^"\n]{1,200} is "/gu;
const END_OF_DESCRIPTION = /"\.(?=\s|$)/;
const MAX_DESCRIPTION = 3000;
/** Before the next word stand only signs that open something. */
const NEXT_WORD = /^\s*(?:["'“”‘’„«»(\[*_`]|<[^<>]{1,40}>)*([\p{L}\p{N}]?[\p{L}\p{N}'’]*)/u;

/**
 * @param {string} text a paragraph or a list item
 * @returns {number[]} places behind the ends of sentences, in order; the end of the text is not among them
 */
export function sentenceEnds(text) {
  const ends = [];
  for (const match of text.matchAll(END)) {
    const at = match.index + match[0].length;
    if (at < text.length && endsSentence(text, match.index, match[1], at)) ends.push(at);
  }
  for (const { index } of text.matchAll(LOST_SPACE)) ends.push(index + 1);
  const whole = descriptionsIn(text);
  return ends.filter((at) => !whole.some(([from, to]) => at > from && at < to)).sort((a, b) => a - b);
}

/**
 * Cut in two, a description would lose its end and the closing quotation mark, and half of it would stand for all.
 * @param {string} text
 * @returns {Array<[number, number]>} where they begin and end
 */
function descriptionsIn(text) {
  /** @type {Array<[number, number]>} */
  const found = [];
  for (const { index, 0: opening } of text.matchAll(DESCRIPTION)) {
    const from = index + opening.length;
    const end = END_OF_DESCRIPTION.exec(text.slice(from, from + MAX_DESCRIPTION));
    if (end) found.push([index, from + end.index + end[0].length]);
  }
  return found;
}

/**
 * @param {string} text
 * @param {number} markAt place of the mark
 * @param {string} mark
 * @param {number} at behind the mark and all that belongs to it
 */
function endsSentence(text, markAt, mark, at) {
  if (/[。！？]/.test(mark)) return true;
  const next = NEXT_WORD.exec(text.slice(at, at + 120))?.[1] ?? '';
  if (/^\p{Ll}/u.test(next)) return false;
  // "(jap. 北橋)" and "… of the Earth (as of May 2020)." stay whole.
  if (isInBrackets(text, markAt) || /^\s*\([^()]{1,60}\)[.;]/.test(text.slice(at, at + 80))) return false;
  if (mark !== '.') return true;
  const before = /(?:^|[\s("'“„«\[>])([^\s("'“„«\[>]*)$/u.exec(text.slice(Math.max(0, markAt - 40), markAt))?.[1] ?? '';
  const word = before.toLowerCase();
  const opens = OPENERS.has(next.toLowerCase());
  if (TITLES.has(word) || (word === 'no' && /^\d/.test(next))) return false;
  if (/\d\s?\p{L}$/u.test(text.slice(Math.max(0, markAt - 4), markAt))) return true; // "It is 210 m."
  // "Inc.", "J. Smith" and "z. B." go on; "vitamin D. The" does not.
  if (UNCLEAR.has(word) || /^\p{L}(?:\.\p{L})*$/u.test(before)) return opens;
  // "1. The first" is the number of an item.
  if (/^\d{1,2}$/.test(before)) return !AFTER_ORDINAL.test(next) && markAt - before.length > 0;
  return true;
}

/** Whether a bracket is open at this place and closes soon. @param {string} text @param {number} at */
function isInBrackets(text, at) {
  const before = text.slice(Math.max(0, at - 150), at);
  const after = text.slice(at, at + 150);
  const close = after.indexOf(')');
  return before.lastIndexOf('(') > before.lastIndexOf(')') && close !== -1 && !after.slice(0, close).includes('(');
}
