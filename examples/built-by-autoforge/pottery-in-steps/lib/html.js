// @ts-check
/** Reads the tags of an HTML file: for the checks of the pages and for lib/describe.js. */

/** @typedef {{ name: string, attributes: Map<string, string>, content: string, line: number }} Tag */

/** @param {string} text value of an attribute */
const decode = (text) => text.replace(/&(?:amp|#38|#x26);/gi, '&').replace(/&(?:quot|#34|#x22);/gi, '"')
  .replace(/&(?:apos|#39|#x27);/gi, "'").replace(/&(?:#47|#x2f|sol);/gi, '/').replace(/&(?:#58|#x3a|colon);/gi, ':');

/** @param {string} html @returns {Tag[]} opening tags; the text inside of scripts and the like is no HTML */
export function readTags(html) {
  /** @type {Tag[]} */
  const tags = [];
  const next = /<!--[\s\S]*?(?:-->|$)|<([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
  let line = 1;
  let counted = 0;
  for (let found = next.exec(html); found; found = next.exec(html)) {
    if (found[1] === undefined) continue;
    line += html.slice(counted, found.index).split('\n').length - 1;
    counted = found.index;
    const name = found[1].toLowerCase();
    /** @type {Map<string, string>} */
    const attributes = new Map();
    for (const [, key, a, b, c] of found[2].matchAll(
      /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
    )) {
      if (!attributes.has(key.toLowerCase())) attributes.set(key.toLowerCase(), decode(a ?? b ?? c ?? '').trim());
    }
    let content = '';
    if (/^(?:script|style|textarea|title)$/.test(name)) {
      const end = new RegExp(`</${name}[\\s/>]`, 'gi');
      end.lastIndex = next.lastIndex;
      const stop = end.exec(html)?.index ?? html.length;
      content = html.slice(next.lastIndex, stop);
      next.lastIndex = stop;
    }
    tags.push({ name, attributes, content, line });
  }
  return tags;
}
