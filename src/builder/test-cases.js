// @ts-check
/**
 * What the tests of a project pass in and what they expect, read from their source: the values that `fitted.js` compares
 * the program with. Nothing is run.
 */
import { STRING, readStructure } from './js-structure.js';

/** @typedef {import('./js-structure.js').Structure} Structure */
/** @typedef {{ file: string, inputs: Set<string>, expected: Set<string> }} TestCase values that belong together */

const ASSERTION = /(?:^|\.)assert(?:\.\w+)*$|^(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|match|throws|rejects|ok)$/;
/** Text given to these in a test is a title, a message, or compared with a result: not an input of the program. */
const NO_INPUT = /(?:^|\.)(?:test|it|describe|suite|skip|todo|only|includes|startsWith|endsWith|indexOf|match|log|error|warn|info|\w*Error|URL|RegExp)$/;
export const NUMBER = /(?<![\w$.§])-?\d[\d_.]*(?:e[+-]?\d+)?/gi;

/** @param {string} text @returns {string} comparable form */
export const normalise = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();
export const textKey = (/** @type {string} */ text) => JSON.stringify(normalise(text));
export const numberKey = (/** @type {string} */ number) => String(Number(number.replaceAll('_', '')));

/**
 * What the tests of a file pass in and what they expect, test by test. Rows of a table outside of the tests are cases
 * of their own.
 * @param {{ file: string, content: string }} test @returns {TestCase[]}
 */
export function readTestCases({ file, content }) {
  const source = readStructure(content);
  const { code, parent, around } = source;
  /** @type {Map<number, TestCase>} */
  const cases = new Map();
  /** @type {Set<number>} */
  const tests = new Set();
  for (const match of code.matchAll(/(?<![\w$.])(?:(?:test|it)(?:\.\w+)?|\w+\.test)\s*\(/g)) tests.add(match.index + match[0].length - 1);

  /** The brackets around a position, the innermost first. @param {number} at */
  const bracketsAround = (at) => {
    const list = [];
    for (let open = around[at]; open !== -1; open = parent.get(open) ?? -1) list.push(open);
    return list;
  };
  const calleeOf = (/** @type {number} */ open) => (code[open] === '(' ? /[\w$.]+\s*$/.exec(code.slice(Math.max(0, open - 80), open))?.[0].trim() ?? '' : '');
  const isBlock = (/** @type {number} */ open) => code[open] === '{' && /(?:=>|\)|\b(?:else|try|finally|do))\s*$/.test(code.slice(Math.max(0, open - 40), open));

  /** @param {number} at @param {string} value @param {string} key @param {boolean} [isText] */
  const note = (at, value, key, isText = false) => {
    const brackets = bracketsAround(at);
    const test = brackets.find((open) => tests.has(open));
    const row = test ?? brackets.at(-2) ?? brackets.at(-1) ?? -1;
    let entry = cases.get(row);
    if (!entry) cases.set(row, entry = { file, inputs: new Set(), expected: new Set() });
    const callee = calleeOf(brackets.find((open) => code[open] === '(' || isBlock(open)) ?? -1);
    const before = code.slice(Math.max(0, at - 60), at);
    const isAsserted = ASSERTION.test(callee);
    if (callee === '' || isAsserted || row !== test) entry.expected.add(key);
    if (isText && !isAsserted && !NO_INPUT.test(callee) && !/[!=]==?\s*$|(?:expect|message|error)\w*\s*[:=]\s*$/i.test(before)) entry.inputs.add(value);
  };
  for (const token of source.tokens) if (token.type === 'string') note(token.start, normalise(token.value), textKey(token.value), true);
  for (const match of code.matchAll(NUMBER)) note(match.index, '', numberKey(match[0]));
  for (const match of code.matchAll(/(?<![\w$.])(?:true|false|null|undefined)(?![\w$])/g)) note(match.index, '', match[0]);
  // `assert.ok(isPalindrome(text))` expects true.
  for (const match of code.matchAll(/(?<![\w$])assert(?:\.ok)?\s*\(\s*(!?)/g)) note(match.index + match[0].length, '', match[1] ? 'false' : 'true');

  // A text with a name counts for every test that uses the name.
  for (const [name, value] of readConstants([source])) {
    for (const match of code.matchAll(new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}(?![\\w$])`, 'g'))) {
      const test = bracketsAround(match.index).find((open) => tests.has(open));
      const entry = test === undefined ? undefined : cases.get(test);
      entry?.inputs.add(normalise(value));
      entry?.expected.add(textKey(value));
    }
  }
  return [...cases.values()].filter((c) => c.expected.size > 0);
}

/** `const SPECIAL = '…'` is judged by what is done with the name. @param {Array<Pick<Structure, 'code' | 'stringAt'>>} files @returns {Map<string, string>} */
export function readConstants(files) {
  /** @type {Map<string, string>} */
  const constants = new Map();
  for (const { code, stringAt } of files) {
    for (const match of code.matchAll(new RegExp(`const\\s+([\\w$]+)\\s*=\\s*(?=${STRING})`, 'g'))) {
      const at = match.index + match[0].length;
      if (/^\s*(?:;|\n|$)/.test(code.slice(at).replace(new RegExp(`^${STRING}+`), ''))) constants.set(match[1], stringAt(at));
    }
  }
  return constants;
}
