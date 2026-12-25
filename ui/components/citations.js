// @ts-check
import { h } from '../dom.js';
import { safeHref } from '../markdown.js';
import { externalLink } from './ui.js';

/** Sources of an answer. Only web addresses become links. @param {any} citations */
export function citationList(citations) {
  if (!Array.isArray(citations) || citations.length === 0) return null;
  return h('div', { class: 'citations' }, h('p', { class: 'citations-title' }, 'Sources'),
    h('ul', { class: 'plain-list' }, citations.map((c) => {
      const title = String(c?.title || c?.uri || 'Source');
      const url = safeHref(c?.uri);
      return h('li', null, h('span', { class: 'meta' }, `[${c?.n ?? '?'}] `), url ? externalLink(url, title) : title);
    })));
}
