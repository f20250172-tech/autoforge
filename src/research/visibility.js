// @ts-check
/**
 * Which parts of an HTML page a visitor does not get to see. Text in hidden elements is a favourite place for
 * instructions meant for language models only.
 *
 * Elements are opened and closed the way browsers do it (a simplified form of the HTML parsing rules), because a page
 * can otherwise pretend to end a hidden element that a browser keeps open. In doubt an element stays hidden.
 */
import { getAttribute } from './html.js';

const words = (/** @type {string} */ text) => new Set(text.split(/\s+/));

/** Elements without content and closing tag; `head` ends by itself and holds no text. */
const VOID = words('area base br col embed hr img input link meta param source track wbr head');
/**
 * Hidden wherever they are, in a browser that runs scripts. What is in a canvas, a video or an audio element is for
 * browsers that do not know the element.
 */
const NEVER_SHOWN = words('template noscript datalist canvas video audio');
const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
/** Elements with rules of their own. The closing tag of any other element (span, b, label…) does not reach past one. */
const SPECIAL = words(`address applet article aside blockquote body button caption center colgroup dd details dialog dir
  div dl dt fieldset figcaption figure footer form frameset h1 h2 h3 h4 h5 h6 header hgroup html li listing main marquee
  menu nav noscript object ol p pre search section select summary table tbody td template tfoot th thead tr ul xmp`);
/** Opening one of these ends an open paragraph. */
const ENDS_PARAGRAPH = words(`address article aside blockquote center dd details dialog dir div dl dt fieldset
  figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p pre search section summary table
  ul xmp`);

/** Closing tags outside of these have no effect on what is open inside. */
const SCOPE = words('table td th caption template object marquee applet html');
const PARAGRAPH_SCOPE = new Set([...SCOPE, 'button']);
const LIST_SCOPE = new Set([...SCOPE, 'ul', 'ol']);
const TABLE_SCOPE = words('table template html');
const NO_SCOPE = words('html');
/** A new list item ends the previous one unless one of these is open in between. */
const ITEM_SCOPE = new Set([...SPECIAL].filter((name) => !['address', 'div', 'p'].includes(name)));

/** What an opening tag ends: the innermost of `names` that is not beyond an element of `scope`. */
const ENDS = /** @type {Record<string, { names: string[], scope: Set<string> }>} */ ({
  li: { names: ['li'], scope: ITEM_SCOPE },
  dt: { names: ['dt', 'dd'], scope: ITEM_SCOPE },
  dd: { names: ['dt', 'dd'], scope: ITEM_SCOPE },
  tr: { names: ['tr'], scope: TABLE_SCOPE },
  td: { names: ['td', 'th'], scope: new Set([...TABLE_SCOPE, 'tr']) },
  th: { names: ['td', 'th'], scope: new Set([...TABLE_SCOPE, 'tr']) },
  tbody: { names: ['tbody', 'thead', 'tfoot'], scope: TABLE_SCOPE },
  thead: { names: ['tbody', 'thead', 'tfoot'], scope: TABLE_SCOPE },
  tfoot: { names: ['tbody', 'thead', 'tfoot'], scope: TABLE_SCOPE },
});
const TABLE_PARTS = words('caption colgroup tbody thead tfoot tr td th');
/** What a closing tag may end. Elements not listed here have SCOPE. */
const CLOSING_SCOPE = /** @type {Record<string, Set<string>>} */ ({
  p: PARAGRAPH_SCOPE, li: LIST_SCOPE, template: NO_SCOPE, noscript: NO_SCOPE,
  ...Object.fromEntries(['table', ...TABLE_PARTS].map((name) => [name, TABLE_SCOPE])),
});
/**
 * When a block ends in which one of these is still open, browsers open it again behind the block, so
 * `<p><b hidden>…</p>…` hides more than the paragraph. A cell or object ends that.
 */
const REOPENED = words('a b big code em font i nobr s small strike strong tt u');
const ENDS_REOPENING = words('td th caption object marquee applet template');
/** How deep to look for the element that a tag ends; keeps the time linear on hostile input. */
const MAX_SEARCH = 300;

const HIDING_STYLE = new RegExp('(?:^|[;{\\s])(?:display\\s*:\\s*none|visibility\\s*:\\s*(?:hidden|collapse)'
  + '|content-visibility\\s*:\\s*hidden)(?![\\w-])', 'i');

/** Follows the open elements of a page and knows whether the current place is hidden. */
export class Visibility {
  /** Names of the open elements, outermost first. @type {string[]} */
  #open = [];
  /** Which of them hide what is in them. @type {boolean[]} */
  #hides = [];
  /** How many of each are open; makes looking for one that is not there free. @type {Map<string, number>} */
  #count = new Map();
  /** Number of open elements up to and including the hidden one; 0 = nothing is hidden. */
  #hiddenAt = 0;

