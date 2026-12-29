// @ts-check
/**
 * Reads the XML of feeds and interfaces. No name spaces, no document types: a source that needs more has a JSON form.
 *
 *   const feed = parseXml(text);
 *   for (const entry of all(feed, 'entry')) console.log(textIn(entry, 'title'));
 *   const address = all(feed, 'link')[0]?.attributes.href;
 */
import { decodeEntities, oneLine } from './html.js';
import { SourceError } from './http.js';

/** @typedef {{ name: string, attributes: Record<string, string>, children: Node[], text: string }} Node
 *   text: also that of the elements inside */

/** One part of a file: CDATA, a comment, an instruction, a DOCTYPE, a tag or a text. */
const PART = new RegExp([
  /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>/,
  /<(\/?)([^\s/>]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/,
].map(({ source }) => source).join('|'), 'gi');

/** @param {string} xml @returns {Node} an element without a name that holds the document */
export function parseXml(xml) {
  /** @type {Node} */
  const root = { name: '', attributes: {}, children: [], text: '' };
  const open = [root];
  const say = (/** @type {string} */ text) => { for (const node of open) node.text += text; };
  for (const [, cdata, slash, name, attributes, alone, text] of xml.matchAll(PART)) {
    if (cdata !== undefined) say(cdata);
    else if (text !== undefined) say(decodeEntities(text));
    else if (name === undefined) continue;
    else if (slash) {
      if (open.length === 1 || open.pop()?.name !== name) {
        throw new SourceError(`the source sent broken XML: </${name}> closes nothing`);
      }
    } else {
      /** @type {Node} */
      const node = { name, attributes: {}, children: [], text: '' };
      for (const [, key, double, single] of attributes.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        node.attributes[key] = decodeEntities(double ?? single);
      }
      open[open.length - 1].children.push(node);
      if (!alone) open.push(node);
    }
  }
  if (open.length > 1 || root.children.length === 0) {
    throw new SourceError('the source did not answer with complete XML');
  }
  return root;
}

/** @param {Node} node @param {string} name @returns {Node[]} every element of that name, at any depth, in order */
export function all(node, name) {
  return node.children.flatMap((child) => [...(child.name === name ? [child] : []), ...all(child, name)]);
}

/** @param {Node} node @param {string} name
 * @returns {string} the text of the first element of that name in one line, or "" */
export function textIn(node, name) {
  return oneLine(all(node, name)[0]?.text ?? '');
}
