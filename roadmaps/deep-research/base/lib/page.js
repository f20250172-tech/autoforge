// @ts-check
/**
 * Reads what a web page says about itself for machines: its data for search engines (JSON-LD), its meta tags and its
 * marked times. Pages come from anywhere and are cut off somewhere, so every place is read once, from the front to the
 * back: a page of 2 MB that was made to be slow takes no longer than any other.
 */
import { onlyDay } from './day.js';
import { decodeEntities, textOf } from './html.js';

/** @typedef {Record<string, string>} Texts names in small letters, values with their entities decoded */
/** @typedef {{ value: string, means: 'published' | 'changed' | '' }} Time */
/**
 * @typedef {object} Page
 * @property {Record<string, any>[]} data the things of all JSON-LD blocks, also of lists and of "@graph"
 * @property {Texts} meta name of the meta tag → its content, the first one when there are several; "" for an itemprop
 *   that stands there with different contents
 * @property {Time[]} times the <time> elements of the page itself, not those of comments and of other articles
 */
/** @typedef {{ name: string, isEnd: boolean, attributes: Texts, end: number, content: string }} Tag */

const NAME = /<(\/?)([a-z][^\s/>]*)/iy;
const SPACE = /[\s/]*/y;
const ATTRIBUTE = /([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
/** More say nothing new, and each costs a little time. */
const MOST_TIMES = 1_000;
/** What stands in these is no part of the page, even when it looks like tags. The search ignores small and big letters.
 * @type {Map<string, RegExp>} */
const CLOSED = new Map(['script', 'style', 'template', 'noscript', 'textarea', 'title']
  .map((name) => [name, new RegExp(`</${name}`, 'gi')]));

/** The types of data that are a page: "NewsArticle", "https://schema.org/BlogPosting". A picture, a film and a comment
 * have days of their own. */
const IS_PAGE = /(?:Article|Posting|Page|Report|Recipe|HowTo)$/;
/** In front of the address of a page that an archive has stored. */
const ARCHIVE = /^https?:\/\/web\.archive\.org\/web\/\d+(?:[a-z]{2}_)?\/(?=https?:\/\/)/;

/** Parts that are never what the page is about, and those where the class or id tells it. */
const ASIDE = ['aside', 'nav'];
const BOXES = ['article', 'section', 'div', 'footer', 'ul', 'ol', 'li', 'table', 'figure'];
/** Words that tell it. "has-sidebar" is the name of a part beside which something else stands. */
const FOREIGN = new RegExp('(?:^|(?<!\\b(?:has|with|no))[-_]|\\s)(?:comments?|repl(?:y|ies)|related|recent|recommended|'
  + 'sidebar|widget|teasers?|latest|popular|trending|read-?more|more-(?:news|posts|stories|articles))(?![a-z])', 'i');

/** @param {RegExp} pattern @param {string} text @param {number} at */
function matchAt(pattern, text, at) {
  pattern.lastIndex = at;
  return pattern.exec(text);
}

/** @param {string} html @param {(tag: Tag) => void} onTag */
function eachTag(html, onTag) {
  for (let at = html.indexOf('<'); at !== -1; at = html.indexOf('<', at)) {
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end === -1) return;
      at = end + 3;
      continue;
    }
    const start = matchAt(NAME, html, at);
    if (!start) {
      at += 1;
      continue;
    }
    /** @type {Texts} */
    const attributes = Object.create(null);
    let end = at + start[0].length;
    for (;;) {
      end += matchAt(SPACE, html, end)?.[0].length ?? 0;
      const attribute = matchAt(ATTRIBUTE, html, end);
      if (!attribute) break;
      attributes[attribute[1].toLowerCase()] ??= decodeEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
      end += attribute[0].length;
    }
    if (html[end] !== '>') return; // the page was cut off in this tag
    const tag = { name: start[2].toLowerCase(), isEnd: start[1] !== '', attributes, end: end + 1, content: '' };
    const close = tag.isEnd ? undefined : CLOSED.get(tag.name);
    at = tag.end;
    if (close) {
      at = matchAt(close, html, tag.end)?.index ?? html.length;
      tag.content = html.slice(tag.end, at);
    }
    onTag(tag);
  }
}

/** @param {string} text of a JSON-LD block @returns {unknown} null when it cannot be read */
function dataIn(text) {
  // Line breaks inside a text and a comma behind the last entry are the usual mistakes, and search engines allow them.
  const oneLine = text.replace(/[\u0000-\u001f]+/g, ' ');
  for (const json of [oneLine, oneLine.replace(/,(?=\s*[}\]])/g, '')]) {
    try {
      return JSON.parse(json);
    } catch {
      // The next way to read it, or none.
    }
  }
  return null;
}

