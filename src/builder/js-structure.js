// @ts-check
/**
 * What a JavaScript file answers, and under which condition: the values of `return`, `? :`, `??` and assignments, with
 * the `if` and `case` around them. Built on the scanner of `js-text.js`. It is not a parser. Code that it cannot follow
 * yields nothing, so whoever uses it finds too little and never something that is not there.
 */
import { scanText } from './js-text.js';

/** @typedef {[from: number, to: number]} Range */
/**
 * A condition that has to hold for an answer. `operand` is set for the labels of a `switch`.
 * @typedef {{ range: Range, negated: boolean, operand?: Range }} Guard
 */
/**
 * @typedef {object} Answer
 * @property {number} scope position of the function it belongs to, -1 outside of functions
 * @property {string} target `return`, or the variable that is assigned
 * @property {Range} range the expression
 * @property {Guard[]} guards the nearest first
 */

/** Characters that stand for the parts of the source that are not code, so that every position stays the same. */
export const STRING = '§';
const OTHER = { template: '¤', regex: '®', comment: ' ', string: STRING };
const OPEN = '([{';
const CLOSE = ')]}';
const KEYWORDS = new Set(('if else for while do switch case default return typeof in of instanceof new await async function const let var '
  + 'true false null undefined void delete this throw try catch finally break continue class extends yield static get set').split(' '));

