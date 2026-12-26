// @ts-check
/**
 * Reads a script of a page without running it: which addresses it asks, which elements it looks up by their ids, and
 * which ids it gives to elements. What is worked out only while the script runs is told apart from what is written there.
 */

/**
 * @typedef {{ where: string, method: string | null, path: string }} Call a script asks the service: `method` is null
 *   when the script does not say it in a way that can be read; in `path` every part that is worked out while the
 *   script runs is the character HOLE
 */

/** Stands in a `Call.path` for a part that is only known when the script runs. */
export const HOLE = '\u0000';

/**
 * What the foundation brings and tests itself. These are not read for ids: site.js runs scripts whose names are known
 * only while it runs, and because every page loads it, no id of any page could be judged any more.
 */
export const FOUNDATION_SCRIPTS = ['lib/api.js', 'lib/site.js'];
/** Ids of elements that lib/site.js makes. */
export const FOUNDATION_IDS = ['site-sign-out', 'owner-sign-in', 'owner-password', 'owner-new-password', 'owner-current',
  'owner-new'];

/** An address as a message shows it. @param {string} text */
export const shown = (text) => text.replaceAll(HOLE, '…');

/** Before a slash that begins a regular expression and does not divide. */
const BEFORE_PATTERN = new RegExp('(?:^|[(,=:[!&|?{};+\\-*%~^<>]'
  + '|\\b(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield))$');

/**
 * A script without comments and patterns, with every text replaced by its number in `texts`. The code inside of `${ }`
 * stays.
 * @param {string} source
 */
export function readScript(source) {
  /** @type {string[]} */
  const texts = [];
  let code = '';
  /** @type {number[]} for each open `${`, how many braces are open inside of it */
  const holes = [];
  const text = (/** @type {string} */ value) => { code += `"${texts.push(value) - 1}"`; };
  /** Read a part of a `…` text up to its end or the next `${`. @param {number} from @returns {number} */
  const template = (from) => {
    let i = from;
    while (i < source.length && source[i] !== '`' && !(source[i] === '$' && source[i + 1] === '{')) {
      i += source[i] === '\\' ? 2 : 1;
    }
    text(source.slice(from, i));
    if (source[i] === '$') {
      holes.push(0);
      code += '+(';
      return i + 2;
    }
    return i + 1;
  };
  const token = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/y;
  const pattern = /\/(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
  for (let i = 0; i < source.length;) {
    token.lastIndex = i;
    pattern.lastIndex = i;
    const char = source[i];
    const part = '/"\''.includes(char) ? token.exec(source)?.[0] : undefined;
    if (part?.startsWith('/')) {
      code += part.replace(/[^\n]+/g, ' ');
      i += part.length;
    } else if (part) {
      text(part.slice(1, -1));
      i += part.length;
    } else if (char === '/' && BEFORE_PATTERN.test(code.trimEnd().slice(-20)) && pattern.test(source)) {
      code += '0';
      i = pattern.lastIndex;
    } else if (char === '`') i = template(i + 1);
    else if (char === '}' && holes.at(-1) === 0) {
      holes.pop();
      code += ')+';
      i = template(i + 1);
    } else {
      if (holes.length > 0 && char === '{') holes[holes.length - 1]++;
      if (holes.length > 0 && char === '}') holes[holes.length - 1]--;
      code += char;
      i++;
    }
  }
  return { code, texts };
}

/**
 * The text of one argument that begins at `from` in the code of `readScript`: fixed texts as they are, everything that
 * is worked out while the script runs as HOLE. @param {string} code @param {number} from @param {string[]} texts
 * @returns {string | null} null when the argument does not begin with a fixed text, or does more than add to it
 */
function argumentText(code, from, texts) {
  let out = '';
  let depth = 0;
  let i = from;
  const hole = () => { if (!out.endsWith(HOLE)) out += HOLE; };
  while (i < code.length) {
    const char = code[i];
    if (depth === 0 && (char === ',' || char === ')')) break;
    const fixed = depth === 0 ? /^"(\d+)"/.exec(code.slice(i, i + 12)) : null;
    if (fixed) {
      out += texts[Number(fixed[1])];
      i += fixed[0].length;
      if (/^\s*[^\s+,)]/.test(code.slice(i, i + 200))) return null; // '/api/x'.replace(…), '/a' ? … : …
      continue;
    }
    // 'a' + b || c is not a text with a part that is worked out later.
    if (depth === 0 && /^(?:[|&=:]|\?(?!\.))/.test(code.slice(i, i + 2))) return null;
    if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') depth--;
    if (depth > 0 || !/[\s+)\]}]/.test(char)) hole();
    i++;
  }
  return out.startsWith(HOLE) || out === '' ? null : out;
}