/** @param {unknown} data @returns {Record<string, any>[]} */
function thingsIn(data) {
  /** @type {any[]} */
  const left = [data];
  // The list grows while it is read. A function that calls itself could be sent too deep by a page.
  for (const one of left) {
    if (Array.isArray(one)) for (const inner of one) left.push(inner);
    else if (Array.isArray(one?.['@graph'])) for (const inner of one['@graph']) left.push(inner);
  }
  return left.filter((one) => typeof one === 'object' && one !== null && !Array.isArray(one));
}

/** @param {Texts} attributes of a <time> @returns {Time['means']} */
function meaningOf({ itemprop = '', class: names = '', pubdate }) {
  const has = (/** @type {string} */ words) => new RegExp(`(?:^|\\s)(?:${words})(?:\\s|$)`, 'i').test(names);
  if (/datePublished/i.test(itemprop) || pubdate !== undefined || has('published|dt-published')) return 'published';
  if (/dateModified/i.test(itemprop) || has('updated|modified|dt-updated')) return 'changed';
  return has('entry-date|post-date') ? 'published' : '';
}

/** @param {unknown} html of a page, or its beginning @returns {Page} */
export function readPage(html) {
  /** @type {Page} */
  const page = { data: [], meta: Object.create(null), times: [] };
  const text = typeof html === 'string' ? html : '';
  /** The part about something else in which we are. @type {{ name: string, depth: number } | null} */
  let foreign = null;
  eachTag(text, ({ name, isEnd, attributes, end, content }) => {
    const about = `${attributes.id ?? ''} ${attributes.class ?? ''} ${attributes.itemprop ?? ''}`;
    if (foreign) {
      if (name === foreign.name) foreign.depth += isEnd ? -1 : 1;
      if (foreign.depth === 0) foreign = null;
    } else if (!isEnd && (ASIDE.includes(name) || (BOXES.includes(name) && FOREIGN.test(about)))) {
      foreign = { name, depth: 1 };
    }
    if (isEnd) return;
    if (name === 'script' && /^\s*application\/ld\+json/i.test(attributes.type ?? '')) {
      for (const thing of thingsIn(dataIn(content))) page.data.push(thing);
    } else if (name === 'meta') {
      const { content: value = '', itemprop } = attributes;
      for (const key of [attributes.property, attributes.name, attributes['http-equiv']]) {
        if (key) page.meta[key.trim().toLowerCase()] ??= value;
      }
      // These can belong to a thing in the page, such as each work in a list of references. Then there are several.
      const key = itemprop?.trim().toLowerCase();
      if (key && !foreign) page.meta[key] = (page.meta[key] ?? value) === value ? value : '';
    } else if (name === 'time' && !foreign && !FOREIGN.test(about) && page.times.length < MOST_TIMES) {
      const [inside] = text.slice(end, end + 300).split(/<\/time/i);
      page.times.push({ value: attributes.datetime ?? textOf(inside), means: meaningOf(attributes) });
    }
  });
  return page;
}

/** The same for all ways to write the address of one page. @param {unknown} address @param {string} url of the page */
function plainAddress(address, url) {
  const own = url.replace(ARCHIVE, '');
  // Many pages leave out what they share with their own address: "/news/tides" and "#article".
  if (typeof address !== 'string' || !address.trim() || !URL.canParse(address, own)) return '';
  const { host, pathname } = new URL(address.replace(ARCHIVE, ''), own);
  return `${host.replace(/^www\./, '')}${pathname}`.replace(/\/$/, '').toLowerCase();
}

/**
 * @param {Record<string, any>} thing one of `data` @param {string} url of the page
 * @returns {boolean} the thing says that it is what this page is about
 */
export function isThisPage(thing, url) {
  const main = [thing.mainEntityOfPage].flat()[0];
  return [thing.url, thing['@id'], main, main?.['@id'], main?.url]
    .some((address) => plainAddress(address, url) !== '' && plainAddress(address, url) === plainAddress(url, url));
}

/**
 * What the data for search engines says about the page itself. Things of another type do not count. When those that do
 * name different days, the page is a list of articles, and only the entry about this page can tell its day.
 * @param {Page['data']} data @param {string} field "datePublished" or "dateModified" @param {string} url of the page
 * @returns {string} as dayOf gives it, or "" when there is none, or more than one that could be meant
 */
export function dayInData(data, field, url) {
  const pages = data.filter((thing) => [thing['@type']].flat().some((type) => IS_PAGE.test(String(type).trim())));
  const dayOfAll = (/** @type {Page['data']} */ things) => onlyDay(things.map((thing) => thing[field]));
  return dayOfAll(pages) || dayOfAll(pages.filter((thing) => isThisPage(thing, url)));
}