/** @param {string} source */
export function readStructure(source) {
  const tokens = scanText(source);
  let code = '';
  let from = 0;
  for (const { type, start, end } of tokens) {
    code += source.slice(from, start) + source.slice(start, end).replace(/[^\n]/g, OTHER[type]);
    from = end;
  }
  code += source.slice(from);

  /** Position of the matching bracket, in both directions. @type {Map<number, number>} */
  const pair = new Map();
  /** Every bracket with the one around it. @type {Map<number, number>} */
  const parent = new Map();
  /** @type {number[]} */
  const stack = [];
  /** The innermost open bracket at each position. @type {Int32Array} */
  const around = new Int32Array(code.length + 1).fill(-1);
  for (let i = 0; i < code.length; i++) {
    if (CLOSE.includes(code[i]) && stack.length > 0) {
      const open = /** @type {number} */ (stack.pop());
      pair.set(open, i).set(i, open);
    }
    around[i] = stack.at(-1) ?? -1;
    if (OPEN.includes(code[i])) {
      parent.set(i, stack.at(-1) ?? -1);
      stack.push(i);
    }
  }

  /** @param {Range} range @returns {Range} without white space and brackets around the whole */
  const trim = ([a, b]) => {
    while (a < b && /\s/.test(code[a])) a++;
    while (b > a && /\s/.test(code[b - 1])) b--;
    return code[a] === '(' && pair.get(a) === b - 1 ? trim([a + 1, b - 1]) : [a, b];
  };
  const text = (/** @type {Range} */ [a, b]) => code.slice(a, b);

  /** The end of the expression that starts at a position. @param {number} at */
  const expressionEnd = (at) => {
    let choices = 0;
    let i = at;
    for (; i < code.length; i++) {
      const char = code[i];
      if (OPEN.includes(char)) {
        const end = pair.get(i);
        if (end === undefined) return i;
        i = end;
      } else if (CLOSE.includes(char) || char === ';' || char === ',') return i;
      else if (isChoice(i)) choices++;
      else if (char === ':' && choices-- === 0) return i;
      else if (char === '\n' && code.slice(at, i).trim() !== '') {
        // A line break ends a statement unless one of the two lines cannot stand alone.
        const next = /^\s*(\S{0,2})/.exec(code.slice(i, i + 400))?.[1] ?? '';
        const last = code.slice(Math.max(0, i - 400), i).trimEnd().at(-1) ?? '';
        if (!/^(?:[.?:*/%&|=<>,)+-]|in\b)/.test(next) && !/[=(,?:&|+*/%<>!-]/.test(last)) return i;
      }
    }
    return i;
  };
  /** A `?` that chooses, and not `?.` or `??`. @param {number} i */
  const isChoice = (i) => code[i] === '?' && code[i + 1] !== '?' && code[i - 1] !== '?' && !(code[i + 1] === '.' && !/\d/.test(code[i + 2] ?? ''));

  /** Where the operand in front of an operator starts. @param {number} at */
  const operandStart = (at) => {
    let i = at - 1;
    for (; i >= 0; i--) {
      const char = code[i];
      if (CLOSE.includes(char)) {
        const open = pair.get(i);
        if (open === undefined) return i + 1;
        i = open;
      } else if (OPEN.includes(char) || /[;,]/.test(char) || (char === ':' || isChoice(i))) return i + 1;
      else if (char === '=' && !/[=!<>]/.test(code[i - 1] ?? '') && code[i + 1] !== '=') return i + (code[i + 1] === '>' ? 2 : 1);
      else if (char === 'n' && /(?:^|[^\w$.])return$/.test(code.slice(Math.max(0, i - 7), i + 1)) && !/[\w$]/.test(code[i + 1] ?? '')) return i + 1;
    }
    return 0;
  };

  /** Split `a ? b : c`. @param {Range} range */
  const choiceIn = (range) => {
    const [a, b] = trim(range);
    for (let i = a; i < b; i++) {
      if (OPEN.includes(code[i])) i = pair.get(i) ?? b;
      else if (isChoice(i)) return choiceAt(i, a, b);
    }
    return null;
  };
  /** @param {number} at position of the `?` @param {number} start @param {number} end */
  const choiceAt = (at, start, end) => {
    const colon = expressionEnd(at + 1);
    if (code[colon] !== ':') return null;
    return { when: /** @type {Range} */ ([start, at]), yes: /** @type {Range} */ ([at + 1, colon]), no: /** @type {Range} */ ([colon + 1, end]) };
  };

  /** What stands in front of an opening brace. @param {number} brace */
  const headerOf = (brace) => {
    const before = code.slice(Math.max(0, brace - 200), brace).trimEnd();
    const end = brace - (code.slice(Math.max(0, brace - 200), brace).length - before.length);
    if (/=>$/.test(before)) return { kind: 'function' };
    if (/(?:^|[^\w$.])(?:else|do|try|finally)$/.test(before)) return { kind: 'plain' };
    if (before.endsWith(')')) {
      const open = pair.get(end - 1);
      if (open === undefined) return { kind: 'plain' };
      const word = /(?:^|[^\w$.])(if|for|while|switch|catch|with)\s*$/.exec(code.slice(Math.max(0, open - 12), open))?.[1]
        ?? (/\bfor\s+await\s*$/.test(code.slice(Math.max(0, open - 12), open)) ? 'for' : undefined);
      return { kind: word ?? 'function', condition: /** @type {Range} */ ([open + 1, end - 1]) };
    }
    if (/:$/.test(before) && headerKind(parent.get(brace) ?? -1) === 'switch') return { kind: 'plain' };
    return { kind: /[;{}]$/.test(before) || before === '' ? 'plain' : 'object' };
  };
  /** @param {number} brace @returns {string} */
  const headerKind = (brace) => (code[brace] === '{' ? headerOf(brace).kind : '');

  /** @param {number} at @returns {number} the brace of the function around a position */
  const scopeOf = (at) => {
    let block = around[at];
    while (block !== -1 && headerKind(block) !== 'function') block = parent.get(block) ?? -1;
    return block;
  };

  /** The labels of a `switch` that lead to a position directly inside it. @param {number} brace @param {number} at @returns {Range[]} */
  const labelsBefore = (brace, at) => {
    /** @type {Range[]} */
    let labels = [];
    let isLabelRow = false;
    for (let i = brace + 1; i < at; i++) {
      const label = /^(?:case(?![\w$])|default(?=\s*:))/.exec(code.slice(i, i + 9));
      if (label && !/[\w$.]/.test(code[i - 1] ?? '')) {
        const start = i + label[0].length;
        const end = label[0] === 'default' ? start : expressionEnd(start);
        if (!isLabelRow) labels = [];
        labels.push([start, end]);
        isLabelRow = true;
        i = code.indexOf(':', end);
        if (i === -1) return labels;
      } else if (OPEN.includes(code[i])) {
        isLabelRow = false;
        i = pair.get(i) ?? at;
      } else if (!/\s/.test(code[i])) isLabelRow = false;
    }
    return labels;
  };

  /** The conditions around a position, up to the function it is in. @param {number} at @returns {Guard[]} */
  const guardsOf = (at) => {
    /** @type {Guard[]} */
    const guards = [];
    /** `if (…) return x` and the same behind `else`. @param {number} position */
    const withoutBraces = (position) => {
      const before = code.slice(0, position).trimEnd();
      if (!before.endsWith(')')) return;
      const open = pair.get(before.length - 1);
      if (open !== undefined && /(?:^|[^\w$.])if\s*$/.test(code.slice(Math.max(0, open - 8), open))) addCondition([open + 1, before.length - 1]);
    };
    const addCondition = (/** @type {Range} */ range) => {
      guards.push({ range, negated: /^\s*!(?!=)|[^=]!==?/.test(` ${text(range)}`) });
    };
    withoutBraces(at);
    let inner = at;
    for (let block = around[at]; block !== -1; block = parent.get(block) ?? -1) {
      if (code[block] !== '{') continue;
      const { kind, condition } = headerOf(block);
      if (kind === 'function') break;
      if (kind === 'if' && condition) addCondition(condition);
      else if (kind === 'switch' && condition) {
        const labels = labelsBefore(block, inner);
        if (labels.length > 0 && labels.every(([a, b]) => b > a)) {
          for (const range of labels) guards.push({ range, negated: false, operand: condition });
        }
      }
      inner = block;
    }
    return guards;
  };

  /** @returns {Answer[]} */
  const readAnswers = () => {
    /** @type {Answer[]} */
    const answers = [];
    const add = (/** @type {number} */ at, /** @type {number} */ start, /** @type {string} */ target) => {
      const end = expressionEnd(start);
      if (code.slice(start, end).trim() !== '') answers.push({ scope: scopeOf(at), target, range: [start, end], guards: guardsOf(at) });
    };
    for (const match of code.matchAll(/(?<![\w$.])return(?![\w$])/g)) add(match.index, match.index + 6, 'return');
    for (const match of code.matchAll(/(?<![\w$.])(?:(?:const|let|var)\s+)?([\w$]+(?:\.[\w$]+)*)\s*=(?![=>])/g)) {
      add(match.index, match.index + match[0].length, match[1]);
    }
    return answers;
  };

  return {
    source, code, tokens, pair, parent, around, trim, text, expressionEnd, operandStart, choiceIn, choiceAt, isChoice, scopeOf, answers: readAnswers(),
    /** @param {number} at @returns {string} the text of the string that starts here */
    stringAt: (at) => tokens.find((token) => token.start === at && token.type === 'string')?.value ?? '',
  };
}

/** @typedef {ReturnType<typeof readStructure>} Structure */

/**
 * The variables a piece of code reads, as paths (`order.option`). Names of called functions and methods are left out.
 * @param {string} code of a `Structure`
 * @returns {string[]}
 */
export function pathsIn(code) {
  /** @type {string[]} */
  const paths = [];
  for (const match of code.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*/g)) {
    const parts = match[0].replaceAll('?', '').split('.');
    if (KEYWORDS.has(parts[0])) continue;
    const after = code.slice(match.index + match[0].length);
    if (/^\s*(?:\?\.)?\(/.test(after)) parts.pop();
    if (parts.length > 0 && !/^\s*:(?!:)/.test(after)) paths.push(parts.join('.'));
  }
  return [...new Set(paths)];
}
