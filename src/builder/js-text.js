// @ts-check
/**
 * A small scanner that tells code, strings, regular expressions and comments of a JavaScript file apart. The mechanical
 * checks use it so that a word in a comment or a string is not taken for code. It is not a parser: for the few places
 * where only a parser can tell a division from a regular expression, it takes the usual reading.
 */

/**
 * @typedef {object} TextToken
 * @property {'string' | 'template' | 'regex' | 'comment'} type `template`: a piece of a template literal with `${…}`
 * @property {number} start
 * @property {number} end position after the last character
 * @property {string} value of a string (escapes resolved); otherwise the raw text
 */

/** After these words a slash starts a regular expression. */
const BEFORE_REGEX = /(?:^|[^\w$.])(?:return|typeof|case|in|of|delete|void|throw|new|else|do|await|yield|instanceof)$/;
/** Bounded, so that a file full of slashes stays cheap. */
const REGEX = /\/(?:\\[^\n]|\[(?:\\[^\n]|[^\]\\\n]){0,300}\]|[^/\\[\n]){1,3000}\/[a-z]*/y;
const QUOTED = { '"': /"(?:\\[\s\S]|[^"\\\n])*"?/y, "'": /'(?:\\[\s\S]|[^'\\\n])*'?/y };

/**
 * @param {string} source
 * @returns {TextToken[]} everything that is not code, in order
 */
export function scanText(source) {
  /** @type {TextToken[]} */
  const tokens = [];
  /** Open braces of each `${` that the scan is inside of. @type {number[]} */
  const depths = [];
  let i = 0;
  let lastCode = ''; // the last few code characters
  /** @param {TextToken['type']} type @param {number} end @param {string} [value] */
  const add = (type, end, value = source.slice(i, end)) => {
    tokens.push({ type, start: i, end, value });
    if (type !== 'comment') lastCode = ')'; // what follows a value is an operator, never a regular expression
    i = end;
  };
  /** Scan a template literal from `i`, which is behind its opening quote or behind the `}` of an expression. */
  const template = (/** @type {number} */ from, /** @type {boolean} */ first) => {
    let end = from;
    while (end < source.length && source[end] !== '`' && !(source[end] === '$' && source[end + 1] === '{')) {
      end += source[end] === '\\' ? 2 : 1;
    }
    end = Math.min(end, source.length);
    if (source[end] === '$') {
      add('template', end + 2);
      depths.push(0);
      lastCode = '';
    } else {
      add(first ? 'string' : 'template', Math.min(end + 1, source.length), first ? unescapeText(source.slice(from, end)) : undefined);
    }
  };

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === '/' && next === '/') {
      const end = source.indexOf('\n', i);
      add('comment', end === -1 ? source.length : end);
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      add('comment', end === -1 ? source.length : end + 2);
    } else if (char === '"' || char === "'") {
      const re = QUOTED[char];
      re.lastIndex = i;
      const raw = /** @type {RegExpExecArray} */ (re.exec(source))[0];
      add('string', i + raw.length, unescapeText(raw.slice(1, raw.length > 1 && raw.endsWith(char) ? -1 : undefined)));
    } else if (char === '`') {
      template(i + 1, true);
    } else if (char === '/' && startsRegex(lastCode.trimEnd())) {
      REGEX.lastIndex = i;
      const match = REGEX.exec(source);
      if (match) add('regex', i + match[0].length);
      else i++;
    } else if (char === '}' && depths.at(-1) === 0) {
      depths.pop();
      template(i + 1, false);
    } else {
      if (depths.length > 0 && char === '{') depths[depths.length - 1]++;
      if (depths.length > 0 && char === '}') depths[depths.length - 1]--;
      if (char.trim() !== '') lastCode = (lastCode + char).slice(-12);
      else if (!lastCode.endsWith(' ')) lastCode += ' ';
      i++;
    }
  }
  return tokens;
}

/**
 * The code alone: comments, strings and regular expressions are replaced by spaces. Every character stays at its
 * position, so that places found in the result are places in the source.
 * @param {string} source
 * @param {TextToken[]} [tokens] result of `scanText`, when it is already known
 * @returns {string}
 */
export function codeOnly(source, tokens = scanText(source)) {
  let out = '';
  let from = 0;
  for (const { start, end } of tokens) {
    out += source.slice(from, start) + source.slice(start, end).replace(/[^\n]/g, ' ');
    from = end;
  }
  return out + source.slice(from);
}

/** @param {string} before the code in front of a slash */
function startsRegex(before) {
  return before === '' || /[(,=:[!&|?{};+\-*%^~<>]$/.test(before) || BEFORE_REGEX.test(before);
}

/** @type {Record<string, string>} */
const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0', '\n': '' };

/** @param {string} raw text between the quotes @returns {string} */
function unescapeText(raw) {
  return raw.replace(/\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g, (all, long, four, two, char) => {
    const code = parseInt(long ?? four ?? two ?? '', 16);
    if (!Number.isNaN(code)) return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    return ESCAPES[char] ?? char ?? all;
  });
}

/** @param {string} source @param {number} index @returns {number} 1-based */
export function lineAt(source, index) {
  return source.slice(0, index).split('\n').length;
}
