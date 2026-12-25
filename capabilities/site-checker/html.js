// @ts-check
/**
 * Just enough HTML scanning for link checking. One linear pass, so that malformed or hostile pages cannot make it slow.
 */

/**
 * @typedef {object} PageInfo
 * @property {boolean} hasTitle
 * @property {string[]} duplicateIds
 * @property {string} base href of the first `<base>`, or ''
 * @property {string[]} links targets a visitor can navigate to
 * @property {{ kind: 'script' | 'style' | 'image' | 'file', url: string }[]} assets
 */

/** Elements whose content is text up to the matching end tag. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);
/** `<link rel>` values that make the browser load the target. */
const LOADED_RELS = new Set([
  'stylesheet', 'icon', 'apple-touch-icon', 'mask-icon', 'manifest', 'preload', 'modulepreload',
]);

/** @param {string} html @returns {PageInfo} */
export function readPage(html) {
  /** @type {PageInfo} */
  const page = { hasTitle: false, duplicateIds: [], base: '', links: [], assets: [] };
  /** @type {Set<string>} */
  const ids = new Set();
  /** @type {Set<string>} */
  const duplicates = new Set();
  let svgDepth = 0;
  let templateDepth = 0;
  let at = 0;

  for (;;) {
    at = html.indexOf('<', at);
    if (at === -1) break;
    if (html.startsWith('<!--', at)) {
      const end = html.indexOf('-->', at + 4);
      if (end === -1) break;
      at = end + 3;
      continue;
    }
    const tag = readTag(html, at);
    if (tag === null) break; // never closed: browsers drop the rest as well
    if (!tag.name) {
      at += 1;
      continue;
    }
    at = tag.end;
    const { name, closing, selfClosing, attributes } = tag;
    if (closing) {
      if (name === 'svg') svgDepth = Math.max(0, svgDepth - 1);
      if (name === 'template') templateDepth = Math.max(0, templateDepth - 1);
      continue;
    }
    if (name === 'svg' && !selfClosing) svgDepth++;
    if (name === 'template') templateDepth++;

    const id = attributes.get('id');
    if (id && templateDepth === 0) {
      if (ids.has(id)) duplicates.add(id);
      ids.add(id);
    }
    if (templateDepth === 0) collectUrls(page, name, attributes);

    if (RAW_TEXT.has(name) && !(svgDepth > 0 && selfClosing)) {
      const close = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
      close.lastIndex = at;
      const end = close.exec(html);
      const text = html.slice(at, end ? end.index : html.length);
      if (name === 'title' && svgDepth === 0 && text.trim() !== '') page.hasTitle = true;
      if (!end) break;
      at = end.index;
    }
  }
  page.duplicateIds = [...duplicates];
  return page;
}

/**
 * @typedef {object} Tag
 * @property {string} name
 * @property {boolean} closing
 * @property {boolean} selfClosing
 * @property {Map<string, string>} attributes
 * @property {number} end index after `>`
 */

/**
 * @param {string} html
 * @param {number} start index of `<`
 * @returns {Tag | null} null when the tag is never closed; an empty name when this is not a tag
 */
function readTag(html, start) {
  const attributes = new Map();
  const head = /<(\/?)([a-zA-Z][^\s/>]{0,60})/y;
  head.lastIndex = start;
  const match = head.exec(html);
  if (!match) return { name: '', closing: false, selfClosing: false, attributes, end: start + 1 };
  let at = head.lastIndex;
  let selfClosing = false;
  const name = match[2].toLowerCase();
  for (;;) {
    while (at < html.length && /[\s/]/.test(html[at])) {
      selfClosing = html[at] === '/';
      at++;
    }
    if (at >= html.length) return null;
    if (html[at] === '>') return { name, closing: match[1] === '/', selfClosing, attributes, end: at + 1 };
    selfClosing = false;

    const nameStart = at;
    at++; // a leading "=" belongs to the name
    while (at < html.length && !/[\s/>=]/.test(html[at])) at++;
    const attribute = html.slice(nameStart, at).toLowerCase();
    while (at < html.length && /\s/.test(html[at])) at++;
    let value = '';
    if (html[at] === '=') {
      at++;
      while (at < html.length && /\s/.test(html[at])) at++;
      const quote = html[at];
      if (quote === '"' || quote === "'") {
        const end = html.indexOf(quote, at + 1);
        if (end === -1) return null;
        value = html.slice(at + 1, end);
        at = end + 1;
      } else {
        const valueStart = at;
        while (at < html.length && !/[\s>]/.test(html[at])) at++;
        value = html.slice(valueStart, at);
      }
    }
    if (!attributes.has(attribute)) attributes.set(attribute, decodeEntities(value));
  }
}

/** @param {PageInfo} page @param {string} name @param {Map<string, string>} attributes */
function collectUrls(page, name, attributes) {
  /** @param {PageInfo['assets'][number]['kind']} kind @param {string | undefined} url */
  const asset = (kind, url) => {
    if (url?.trim()) page.assets.push({ kind, url: url.trim() });
  };
  const src = attributes.get('src');
  const href = attributes.get('href');
  switch (name) {
    case 'base':
      page.base ||= href?.trim() ?? '';
      break;
    case 'a':
    case 'area':
      if (href?.trim()) page.links.push(href.trim());
      break;
    case 'iframe':
      if (src?.trim()) page.links.push(src.trim());
      break;
    case 'script':
      asset('script', src);
      break;
    case 'link': {
      const rels = (attributes.get('rel') ?? '').toLowerCase().split(/\s+/);
      if (rels.includes('stylesheet')) asset('style', href);
      else if (rels.some((rel) => LOADED_RELS.has(rel))) asset('file', href);
      break;
    }
    case 'img':
    case 'source':
      asset(name === 'img' ? 'image' : 'file', src);
      // Candidates are separated by a comma and white space; commas without it belong to the URL.
      for (const candidate of (attributes.get('srcset') ?? '').split(/,\s+/)) {
        asset('image', candidate.trim().split(/\s+/)[0]);
      }
      break;
    case 'video':
      asset('image', attributes.get('poster'));
      asset('file', src);
      break;
    case 'audio':
    case 'embed':
    case 'track':
      asset('file', src);
      break;
    case 'input':
      if ((attributes.get('type') ?? '').toLowerCase() === 'image') asset('image', src);
      break;
    default:
  }
}

/** Entities that matter in URLs and ids. @param {string} text */
function decodeEntities(text) {
  if (!text.includes('&')) return text;
  /** @type {Record<string, string>} */
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|quot|apos|lt|gt));/gi, (all, dec, hex, name) => {
    if (name) return named[name.toLowerCase()];
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}
