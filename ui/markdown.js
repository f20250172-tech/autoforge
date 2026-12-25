// @ts-check
/**
 * Safe Markdown. The text comes from models, web pages and generated files, so it is untrusted: it is parsed into
 * a tree that can only contain the tags below, and the tree is turned into DOM nodes with createElement and text
 * nodes. There is no HTML pass-through and no innerHTML anywhere; raw HTML in the source stays visible as text.
 * Every loop is linear or bounded, because a hostile document must not freeze the page either.
 */

/**
 * @typedef {{ tag: string, attrs?: Record<string, string>, children: MdNode[] }} MdElement
 * @typedef {string | MdElement} MdNode
 */

/** Everything the renderer is able to create. */
export const ALLOWED_TAGS = Object.freeze([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'em', 'del', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a',
]);

/** Attributes per tag; everything else is dropped. */
const ALLOWED_ATTRS = Object.freeze(/** @type {Record<string, string[]>} */ ({
  a: ['href', 'target', 'rel'],
  ol: ['start'],
}));

const MAX_CHARS = 300_000;
const MAX_BLOCK_DEPTH = 12;
const MAX_INLINE_DEPTH = 20;

/** @param {string} tag @param {MdNode[]} [children] @param {Record<string, string>} [attrs] @returns {MdElement} */
const el = (tag, children = [], attrs) => (attrs ? { tag, attrs, children } : { tag, children });

/**
 * The only way a URL gets into a link: absolute http(s), no credentials, no control characters.
 * @param {unknown} url
 * @returns {string | null} the normalised URL, or null when it must not become a link
 */
