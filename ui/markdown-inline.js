// @ts-check
/** The inside of a Markdown paragraph: emphasis, code and links. See markdown.js for the safety rules. */

/**
 * @typedef {{ tag: string, attrs?: Record<string, string>, children: MdNode[] }} MdElement
 * @typedef {string | MdElement} MdNode
 */

const MAX_INLINE_DEPTH = 20;

/** @param {string} tag @param {MdNode[]} [children] @param {Record<string, string>} [attrs] @returns {MdElement} */
export const el = (tag, children = [], attrs) => (attrs ? { tag, attrs, children } : { tag, children });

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
export function parseInline(text, options = {}) {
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
