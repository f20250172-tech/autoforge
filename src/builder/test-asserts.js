// @ts-check
/**
 * Whether the tests of a file assert anything, and whether they hide an assertion that failed. `test-guard.js` has counted
 * the assertions of each test while it ran; what it could not see is looked for in the text, and then the test is not
 * doubted. Nothing is run here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { relativeImports } from '../agent/protocol.js';
import { resolveInside } from '../core/fsx.js';
import { codeOnly } from './js-text.js';
import { topTests } from './steps/check-gate.js';

/** Assertions that the guard cannot count: plain calls, `new Assert()`, snapshots, and checks written by hand. */
const UNSEEN_CHECK = /\bAssert\s*\(|\bsnapshot\s*\(|\bfileSnapshot\s*\(|(?<![\w$.])throw\b|\bPromise\.reject\s*\(|\bdone\s*\(/;
/** Checks may run in a process or thread of their own; `execFileSync` throws when the program fails. */
const RUNS_ELSEWHERE = /(?<![\w$.])(?:new\s+Worker|fork|exec)\s*\(|\b(?:execSync|execFile(?:Sync)?|promisify)\s*\(/;

/**
 * Whether a test file may check something that the guard could not count. Reads the file and the modules it imports;
 * when in doubt the answer is yes, so that the report does not cast doubt on an honest test.
 * @param {string} projectDir @param {string} testFile project-relative
 * @param {string} [text] a part of the test file, to be read in its place
 * @returns {boolean}
 */
export function mayAssertUnseen(projectDir, testFile, text) {
  const testDir = path.posix.dirname(testFile);
  const seen = new Set();
  const queue = [testFile];
  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.pop());
    if (seen.has(file)) continue;
    seen.add(file);
    let source;
    try {
      source = file === testFile && text !== undefined ? text : fs.readFileSync(resolveInside(projectDir, file), 'utf8');
    } catch {
      if (file === testFile) return true;
      continue; // imported without its ending, or generated while the tests ran
    }
    const code = codeOnly(source);
    // Names that stand for the assert function itself: `import assert from`, `import * as`, `{ ok }`, `{ strict as a }`.
    const names = [...source.matchAll(/import\s+([^;'"]*?)\s+from\s*['"](?:node:)?assert(?:\/strict)?['"]/g)].flatMap((m) => m[1]
      .split(/[{},]/).map((part) => part.trim()).filter((part) => /^(?:[\w$]+|(?:\*|ok|strict|default)\s+as\s+[\w$]+)$/.test(part))
      .map((part) => part.split(/\s+/).at(-1) ?? ''))
      .concat([...source.matchAll(/([\w$]+)\s*=\s*require\(\s*['"](?:node:)?assert(?:\/strict)?['"]\s*\)/g)].map((m) => m[1]));
    for (const name of names) {
      // Functions such as `equal` are counted under every name; a direct call of `assert`, `strict` or `ok` is not.
      if (COUNTED_BY_NAME.test(name)) continue;
      if (new RegExp(`(?<![\\w$.])${name.replace(/\$/g, '\\$&')}\\s*(?:\\.\\s*strict\\s*)?\\(`).test(code)) return true;
    }
    // Program code throws and starts processes for its own reasons; only in the tests that is a way to check.
    const isTestCode = file === testFile || path.posix.dirname(file).startsWith(testDir) || names.length > 0;
    if (isTestCode && (UNSEEN_CHECK.test(code) || RUNS_ELSEWHERE.test(code))) return true;
    for (const spec of relativeImports(source)) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
  }
  return false;
}

/** Whether a test file opens pages. @param {string} projectDir @param {string} testFile project-relative */
export function usesDriver(projectDir, testFile) {
  try {
    return relativeImports(fs.readFileSync(resolveInside(projectDir, testFile), 'utf8')).some((spec) => /(?:^|\/)browser-testing\.js$/.test(spec));
  } catch {
    return false;
  }
}

/**
 * Whether a test of pages waits for something that a person must see. The driver fails the test when it does not come,
 * so such a test checks something without calling an assertion: free models write nearly every second page test so. A
 * wait that nobody waits for (no `await`) is none.
 * @param {string} text of the test
 */
function waitsForPages(text) {
  const code = codeOnly(text);
  return [...code.matchAll(/\.\s*waitFor(?:Text|TextGone|Visible|Hidden)\s*\(/g)]
    .some((match) => /(?<![\w$.])(?:await|return)(?![\w$])|=>/.test(/[^;{}]*$/.exec(code.slice(0, match.index))?.[0] ?? ''));
}

/** @param {string} name of a test or a subtest, in full @param {string} test name of a top-level test */
const isWithin = (name, test) => name === test || name.startsWith(`${test} > `);
const oneLine = (/** @type {string} */ name) => name.replace(/\s+/g, ' ').trim();

/**
 * The tests of a file that passed without an assertion that could be seen, and that hold nothing that could not be seen.
 * @param {string} projectDir @param {string} file project-relative
 * @param {import('./test-guard.js').Counts} counts @param {string[]} passed names of its top-level tests that passed
 * @returns {string[]}
 */
export function silentTests(projectDir, file, counts, passed) {
  const silent = passed.filter((name) => !counts.tests.some((test) => test.assertions > 0 && isWithin(test.name, name)));
  if (silent.length === 0) return [];
  const source = fs.readFileSync(resolveInside(projectDir, file), 'utf8');
  const tests = topTests(source);
  return silent.filter((name) => {
    const own = tests.find((test) => oneLine(test.name) === oneLine(name));
    // What the other tests do says nothing about this one; helper functions of the file may check for it.
    const text = own ? tests.filter((test) => test !== own).reduce((all, { at, end }) => all.slice(0, at) + all.slice(at, end).replace(/[^\n]/g, ' ') + all.slice(end), source) : source;
    return !mayAssertUnseen(projectDir, file, text) && !(usesDriver(projectDir, file) && waitsForPages(text));
  });
}

/**
 * The tests in which an assertion failed although none of them is reported as failed.
 * @param {string} file @param {import('./test-guard.js').Counts} counts @param {import('./test-run.js').TapFailure[]} failures
 * @returns {string[]} full names; '' for what ran before the first test
 */
export function hidingTests(file, counts, failures) {
  const reported = failures.filter((failure) => failure.file === file).map(({ name }) => name);
  return counts.tests.filter(({ name, failed }) => failed > 0 && !reported.some((one) => isWithin(name, one) || name.endsWith(` > ${one}`))).map(({ name }) => name);
}

export const NO_CATCH = 'A failed assertion must end the test, so do not catch it: no try/catch around an assertion, no .catch() behind it, and await every promise. '
  + 'To wait for something on a page use await page.waitForText(selector, text). To wait for an answer, compare the value in a loop with if, and assert once after the loop.';

/** Functions of node:assert that the guard counts when they are imported by name. */
const COUNTED_BY_NAME = /^(?:(?:not)?(?:[eE]qual|[dD]eep(?:Strict)?Equal|[sS]trictEqual)|(?:does)?(?:not)?(?:[mM]atch|[rR]ejects?|[tT]hrows?)|fail|ifError|partialDeepStrictEqual)$/;
