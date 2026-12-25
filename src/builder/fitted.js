// @ts-check
/**
 * Finding source code that is fitted to a test: it recognises the exact input of a test and answers with a fixed value
 * instead of doing the work (`text === 'the text of the test' ? 10 : count(text)`). Such code passes every test and is
 * wrong for everybody else, so it must never count as verified. No model is asked.
 *
 * Source code and tests share texts for good reasons too: messages, routes, settings, phrases that a person has to
 * type. A text is therefore only suspicious when the tests use it as an INPUT, the project itself uses it for nothing
 * but recognising it, and the specification does not mention it (then only a count that is written into the code is
 * reported). Short texts are only reported together with the fixed answer that the test expects. What cannot be told apart from honest code (`n === 17`, `unit === 'kg'`) is not
 * reported.
 */
import { codeOnly, lineAt, scanText } from './js-text.js';

/** @typedef {import('./js-text.js').TextToken} TextToken */
/** @typedef {{ file: string, content: string }} FileText */
/** @typedef {{ file: string, line: number, text: string, test: string }} Fitted */
/** @typedef {{ opener: string, callee: string, at: number }} Bracket `opener`: `(`, `[`, `{`, or `block` for the body of a function or statement */

/** A sentence is somebody's text; a single word or `a.dotted.key` is a name. */
const MIN_LONG_TEXT = 20;
const MIN_SHORT_TEXT = 8;

const ASSERTION = /(?:^|\.)assert(?:\.\w+)*$|^(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|match|throws|rejects|ok)$/;
/** Text given to these in a test is a title, a message, or compared with a result: not an input of the program. */
const NO_INPUT = /(?:^|\.)(?:test|it|describe|suite|skip|todo|only|includes|startsWith|endsWith|indexOf|match|log|error|warn|info|\w*Error|URL|RegExp)$/;
/** Text comparisons that are written as a call. */
const COMPARING_CALL = /\.(?:startsWith|endsWith|includes|indexOf|equals|localeCompare)$|^Object\.is$/;
/** `err.message === '…'` recognises a failure, not an input. */
const FAILURE_OPERAND = /\.(?:message|code|name|error|type|stack)\s*$/;
const LITERAL = String.raw`(?:-?\d[\d_.]*\b|true\b|false\b|null\b|["'\x60[{])`;

/** @param {string} text @returns {string} comparable form */
const normalise = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** Routes, addresses, content types and dotted or dashed names are part of a program's vocabulary. @param {string} text */
const isName = (text) => /^(?:\/|[a-z][a-z\d+.-]*:\/\/)\S*$|^[\w.+-]+\/[\w.+-]+(?:\s*;.*)?$|^[\w.:-]+$/i.test(text);

/** Content rather than a label or a question that has a fixed answer. @param {string} text */
const isProse = (text) => /[.!,;]/.test(text) && !text.endsWith('?');

/** @param {string} text normalised @returns {'long' | 'short' | null} */
function kindOf(text) {
  if (isName(text)) return null;
  if (!text.includes(' ')) return text.length >= MIN_LONG_TEXT ? 'short' : null; // needs the fixed answer as well
  if (text.length >= MIN_LONG_TEXT) return 'long';
  const sentence = /[.!?,;:]/.test(text) || text.split(' ').length >= 4;
  return text.length >= MIN_SHORT_TEXT && sentence ? 'short' : null;
}

/**
 * The brackets around each string of a file.
 * @param {string} source
 * @returns {{ code: string, strings: Array<{ token: TextToken, around: Bracket[] }> }}
 */
function readStrings(source) {
  const tokens = scanText(source);
  const code = codeOnly(source, tokens);
  /** @type {Array<{ token: TextToken, around: Bracket[] }>} */
  const strings = [];
  /** @type {Bracket[]} */
  const open = [];
  let i = 0;
  const readTo = (/** @type {number} */ end) => {
    for (; i < end; i++) {
      const char = code[i];
      if (char === '(' || char === '[' || char === '{') {
        const callee = char === '(' ? /[\w$.]+\s*$/.exec(code.slice(Math.max(0, i - 80), i))?.[0].trim() ?? '' : '';
        const isBlock = char === '{' && /(?:=>|\)|\b(?:else|try|finally|do))\s*$/.test(code.slice(Math.max(0, i - 40), i));
        open.push({ opener: isBlock ? 'block' : char, callee, at: i });
      } else if (char === ')' || char === ']' || char === '}') open.pop();
    }
  };
  for (const token of tokens) {
    if (token.type !== 'string') continue;
    readTo(token.start);
    strings.push({ token, around: open.slice(-4) });
    i = token.end;
  }
  return { code, strings };
}