/** The bracket that is open at a place of the code of `readScript`. @param {string} code @param {number} index */
function enclosing(code, index) {
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    if (')]}'.includes(code[i])) depth++;
    else if ('([{'.includes(code[i]) && depth-- === 0) return i;
  }
  return -1;
}

/** What follows after the bracket that closes the one at `open`. @param {string} code @param {number} open */
function after(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if ('([{'.includes(code[i])) depth++;
    else if (')]}'.includes(code[i]) && --depth === 0) return code.slice(i + 1);
  }
  return '';
}

/**
 * Whether the braces at `open` can hold the attributes of an element: they are neither a block nor take an object
 * apart, `const { id } = note` or `({ id }) => …`, and are not what the page sends, `api('POST', path, { id })`.
 * @param {string} code @param {number} open
 */
function canBeAttributes(code, open) {
  if (code[open] !== '{') return false;
  for (let at = open; ; at = enclosing(code, at)) {
    if (at < 0) return true;
    if (code[at] === '(') {
      return !/^\s*=>/.test(after(code, at)) && !/\bfunction\s*[\w$]*\s*$/.test(code.slice(0, at))
        && !/(?:(?<![.\w$])(?:api|fetch|URLSearchParams)|\bJSON\s*\.\s*stringify)\s*$/.test(code.slice(0, at));
    }
    if (/^\s*(?:=(?![=>])|of\b)/.test(after(code, at))) return false;
  }
}

