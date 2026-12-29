// @ts-check
/**
 * An answer with its sources. The numbers in the text open the source: its words, its date and what kind of page it is.
 *
 * All of it comes from models and web pages, so it goes through the safe Markdown renderer and is only moved around
 * afterwards, as nodes. The report of a deep research escapes the brackets of page texts, so a "[1]" on a page never
 * looks like one of our numbers.
 */
import { append, h, uid } from '../dom.js';
import { formatNumber } from '../format.js';
import { renderMarkdown, safeHref } from '../markdown.js';
import { button, externalLink } from './ui.js';

/** The heads of the table with the quotations, as src/research/deep/report.js writes them. */
export const EVIDENCE_HEAD = ['No.', 'What it says', 'Word for word', 'Source', 'Kind and date'];

// Two characters that no font has a sign for stand around a number while the text goes through the renderer.
const STRAY = /[\uE000\uE001]/g;
const MARKED = /\uE000(\d+)\uE001/;
const NUMBER = /\\[^]|\[(\d{1,3})\](?!\()/g;

/**
 * @param {string} markdown
 * @param {{ has(n: number): boolean }} known the numbers that have a source; others stay plain text
 * @returns {string}
 */
export const markNumbers = (markdown, known) => markdown.replace(STRAY, '')
  .replace(NUMBER, (all, n) => (n !== undefined && known.has(Number(n)) ? `\uE000${n}\uE001` : all));

/** @param {string} text @returns {Array<string | number>} the text, with a number for each mark in it */
export const splitMarks = (text) => text.split(MARKED)
  .map((part, i) => (i % 2 === 1 ? Number(part) : part)).filter((part) => part !== '');

/** Sources of an answer. Only web addresses become links. @param {any} citations */
export function citationList(citations) {
  if (!Array.isArray(citations) || citations.length === 0) return null;
  return h('div', { class: 'citations' }, h('p', { class: 'citations-title' }, 'Sources'),
    h('ul', { class: 'plain-list' }, citations.map((c) =>
      h('li', null, h('span', { class: 'meta' }, `[${c?.n ?? '?'}] `), sourceLink(c)))));
}

/** @param {any} c */
const titleOf = (c) => String(c?.title || c?.uri || 'Source');

/** @param {any} c */
function sourceLink(c) {
  const url = safeHref(c?.uri);
  return url ? externalLink(url, titleOf(c)) : titleOf(c);
}

/**
 * @param {{ answerMd?: unknown, citations?: unknown }} answer
 * @param {string} key of this answer, different for each one on the page
 */
export function answerView({ answerMd, citations }, key) {
  const list = Array.isArray(citations) ? citations : [];
  const sources = new Map(list.map((c) => [Number(c?.n), c]));
  const markdown = markNumbers(String(answerMd ?? ''), sources);
  // A deep report starts with headings of the second level: without this, one level would be left out below ours.
  const text = renderMarkdown(markdown, { headingOffset: /^# /m.test(markdown) ? 2 : 1 });
  text.classList.add('answer');
  const quoted = takeEvidence(text, key);
  linkNumbers(text, (n) => {
    const source = sources.get(n);
    return h('button', {
      type: 'button', class: 'cite', 'aria-haspopup': 'dialog', 'aria-label': `Source ${n}: ${titleOf(source)}`,
      on: { click: () => showSource(n, quoted.get(n)?.cloneNode(true) ?? h('p', null, sourceLink(source))) },
    }, String(n));
  });
  return quoted.size > 0 ? text : h('div', null, text, citationList(list));
}

/**
 * Turns the marks into buttons. A button cannot stand inside a link, and code shows what was written.
 * @param {HTMLElement} root @param {(n: number) => HTMLElement} toButton
 */
function linkNumbers(root, toButton) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  /** @type {Text[]} */
  const texts = [];
  while (walker.nextNode()) {
    const node = /** @type {Text} */ (walker.currentNode);
    if (MARKED.test(node.data)) texts.push(node);
  }
  for (const node of texts) {
    const isPlain = node.parentElement?.closest('a, code');
    const nodes = splitMarks(node.data).map((part) => {
      if (typeof part === 'string') return part;
      return isPlain ? `[${part}]` : toButton(part);
    });
    node.replaceWith(...nodes);
  }
}

/**
 * The table with the quotations is too wide for most screens, so each row becomes an entry of a list.
 * @param {HTMLElement} root @param {string} key
 * @returns {Map<number, HTMLElement>} what stands about each number; empty for an answer without this table
 */
function takeEvidence(root, key) {
  /** @type {Map<number, HTMLElement>} */
  const entries = new Map();
  const headOf = (/** @type {Element} */ t) => [...t.querySelectorAll('th')].map((th) => th.textContent).join('|');
  const table = [...root.querySelectorAll('table')].findLast((t) => headOf(t) === EVIDENCE_HEAD.join('|'));
  if (!table) return entries;
  for (const row of table.querySelectorAll('tbody tr')) {
    const [number, said, quote, source, facts] = [...row.children].map((cell) => [...cell.childNodes]);
    // "As quoted" needs no line of its own: the quotation stands right below.
    if (said[0] instanceof Text) said[0].data = said[0].data.replace(/^\(as quoted\)\s*/, '');
    const entry = h('div', { class: 'evidence' });
    append(entry, [
      said.some((node) => node.textContent) ? h('p', null, said) : null,
      h('blockquote', { class: 'request' }, quote), h('p', { class: 'meta' }, source, ' · ', facts),
    ]);
    entries.set(Number(number[0]?.textContent), entry);
  }
  const count = entries.size === 1 ? 'the quotation' : `all ${formatNumber(entries.size)} quotations`;
  const all = h('details', { dataset: { key: `evidence-${key}` } }, h('summary', null, `Show ${count}`),
    h('ul', { class: 'evidence-list' }, [...entries].map(([n, entry]) => h('li', null,
      h('span', { class: 'evidence-number' }, h('span', { class: 'visually-hidden' }, 'Source '), n), entry))));
  (table.closest('.scroll-x') ?? table).replaceWith(all);
  return entries;
}

/** @param {number} n @param {Node} content */
function showSource(n, content) {
  const id = uid('source');
  const dialog = h('dialog', { 'aria-labelledby': id },
    h('form', { method: 'dialog' }, h('h2', { id }, `Source ${n}`), h('div', { class: 'dialog-body' }, content),
      h('div', { class: 'dialog-actions' }, button('Close', { type: 'submit' }))));
  // The browser gives the focus back to the number.
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