export function safeHref(url) {
  if (typeof url !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  if (!/^https?:\/\//i.test(url) || /[\u0000-\u0020\u007f\u2028\u2029]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    // https://bank.example@evil.example looks like one site and opens another.
    if (parsed.username !== '' || parsed.password !== '') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** @param {string} href @param {MdNode[]} children @returns {MdElement} */
const link = (href, children) => el('a', children, { href, target: '_blank', rel: 'noopener noreferrer' });

// ── Blocks ──────────────────────────────────────────────────────────────────────────────────────────────────────

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`]*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE = /^ {0,3}> ?/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:( +)(.*)|)$/;
const TABLE_RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/** @param {string} line */
const isBlank = (line) => line.trim() === '';
/** @param {string} line */
const indentOf = (line) => line.length - line.trimStart().length;

/**
 * @param {unknown} source
 * @returns {MdNode[]} a tree made of ALLOWED_TAGS only
 */
export function parseMarkdown(source) {
  let text = String(source ?? '');
  const cut = text.length > MAX_CHARS;
  if (cut) text = text.slice(0, MAX_CHARS);
  const lines = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '\uFFFD').split('\n').map(expandTabs);
  const out = parseBlocks(lines, 0);
  if (cut) out.push(el('p', [el('em', ['The rest of this text is not shown because it is very long.'])]));
  return out;
}

/** Tabs only matter for indentation. @param {string} line */
function expandTabs(line) {
  const lead = /^[ \t]+/.exec(line);
  if (!lead || !lead[0].includes('\t')) return line;
  return lead[0].replace(/\t/g, '    ') + line.slice(lead[0].length);
}

/** @param {string[]} lines @param {number} depth @returns {MdElement[]} */
function parseBlocks(lines, depth) {
  /** @type {MdElement[]} */
  const out = [];
  if (depth > MAX_BLOCK_DEPTH) return [el('p', [lines.join('\n')])];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      i = readFence(lines, i, fence[1], out);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const title = (heading[2] ?? '').trim().replace(/(?:^|[ \t])#+$/, '');
      out.push(el(`h${heading[1].length}`, parseInline(title)));
      i++;
      continue;
    }
    if (RULE.test(line)) {
      out.push(el('hr'));
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const start = i;
      while (i < lines.length && QUOTE.test(lines[i])) i++;
      out.push(el('blockquote', parseBlocks(lines.slice(start, i).map((l) => l.replace(QUOTE, '')), depth + 1)));
      continue;
    }
    if (ITEM.test(line)) {
      i = readList(lines, i, depth, out);
      continue;
    }
    if (isTableAt(lines, i)) {
      i = readTable(lines, i, out);
      continue;
    }
    if (indentOf(line) >= 4) {
      const start = i;
      while (i < lines.length && (isBlank(lines[i]) || indentOf(lines[i]) >= 4)) i++;
      const code = lines.slice(start, i).map((l) => l.slice(4)).join('\n').replace(/\n+$/, '');
      out.push(el('pre', [el('code', [code])]));
      continue;
    }
    const start = i;
    i++;
    while (i < lines.length && !isBlank(lines[i]) && !interruptsParagraph(lines, i)) i++;
    out.push(el('p', parseInline(lines.slice(start, i).map((l) => l.trimStart()).join('\n').trimEnd())));
  }
  return out;
}

/** @param {string[]} lines @param {number} i */
function interruptsParagraph(lines, i) {
  const line = lines[i];
  if (FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || isTableAt(lines, i)) return true;
  const item = ITEM.exec(line);
  // "In\n2019. it was" is prose; a list inside a paragraph starts with a bullet or with 1.
  return item !== null && item[4] !== undefined && (/^[-*+]$/.test(item[2]) || /^1[.)]$/.test(item[2]));
}

/** @param {string[]} lines @param {number} i @param {string} marker @param {MdElement[]} out @returns {number} */
function readFence(lines, i, marker, out) {
  const indent = indentOf(lines[i]);
  const close = new RegExp(`^ {0,3}\\${marker[0]}{${marker.length},}\\s*$`);
  const start = ++i;
  while (i < lines.length && !close.test(lines[i])) i++;
  const body = lines.slice(start, i).map((l) => l.slice(Math.min(indent, indentOf(l)))).join('\n');
  out.push(el('pre', [el('code', [body])]));
  return i + 1;
}

/** @param {string[]} lines @param {number} i @param {number} depth @param {MdElement[]} out @returns {number} */
function readList(lines, i, depth, out) {
  const first = /** @type {RegExpExecArray} */ (ITEM.exec(lines[i]));
  const ordered = /\d/.test(first[2]);
  const baseIndent = first[1].length;
  /** @type {MdElement[]} */
  const items = [];
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || /\d/.test(m[2]) !== ordered || RULE.test(lines[i])) break;
    const spaces = m[3]?.length ?? 1;
    const contentIndent = m[1].length + m[2].length + (spaces > 4 ? 1 : spaces);
    /** @type {string[]} */
    const body = [m[4] ?? ''];
    let loose = false;
    i++;
    while (i < lines.length) {
      const line = lines[i];
      if (isBlank(line)) {
        let next = i + 1;
        while (next < lines.length && isBlank(lines[next])) next++;
        const belongs = next < lines.length && indentOf(lines[next]) >= Math.min(contentIndent, baseIndent + 2);
        const sibling = next < lines.length && !belongs && ITEM.test(lines[next]);
        if (belongs) {
          for (; i < next; i++) body.push('');
          loose = true;
          continue;
        }
        if (sibling) i = next;
        break;
      }
      const indent = indentOf(line);
      // Models often indent nested lists by two spaces whatever the marker width is.
      if (indent >= contentIndent || indent >= baseIndent + 2) {
        body.push(line.slice(Math.min(indent, contentIndent)));
        i++;
        continue;
      }
      if (ITEM.test(line) || interruptsParagraph(lines, i)) break;
      body.push(line);
      i++;
    }
    items.push(el('li', listItemContent(body, loose, depth)));
  }
  const start = ordered ? Number.parseInt(first[2], 10) : 1;
  out.push(ordered && start !== 1 ? el('ol', items, { start: String(start) }) : el(ordered ? 'ol' : 'ul', items));
  return i;
}

/** @param {string[]} body @param {boolean} loose @param {number} depth @returns {MdNode[]} */
function listItemContent(body, loose, depth) {
  const task = /^\[([ xX])\] /.exec(body[0]);
  if (task) body[0] = body[0].slice(4);
  /** @type {MdNode[]} */
  const blocks = parseBlocks(body, depth + 1);
  const head = blocks[0];
  /** @type {MdNode[]} */
  const content = !loose && typeof head === 'object' && head.tag === 'p' ? [...head.children, ...blocks.slice(1)] : blocks;
  return task ? [task[1] === ' ' ? '\u2610 ' : '\u2611 ', ...content] : content;
}

/** @param {string[]} lines @param {number} i */
function isTableAt(lines, i) {
  return i + 1 < lines.length && lines[i].includes('|') && lines[i + 1].includes('-') && lines[i + 1].length < 5000 &&
    TABLE_RULE.test(lines[i + 1]) && splitRow(lines[i]).length === splitRow(lines[i + 1]).length;
}

/** @param {string[]} lines @param {number} i @param {MdElement[]} out @returns {number} */
function readTable(lines, i, out) {
  const head = splitRow(lines[i]);
  const width = Math.min(head.length, 50);
  /** @param {string[]} cells @param {string} tag */
  const row = (cells, tag) =>
    el('tr', Array.from({ length: width }, (_, n) => el(tag, parseInline(cells[n] ?? ''))));
  i += 2;
  /** @type {MdElement[]} */
  const rows = [];
  while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) rows.push(row(splitRow(lines[i++]), 'td'));
  out.push(el('table', [el('thead', [row(head, 'th')]), el('tbody', rows)]));
  return i;
}

/** @param {string} line @returns {string[]} */
function splitRow(line) {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  /** @type {string[]} */
  const cells = [];
  let cell = '';
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && text[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (c === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
    } else {
      if (c === '`' && (inCode || text.includes('`', i + 1))) inCode = !inCode;
      cell += c;
    }
  }
  if (cell.trim() !== '' || cells.length === 0) cells.push(cell.trim());
  return cells;
}

// ── Inline ──────────────────────────────────────────────────────────────────────────────────────────────────────

const PLAIN = /[^\\`*_~[\]!<&h\n]+/y;
const BARE_URL = /https?:\/\/[^\s<>"'`]{1,2000}/iy;
const ANGLE_URL = /<(https?:\/\/[^\s<>]{1,2000})>/iy;
const LINK_TARGET =
  /\([ \n]{0,20}(?:<([^<>\n]{0,2000})>|([^\s()<>]{0,2000}(?:\([^\s()<>]{0,500}\)[^\s()<>]{0,500}){0,5}))(?:[ \n]{1,20}(?:"[^"]{0,500}"|'[^']{0,500}'))?[ \n]{0,20}\)/y;
const ENTITY = /&(?:amp|lt|gt|quot|apos|nbsp|#39);/y;
const ENTITIES = /** @type {Record<string, string>} */ ({
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&#39;': "'", '&nbsp;': '\u00a0',
});
const DELIMITER_TAGS = /** @type {Record<string, string>} */ ({
  '**': 'strong', __: 'strong', '*': 'em', _: 'em', '~~': 'del',
});

/** @param {RegExp} sticky @param {string} text @param {number} at */
function matchAt(sticky, text, at) {
  sticky.lastIndex = at;
  return sticky.exec(text);
}

/**
 * @param {string} text
 * @param {{ depth?: number, inLink?: boolean }} [options]
 * @returns {MdNode[]}
 */
function parseInline(text, options = {}) {
  const depth = options.depth ?? 0;
  const inLink = options.inLink ?? false;
  if (depth > 6) return [text];
  const brackets = matchBrackets(text);
  /** Open emphasis; the first frame is the result. @type {Array<{ delimiter: string, children: MdNode[] }>} */
  const frames = [{ delimiter: '', children: [] }];
  /** Backtick runs known to have no closing partner further on. @type {Set<number>} */
  const unclosed = new Set();

  /** @param {MdNode} node */
  const push = (node) => {
    const { children } = frames[frames.length - 1];
    const last = children.length - 1;
    if (typeof node === 'string' && typeof children[last] === 'string') children[last] += node;
    else children.push(node);
  };
  /** Turn the innermost open emphasis back into plain text. */
  const unwind = () => {
    const frame = /** @type {{ delimiter: string, children: MdNode[] }} */ (frames.pop());
    push(frame.delimiter);
    frame.children.forEach(push);
  };
  /** @param {string} delimiter @returns {boolean} */
  const close = (delimiter) => {
    const at = frames.findLastIndex((f) => f.delimiter === delimiter);
    if (at < 1) return false;
    while (frames.length - 1 > at) unwind();
    const frame = /** @type {{ delimiter: string, children: MdNode[] }} */ (frames.pop());
    push(el(DELIMITER_TAGS[delimiter], frame.children));
    return true;
  };

  let i = 0;
  while (i < text.length) {
    const plain = matchAt(PLAIN, text, i);
    if (plain) {
      push(plain[0]);
      i += plain[0].length;
      continue;
    }
    const c = text[i];
    if (c === '\\') {
      const next = text[i + 1] ?? '';
      if (next === '\n') push(el('br'));
      else push(/[!-/:-@[-`{-~]/.test(next) ? next : `\\${next}`);
      i += 2;
    } else if (c === '\n') {
      const { children } = frames[frames.length - 1];
      const last = children[children.length - 1];
      if (typeof last === 'string' && last.endsWith('  ')) {
        children[children.length - 1] = last.trimEnd();
        push(el('br'));
      } else push('\n');
      i++;
    } else if (c === '`') {
      i = readCode(text, i, unclosed, push);
    } else if (c === '*' || c === '_' || c === '~') {
      i = readDelimiters(text, i, frames, push, close);
    } else if (c === '[' || (c === '!' && text[i + 1] === '[')) {
      const open = c === '!' ? i + 1 : i;
      const end = brackets.get(open);
      const target = end === undefined || inLink ? null : matchAt(LINK_TARGET, text, end + 1);
      if (end === undefined || !target) {
        push(c);
        i++;
        continue;
      }
      const label = parseInline(text.slice(open + 1, end), { depth: depth + 1, inLink: true });
      const href = safeHref(target[1] ?? target[2]);
      // Images would be requests to other sites; they become links. Other targets keep their label as text.
      if (href) push(link(href, label.length > 0 ? label : [href]));
      else label.forEach(push);
      i = end + 1 + target[0].length;
    } else if (c === '<' || c === 'h') {
      const angle = c === '<' ? matchAt(ANGLE_URL, text, i) : null;
      const wordStart = c === 'h' && (i === 0 || !/[\p{L}\p{N}_]/u.test(text[i - 1]));
      const bare = wordStart && !inLink ? matchAt(BARE_URL, text, i) : null;
      const raw = angle ? angle[1] : bare ? trimUrl(bare[0]) : '';
      const href = inLink ? null : safeHref(raw);
      if (href) {
        push(link(href, [raw]));
        i += angle ? angle[0].length : raw.length;
      } else {
        push(c);
        i++;
      }
    } else if (c === '&') {
      const entity = matchAt(ENTITY, text, i);
      push(entity ? ENTITIES[entity[0]] : c);
      i += entity ? entity[0].length : 1;
    } else {
      push(c);
      i++;
    }
  }
  while (frames.length > 1) unwind();
  return frames[0].children;
}

/** Positions of `[` → matching `]`. @param {string} text @returns {Map<number, number>} */
function matchBrackets(text) {
  /** @type {Map<number, number>} */
  const pairs = new Map();
  /** @type {number[]} */
  const open = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '[') open.push(i);
    else if (text[i] === ']' && open.length > 0) pairs.set(/** @type {number} */ (open.pop()), i);
  }
  return pairs;
}

/** @param {string} text @param {number} i @param {Set<number>} unclosed @param {(node: MdNode) => void} push */
function readCode(text, i, unclosed, push) {
  let size = 1;
  while (text[i + size] === '`') size++;
  if (size <= 32 && !unclosed.has(size)) {
    let at = i + size;
    while (at < text.length) {
      at = text.indexOf('`', at);
      if (at < 0) break;
      let run = 1;
      while (text[at + run] === '`') run++;
      if (run === size) {
        const code = text.slice(i + size, at).replace(/\n/g, ' ');
        push(el('code', [/^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code]));
        return at + size;
      }
      at += run;
    }
    unclosed.add(size);
  }
  push('`'.repeat(size));
  return i + size;
}

/**
 * @param {string} text @param {number} i
 * @param {Array<{ delimiter: string, children: MdNode[] }>} frames
 * @param {(node: MdNode) => void} push @param {(delimiter: string) => boolean} close
 */
function readDelimiters(text, i, frames, push, close) {
  const c = text[i];
  let size = 1;
  while (text[i + size] === c) size++;
  const end = i + size;
  const before = i === 0 ? ' ' : text[i - 1];
  const after = text[end] ?? ' ';
  const word = /[\p{L}\p{N}]/u;
  // snake_case_names are not emphasis; 2*3*4 is not either when it has spaces around the stars.
  let canOpen = !/\s/.test(after) && (c !== '_' || !word.test(before));
  const canClose = !/\s/.test(before) && (c !== '_' || !word.test(after));
  if (size > 3 || (c === '~' && size !== 2)) canOpen = false;
  let left = size;
  while (left > 0) {
    const open = frames.findLast((f) => f.delimiter[0] === c)?.delimiter;
    if (canClose && open !== undefined && open.length <= left && close(open)) {
      left -= open.length;
      continue;
    }
    const delimiter = c.repeat(left >= 2 ? 2 : 1);
    if (!canOpen || frames.length > MAX_INLINE_DEPTH || DELIMITER_TAGS[delimiter] === undefined) {
      push(c.repeat(left));
      break;
    }
    frames.push({ delimiter, children: [] });
    left -= delimiter.length;
  }
  return end;
}

/** Punctuation after a bare URL belongs to the sentence. @param {string} url */
function trimUrl(url) {
  let end = url.length;
  while (end > 0) {
    const c = url[end - 1];
    if (/[.,;:!?*_~\]]/.test(c)) end--;
    else if (c === ')' && !url.slice(0, end).includes('(')) end--;
    else break;
  }
  return url.slice(0, end);
}

// ── DOM ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * @param {unknown} source untrusted Markdown
 * @param {{ headingOffset?: number }} [options] `headingOffset` 2 turns `#` into h3, so that the text fits under
 *   the headings of the page around it
 * @returns {HTMLElement} `<div class="markdown">`
 */
export function renderMarkdown(source, options = {}) {
  const root = document.createElement('div');
  root.className = 'markdown';
  appendNodes(root, parseMarkdown(source), options.headingOffset ?? 2);
  return root;
}

/** @param {Element} parent @param {MdNode[]} nodes @param {number} offset */
function appendNodes(parent, nodes, offset) {
  for (const node of nodes) {
    if (typeof node === 'string') {
      parent.append(document.createTextNode(node));
      continue;
    }
    if (!ALLOWED_TAGS.includes(node.tag)) continue;
    const heading = /^h([1-6])$/.exec(node.tag);
    const child = document.createElement(heading ? `h${Math.min(6, Number(heading[1]) + offset)}` : node.tag);
    for (const [name, value] of Object.entries(node.attrs ?? {})) {
      if (ALLOWED_ATTRS[node.tag]?.includes(name)) child.setAttribute(name, value);
    }
    appendNodes(child, node.children, offset);
    if (node.tag === 'table' || node.tag === 'pre') {
      // Wide content scrolls inside its own box, which must then be reachable with the keyboard.
      const scroller = document.createElement('div');
      scroller.className = 'scroll-x';
      scroller.tabIndex = 0;
      scroller.setAttribute('role', 'group');
      scroller.setAttribute('aria-label', node.tag === 'table' ? 'Table' : 'Code');
      scroller.append(child);
      parent.append(scroller);
    } else parent.append(child);
  }
}