/** One fixed text and nothing that changes it. */
const FIXED = /^\s*"(\d+)"(?!\s*[+?.[|&=])/;
/** Elements without children: a second argument of el() that is no fixed text holds their attributes. */
const CHILDLESS = /^(?:input|img|br|hr)$/i;

/**
 * The ids that a script gives to elements it builds.
 * @param {string} source code of `readScript` @param {string[]} texts
 * @returns {{ made: string[], open: boolean }} `open`: it also gives an id, or may give one, that is only known when it
 *   runs, so nobody can say from the files which ids exist
 */
function readIds(source, texts) {
  // { 'id': x } and node['id'] = x are the same as without the quotes.
  const code = source.replace(/\[\s*"(\d+)"\s*\](?=\s*=)|"(\d+)"(?=\s*:)/g, (all, inBrackets, key) => (
    texts[Number(inBrackets ?? key)] !== 'id' ? all : inBrackets ? '.id' : 'id'));
  /** @type {string[]} */
  const made = [];
  let open = false;
  const give = (/** @type {string} */ value) => {
    const fixed = FIXED.exec(value);
    if (fixed) made.push(texts[Number(fixed[1])]);
    else if (!/^\s*(?:null|undefined)\b/.test(value)) open = true;
  };
  for (const { 0: found, 1: value, index } of code.matchAll(/(?<=[{,]\s*)id\s*(?:(:)|(?=[,}]))/g)) {
    if (canBeAttributes(code, enclosing(code, index))) give(value ? code.slice(index + found.length) : '');
  }
  for (const { 0: found, index } of code.matchAll(/(?<!\bdataset\s*)\.\s*id\s*(?:\?\?|\|\|)?=(?!=)/g)) {
    give(code.slice(index + found.length));
  }
  // const id = 'x', which stands in { id } later.
  for (const [, id] of code.matchAll(/(?<![.\w$])id\s*=\s*"(\d+)"/g)) made.push(texts[Number(id)]);
  for (const { 0: found, index } of code.matchAll(/\bsetAttribute\s*\(/g)) {
    const [, name, value] = /^\s*"(\d+)"\s*,([\s\S]*)/.exec(code.slice(index + found.length)) ?? [];
    if (name === undefined) open = true;
    else if (texts[Number(name)].toLowerCase() === 'id') give(value);
  }
  // { ...attributes } and { [name]: value }
  for (const { index } of code.matchAll(/(?<=[{,]\s*)(?:\.\.\.|\[)/g)) {
    if (code[index] === '[' && !/^\s*:/.test(after(code, index))) continue;
    if (canBeAttributes(code, enclosing(code, index))) open = true;
  }
  for (const [, tag, given] of code.matchAll(/(?<![.\w$])el\s*\(\s*"(\d+)"\s*,\s*([\w$.]+)\s*[,)]/g)) {
    if (CHILDLESS.test(texts[Number(tag)]) || /(?:attr|prop)\w*$/i.test(given)) open = true;
  }
  // Another script is loaded that these files do not name.
  if (/\bimport\s*\(\s*(?!\s|"\d+"\s*[),])/.test(code) || texts.includes('script')) open = true;
  return { made, open };
}

/**
 * What a script asks the service and which elements it looks up, as far as the script says it in fixed texts.
 * @param {string} source @param {(line: number) => string} where
 * @returns {{ calls: Call[], lookups: { where: string, id: string }[], made: string[], open: boolean,
 *   marksFields: boolean, imports: string[], problems: string[] }} `made` and `open`: see `readIds`; `marksFields`: it
 *   uses showFieldErrors() of the foundation, which makes the ids error-<field>; `imports`: fixed addresses of the
 *   scripts it imports
 */
export function readUses(source, where) {
  const { code, texts } = readScript(source);
  const at = (/** @type {number} */ index) => where(code.slice(0, index).split('\n').length);
  /** @type {Call[]} */
  const calls = [];
  /** @type {string[]} */
  const problems = [];
  // Another function that is called api() may take its arguments in another way.
  const ownApi = /\b(?:function|const|let|var|class)\s+api\b/.test(code)
    || [...code.matchAll(/\bimport\b([^"]*?)\bfrom\s*"(\d+)"/g)].some(([, names, from]) => (
      /\bapi\b/.test(names) && !texts[Number(from)].endsWith('lib/api.js')));
  for (const found of ownApi ? [] : code.matchAll(/(?<![.\w$])api\s*\(\s*"(\d+)"\s*,\s*/g)) {
    const path = argumentText(code, found.index + found[0].length, texts);
    const method = texts[Number(found[1])].toUpperCase();
    if (path?.startsWith('/') && /^[A-Z]+$/.test(method)) calls.push({ where: at(found.index), method, path });
  }
  for (const found of code.matchAll(/(?<![.\w$])fetch\s*\(\s*/g)) {
    const from = found.index + found[0].length;
    const path = argumentText(code, from, texts);
    if (/^(?:https?:)?\/\/[^/?#\0]+(?:[/?#]|$)/i.test(path ?? '')) {
      problems.push(`${at(found.index)}: the request to '${shown(path ?? '')}' is blocked, because it names another `
        + 'website. A page can ask only its own service: write a route in src/ that asks that website and returns the answer.');
    }
    if (!path?.startsWith('/') || path.startsWith('//')) continue;
    // With a second argument the method is in there, in a form that cannot be read with certainty.
    const alone = /^\s*\)/.test(code.slice(from).replace(/^(?:"\d+"|[^,()])*/, ''));
    calls.push({ where: at(found.index), method: alone ? 'GET' : null, path });
  }
  /** @type {{ where: string, id: string }[]} */
  const lookups = [];
  // The elements of a page in a frame are not those of this page.
  for (const found of code.matchAll(
    /(?<!\bcontentDocument\s*\??\.\s*)\b(?:getElementById\s*\(\s*"(\d+)"\s*\)|querySelector(?:All)?\s*\(\s*"(\d+)"\s*\))/g)) {
    const text = texts[Number(found[1] ?? found[2])];
    const id = found[1] !== undefined ? text : /^#([\w-]+)$/.exec(text.trim())?.[1];
    if (id) lookups.push({ where: at(found.index), id });
  }
  const imports = [...code.matchAll(/(?<![.\w$])(?:from|import)\s*"(\d+)"|import\s*\(\s*"(\d+)"\s*[),]/g)]
    .map((found) => texts[Number(found[1] ?? found[2])]);
  return { calls, lookups, ...readIds(code, texts), marksFields: /\bshowFieldErrors\b/.test(code), imports, problems };
}
