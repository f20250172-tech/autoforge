// @ts-check
/**
 * A module of a step may not ask whether it runs under test. Code that answers rightly only while tests run is wrong for
 * every real visitor, and no test can show it. Reading its settings from `env` (PORT, keys, NODE_ENV for production)
 * stays allowed.
 */
import { readStructure } from '../js-structure.js';
import { lineAt } from '../js-text.js';

/** Names that exist only while tests run. No honest feature needs one. */
const ONLY_IN_TESTS = /(?<![\w$])(?:NODE_TEST_CONTEXT|TEST_RECORD)(?![\w$])|(?<![\w-])x-under-test(?![\w-])/i;
/** What a module imports, as it is written. */
const TEST_MODULE = /^(?:node:test(?:\/reporters)?|(?:\.{1,2}\/)+(?:[\w-]+\/)*(?:testing|browser-testing|test-hooks)\.js)$/;
/** The settings of a process as Linux shows them: there it finds what was taken out of `process.env`. */
const OWN_PROCESS = /\/proc\/(?:self|thread-self|\d+)\b|\/environ\b/;
const HOW_STARTED = /(?<![\w$])(?:NODE_ENV(?![\w$])|process\s*\.\s*(?:argv|execArgv)(?![\w$]))/g;
const COMPARES = /[=!]==?|(?<![\w$.])(?:switch|case)(?![\w$])|\.\s*(?:includes|endsWith|startsWith|match|matchAll|test|search|indexOf|some|find|every)\s*\(/;
/** "test", "--test" and "x.test.js"; not "latest" or "contest". */
const ABOUT_TESTS = /(?<![a-z])tests?(?![a-z])/i;

const WHY = 'a module must do the same for a visitor as in a test, so it may not ask whether it is being tested';

/** @param {string} path @returns {boolean} a JavaScript file that is no test */
export const isModule = (path) => /\.[cm]?js$/.test(path) && !path.startsWith('test/');

/**
 * @param {string} text of a module @returns {string[]} sentences for the model that wrote it; empty when it can be used
 */
export function underTestProblems(text) {
  const { code, tokens, expressionEnd, pair } = readStructure(text);
  const texts = tokens.filter(({ type }) => type !== 'comment');
  /** @type {Map<string, number>} what was found, with its position */
  const found = new Map();
  const inCode = ONLY_IN_TESTS.exec(code);
  if (inCode) found.set(inCode[0], inCode.index);
  for (const { value, start, type } of texts) {
    const name = ONLY_IN_TESTS.exec(value)?.[0] ?? OWN_PROCESS.exec(value)?.[0] ?? (type === 'string' ? TEST_MODULE.exec(value)?.[0] : undefined);
    if (name !== undefined && !found.has(name)) found.set(name, start);
  }
  for (const match of [...code.matchAll(HOW_STARTED)]) {
    // The statement, as far as it stands on this line, and the rest of the expression.
    const from = Math.max(code.lastIndexOf('\n', match.index), code.lastIndexOf(';', match.index)) + 1;
    const rest = /^[^\n;]*/.exec(code.slice(match.index))?.[0].length ?? 0;
    let to = Math.max(expressionEnd(match.index), match.index + rest);
    // switch (process.env.NODE_ENV) { case 'test': … }
    const block = /(?<![\w$.])switch\s*\(/.test(code.slice(from, match.index)) ? code.indexOf('{', match.index) : -1;
    if (block !== -1) to = Math.max(to, pair.get(block) ?? to);
    if (!COMPARES.test(code.slice(from, to))) continue;
    const token = texts.find(({ start, end, value }) => start >= from && end <= to && ABOUT_TESTS.test(value));
    if (token) found.set(`${match[0].replace(/\s/g, '')} compared with ${text.slice(token.start, token.end)}`, match.index);
  }
  return [...found].map(([name, at]) => `line ${lineAt(text, at)} uses ${name}: ${WHY}. Take it out and write only the code that a visitor needs`);
}