/** What the tests feed into the program, and every literal they contain. @param {FileText[]} tests */
function readTests(tests) {
  /** @type {Map<string, string>} normalised input → test file */
  const inputs = new Map();
  /** @type {Set<string>} */
  const texts = new Set();
  /** @type {Set<string>} */
  const numbers = new Set();
  for (const { file, content } of tests) {
    const { code, strings } = readStrings(content);
    for (const [number] of code.matchAll(/(?<![\w$.])\d[\d_.]*/g)) numbers.add(number);
    for (const { token, around } of strings) {
      const text = normalise(token.value);
      texts.add(text);
      const before = code.slice(Math.max(0, token.start - 60), token.start);
      if (/[!=]==?\s*$|(?:expect|message|error)\w*\s*[:=]\s*$/i.test(before)) continue;
      const nearest = around.findLast((b) => b.opener === '(' || b.opener === 'block');
      const call = nearest?.callee ?? '';
      if (ASSERTION.test(call) || NO_INPUT.test(call)) continue;
      if (!inputs.has(text)) inputs.set(text, file);
    }
  }
  return { inputs, texts, numbers };
}

/**
 * Find code that is fitted to the tests.
 * @param {{ sources: FileText[], tests: FileText[], others?: string[], specification?: unknown }} project
 *   `sources`: JavaScript files; `others`: contents of further files a person sees (pages, settings);
 *   `specification`: everything the build was told before the code was written (texts anywhere inside it count)
 * @returns {Fitted[]}
 */