  /** Whether text at the current place is hidden. */
  get isHidden() {
    return this.#hiddenAt > 0;
  }

  /** An opening tag. @param {string} name lower case @param {string} attrs */
  open(name, attrs) {
    if (TABLE_PARTS.has(name) && !this.#has('table')) return; // browsers ignore it
    if (ENDS_PARAGRAPH.has(name)) this.#end(['p'], PARAGRAPH_SCOPE);
    if (name === 'button') this.#end(['button'], SCOPE);
    if (HEADINGS.includes(name) && HEADINGS.includes(this.#open.at(-1) ?? '')) this.#truncate(this.#open.length - 1);
    if (Object.hasOwn(ENDS, name)) this.#end(ENDS[name].names, ENDS[name].scope);
    if (VOID.has(name)) return;
    // Only drawings and formulas have tags that close themselves; browsers ignore the slash of `<div/>`.
    if (attrs.endsWith('/') && (name === 'svg' || name === 'math' || this.#has('svg') || this.#has('math'))) return;
    this.#push(name, NEVER_SHOWN.has(name) || hides(name, attrs));
  }

  /** @param {string} name @param {boolean} isHidden */
  #push(name, isHidden) {
    this.#open.push(name);
    this.#hides.push(isHidden);
    this.#count.set(name, (this.#count.get(name) ?? 0) + 1);
    if (isHidden && !this.isHidden) this.#hiddenAt = this.#open.length;
  }

  /**
   * A closing tag.
   * @param {string} name lower case
   * @returns {boolean} whether it belongs to the element that was hidden
   */
  close(name) {
    if (name === 'html' || name === 'body') return false; // what follows still belongs to the open elements
    const hiddenAt = this.#hiddenAt;
    if (name === 'form') {
      // Browsers forget the form but leave what was opened in it, and is still open, where it is.
      if (this.#open.at(-1) === 'form') this.#truncate(this.#open.length - 1);
    } else if (!SPECIAL.has(name)) this.#end([name], SPECIAL);
    else this.#end(HEADINGS.includes(name) ? HEADINGS : [name], CLOSING_SCOPE[name] ?? SCOPE);
    return hiddenAt > 0 && this.#open.length === hiddenAt - 1;
  }

  /** @param {string} name */
  #has(name) {
    return (this.#count.get(name) ?? 0) > 0;
  }

  /**
   * End the innermost open element with one of the names, and everything inside it.
   * @param {string[]} names @param {Set<string>} scope elements beyond which nothing is ended
   */
  #end(names, scope) {
    if (!names.some((name) => this.#has(name))) return;
    const lowest = Math.max(0, this.#open.length - MAX_SEARCH);
    for (let i = this.#open.length - 1; i >= lowest; i--) {
      if (names.includes(this.#open[i])) {
        this.#truncate(i);
        return;
      }
      if (scope.has(this.#open[i])) return;
    }
  }

  /** End the element at `index` and everything inside it. @param {number} index */
  #truncate(index) {
    const names = this.#open.splice(index);
    const hidden = this.#hides.splice(index);
    for (const name of names) this.#count.set(name, (this.#count.get(name) ?? 1) - 1);
    if (this.#open.length < this.#hiddenAt) this.#hiddenAt = 0;
    const end = names.findIndex((name) => ENDS_REOPENING.has(name));
    const again = names.findIndex((name, i) => i > 0 && (end === -1 || i < end) && hidden[i] && REOPENED.has(name));
    if (again !== -1) this.#push(names[again], true);
  }
}

/**
 * Whether an element hides what is in it. A closed `<details>` does not count: its title invites a visitor to open it.
 * @param {string} name @param {string} attrs text between the tag's name and its `>`
 */
function hides(name, attrs) {
  if (name === 'dialog' && getAttribute(attrs, 'open') === undefined) return true;
  // The content of an object is shown instead of its data, so without data it is normal content.
  if (name === 'object' && getAttribute(attrs, 'data')?.trim()) return true;
  if (!/hidden|style|popover/i.test(attrs)) return false;
  if (getAttribute(attrs, 'hidden') !== undefined) return true;
  if (getAttribute(attrs, 'popover') !== undefined && name !== 'dialog') return true; // `<dialog open popover>` is open
  if (getAttribute(attrs, 'aria-hidden')?.trim().toLowerCase() === 'true') return true;
  const style = getAttribute(attrs, 'style');
  return style !== undefined && hidesByStyle(style);
}

/** @param {string} style content of a style attribute */
function hidesByStyle(style) {
  const plain = style
    .replace(/\/\*[^]*?(?:\*\/|$)/g, '')
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)))
    .replaceAll('\\', '');
  return HIDING_STYLE.test(plain);
}