export function findFittedCode({ sources, tests, others = [], specification }) {
  const { inputs, texts, numbers } = readTests(tests);
  if (inputs.size === 0) return [];
  const known = normalise(allTexts(specification).join('\n'));
  const shown = normalise(others.join('\n'));
  const files = sources.map(({ file, content }) => ({ file, content, ...readStrings(content) }));
  const allCode = files.map((f) => f.code).join('\n');

  /** Texts that the program uses for something else than recognising them. @type {Set<string>} */
  const owned = new Set();
  /** @type {Fitted[]} */
  const found = [];
  for (const { file, content, code, strings } of files) {
    /** @type {Map<number, boolean>} whether the table that starts at this position holds only inputs of tests */
    const tables = new Map();
    for (const { token, around } of strings) {
      const text = normalise(token.value);
      const use = useOf(code, token, around, allCode);
      if (use === 'other') {
        owned.add(text);
        continue;
      }
      if (use === 'key') {
        const at = tableOf(around);
        tables.set(at, (tables.get(at) ?? true) && inputs.has(text) && !known.includes(text));
      }
    }
    for (const { token, around } of strings) {
      const text = normalise(token.value);
      const kind = kindOf(text);
      const test = inputs.get(text);
      const use = kind && test ? useOf(code, token, around, allCode) : 'other';
      if (use === 'other' || !kind || !test) continue;
      const rest = content.slice(token.end, token.end + 300);
      const inSpec = known.includes(text);
      let sure;
      if (use === 'key') sure = tables.get(tableOf(around)) === true && startsWithExpected(rest.replace(/^\s*[:,]\s*/, ''));
      else if (inSpec) sure = overridesResult(rest) || (isProse(text) && startsWithNumbers(fixedAnswer(rest)));
      else sure = kind === 'long' || startsWithExpected(fixedAnswer(rest));
      if (sure) found.push({ file, line: lineAt(content, token.start), text: token.value, test });
    }
  }
  return found.filter(({ text }) => !owned.has(normalise(text)) && !shown.includes(normalise(text)));

  /** A counted result: `10` or `{ words: 10 }`, as the test expects it. @param {string} answer */
  function startsWithNumbers(answer) {
    const values = /^(?:\{[^{}]{0,200}\}|-?\d[\d_.]*)/.exec(answer)?.[0].match(/\d[\d_.]*/g) ?? [];
    return values.length > 0 && values.every((value) => numbers.has(value));
  }

  /** @param {string} answer code that starts with a value @returns {boolean} whether a test contains that value */
  function startsWithExpected(answer) {
    const number = /^-?(\d[\d_.]*)/.exec(answer);
    if (number) return numbers.has(number[1]);
    if (/^["'`]/.test(answer)) return texts.has(normalise(scanText(answer)[0]?.value ?? ''));
    return new RegExp(`^${LITERAL}`).test(answer);
  }
}

/** @param {Bracket[]} around @returns {number} where the table begins that a key stands in */
function tableOf(around) {
  const inner = around.at(-1);
  return (inner?.opener === '[' ? around.at(-2) : inner)?.at ?? -1;
}

/**
 * @param {string} code @param {TextToken} token @param {Bracket[]} around @param {string} allCode of the whole project
 * @returns {'compared' | 'key' | 'other'}
 */
function useOf(code, token, around, allCode) {
  const before = code.slice(Math.max(0, token.start - 160), token.start);
  const after = code.slice(token.end, token.end + 80);
  const operand = /^([\s\S]*?)[!=]==?\s*$/.exec(before);
  if (operand) return FAILURE_OPERAND.test(operand[1]) ? 'other' : 'compared';
  if (/^\s*[!=]==?(?!=)/.test(after)) return /^\s*[!=]==?\s*[\w$.?[\]]*\.(?:message|code|name|error|type|stack)\b/.test(after) ? 'other' : 'compared';
  if (/(?:^|[^\w$.])case\s*$/.test(before)) return 'compared';

  const inner = around.at(-1);
  const isFirstArgument = inner?.opener === '(' && code.slice(inner.at + 1, token.start).trim() === '';
  if (inner && COMPARING_CALL.test(inner.callee) && /^\s*[),]/.test(after) && (isFirstArgument || inner.callee === 'Object.is')) {
    return FAILURE_OPERAND.test(inner.callee.replace(/\.\w+$/, '')) ? 'other' : 'compared';
  }
  if (inner?.opener === '{' && /^\s*:/.test(after) && /[{,]\s*$/.test(before)) return 'key';
  if (inner?.opener === '[' && /\[\s*$/.test(before) && /^\s*,/.test(after)) {
    const outer = around.slice(-3, -1);
    if (outer.at(-1)?.opener === '[' && outer.at(0)?.callee === 'Map') return 'key';
  }

  // `const SPECIAL = '…'` is judged by what is done with the name.
  const alias = /(?:^|[^\w$.])(?:const|let|var)\s+([\w$]+)\s*=\s*$/.exec(before)?.[1];
  if (!alias || !/^\s*(?:;|\n|$)/.test(after)) return 'other';
  const name = alias.replace(/\$/g, '\\$&');
  const uses = [...allCode.matchAll(new RegExp(`(?<![\\w$.])${name}(?![\\w$])`, 'g'))].filter((use) => {
    const start = allCode.slice(Math.max(0, use.index - 200), use.index);
    return !/(?:const|let|var)\s+$/.test(start) && !/(?:import|export)\s*\{[^}]*$/.test(start);
  });
  const compared = uses.filter((use) =>
    /[!=]==?\s*$|(?:^|[^\w$.])case\s+$/.test(allCode.slice(Math.max(0, use.index - 40), use.index))
    || /^\s*[!=]==?/.test(allCode.slice(use.index + alias.length, use.index + alias.length + 20)));
  return uses.length > 0 && compared.length === uses.length ? 'compared' : 'other';
}

/** @param {string} rest source after a compared text @returns {string} source from the value that is answered, or '' */
function fixedAnswer(rest) {
  const match = /^[^;{}?]*?(?:\?|\)\s*\{?\s*return\b|\)\s*\{?\s*[\w.$]+\s*=(?!=)|:\s*return\b)\s*/.exec(rest);
  return match ? rest.slice(match[0].length) : '';
}

/** `… ? 10 : metrics.words`: a computed result is replaced by a fixed one. @param {string} rest */
function overridesResult(rest) {
  return new RegExp(`^[^;{}?]*?\\?\\s*(?:-?\\d[\\d_.]*|"[^"\\n]*"|'[^'\\n]*')\\s*:\\s*(?!${LITERAL})[\\w$(]`).test(rest);
}

/** @param {unknown} value @returns {string[]} every text anywhere inside it */
function allTexts(value) {
  if (typeof value === 'string') return [value];
  if (value === null || typeof value !== 'object') return [];
  return Object.values(value).flatMap(allTexts);
}

/** @param {Fitted} hit @returns {string} for a person and for the model that repairs it */
export function describeFitted({ line, text, test }) {
  const quoted = JSON.stringify(text.length > 80 ? `${text.slice(0, 77)}...` : text);
  return `line ${line} is fitted to a test: it recognises the exact text ${quoted} from ${test} instead of working for `
    + 'every input. Remove the special case and compute the result';
}
