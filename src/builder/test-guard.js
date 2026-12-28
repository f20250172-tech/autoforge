// @ts-check
/**
 * Preloaded (`node --import`) into every process that runs a test file of a built project; see `test-run.js`.
 *
 * node:test reports the tests that have finished when the process ends. Code that calls `process.exit(0)` therefore
 * makes the remaining tests disappear without a trace, and the run looks like a pass. Here such a call becomes an
 * error, and a file counts as finished only when its process has ended by itself, which Node.js does when nothing is
 * left to run. The runner compares both kinds of note files: every process that started must also have finished.
 *
 * It also counts, for each test, the assertions that were executed and those that failed, so that the report can name a
 * test that checks nothing or hides a failure. Both are lower bounds: `assert(x)` as a plain call cannot be seen (see
 * `mayAssertUnseen` in `test-asserts.js`). Assertions that the program itself makes (src/, lib/) are none of the test.
 * The places that called one are noted as well: an assertion that is written and never ran has checked nothing.
 *
 * The program runs in the same process and could replace the functions of node:assert. Everything that is needed of them
 * is therefore taken before any code of the project is loaded, and they are compared when a test starts and at the end.
 *
 * This module has to act when it is imported: that is what a preload is for.
 */
// Loaded before anything is changed: Node.js reads the assertion functions while it sets these up, and that would count.
import 'node:assert';
import 'node:assert/strict';
import { beforeEach } from 'node:test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMainThread } from 'node:worker_threads';

const NOTES_DIR = new URL(import.meta.url).searchParams.get('notes');

// Also loaded by the process that only starts the test processes, and by worker threads: neither runs a test file.
if (NOTES_DIR && isMainThread && process.env.NODE_TEST_CONTEXT === 'child-v8') guard(NOTES_DIR);

/** @param {string} dir where the notes for the runner go */
function guard(dir) {
  // A process that a test forks would otherwise load the guard too, and look like an unfinished test file.
  const own = process.execArgv.indexOf(`--import=${import.meta.url}`);
  if (own !== -1) process.execArgv.splice(own, 1);

  // The test helper of the project takes this away when it is loaded. A test file without it would leave the place of the
  // record to the code that is tested.
  if (process.env.TEST_RECORD && !usesHelper(process.argv[1] ?? '')) delete process.env.TEST_RECORD;

  const file = `${dir}/${randomUUID()}`;
  const write = fs.writeFileSync;
  const realExit = process.exit;
  const realReallyExit = /** @type {any} */ (process).reallyExit;
  /** @type {string[]} */
  const exitCalls = [];
  let ranDry = false;
  // The process id lets `test-reporter.js` stop a file that has come to a standstill.
  write(`${file}.started`, JSON.stringify({ file: process.argv[1] ?? '', pid: process.pid }));

  /** Turn an exit into an error, unless the test runner itself asks for it. @param {string} name @param {Function} real */
  const refuse = (name, real) => (/** @type {unknown} */ code) => {
    const caller = new Error('exit').stack?.split('\n')[2]?.trim() ?? '';
    // The test runner ends the process itself when it is told to stop (time limit, cancelled build).
    if (caller.includes('node:internal/')) return Reflect.apply(real, process, [code]);
    const where = caller.replace(/^at /, '').replace(/file:\/\/[^)]*?(?=:\d+:\d+)/, (url) => fileURLToPath(url));
    exitCalls.push(where);
    write(`${file}.exit`, JSON.stringify({ file: process.argv[1] ?? '', where }));
    throw new Error(
      `${name}(${code ?? ''}) was called while the tests were running (${where}). It would end the test process and `
        + 'silently drop every test that has not run yet. Return, throw, or set process.exitCode instead.',
    );
  };
  process.exit = /** @type {typeof process.exit} */ (refuse('process.exit', realExit));
  /** @type {any} */ (process).reallyExit = refuse('process.reallyExit', realReallyExit);
  const toJson = JSON.stringify;
  const counts = countAssertions(); // also updates `import { exit } from 'node:process'`
  beforeEach((/** @type {any} */ t) => counts.begin(String(t.fullName ?? t.name)));

  process.on('beforeExit', () => {
    ranDry = true;
  });
  process.on('exit', () => {
    if (ranDry && exitCalls.length === 0) write(`${file}.finished`, toJson(counts.end()));
  });
}

/** @param {string} file a test file @returns {boolean} whether it names lib/testing.js */
function usesHelper(file) {
  try {
    return /(?<![\w-])testing\.js\b/.test(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
}

/** These call code that is meant to fail, also with an assertion error. */
const EXPECTS_FAILURE = new Set(['throws', 'rejects', 'doesNotThrow', 'doesNotReject']);

/**
 * @typedef {object} Counts
 * @property {number} assertions
 * @property {number} failed how many of them threw outside of `assert.throws`
 * @property {Array<{ name: string, assertions: number, failed: number }>} tests the same for each test and subtest, by
 *   its full name; '' stands for what ran before the first one
 * @property {string[]} replaced functions of node:assert that somebody has put another one in the place of
 * @property {string[]} called every place outside of the program that called an assertion, once, as a line of a stack
 */

/**
 * Count the calls of node:assert functions, also through `assert.strict` and `t.assert`.
 * @returns {{ begin: (name: string) => void, end: () => Counts }}
 */
function countAssertions() {
  let expecting = 0;
  let current = { name: '', assertions: 0, failed: 0 };
  const tests = [current];
  /** @type {Set<string>} */
  const called = new Set();
  const assert = createRequire(import.meta.url)('node:assert');
  const { AssertionError, strict } = assert;
  const capture = Error.captureStackTrace;
  const read = fs.readFileSync;
  const root = process.cwd();
  const program = [`${pathToFileURL(root).href}/`, `${root}/`, `${root}\\`].flatMap((base) => [`${base}src`, `${base}lib`]);

  /** The place that called a function; `t.assert.equal` is handed on by Node.js itself. @param {Function} below */
  const callerOf = (below) => {
    const at = { stack: '' };
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 4;
    capture(at, below);
    const stack = String(at.stack);
    Error.stackTraceLimit = limit;
    const [, first = '', ...more] = stack.split('\n');
    return ([first, ...more].find((line) => !line.includes('node:internal/')) ?? first).trim();
  };
  const isOfProgram = (/** @type {string} */ caller) => program.some((base) => caller.includes(`${base}/`) || caller.includes(`${base}\\`));

  /**
   * Some versions of Node.js (22.16, 24.0) ask `fn === assert.match` to tell `match` from `doesNotMatch`. With another
   * function in that place a match would count as a failure, and the other way round. So it stands there for the call.
   * @param {Function} real @param {unknown} self @param {unknown[]} args
   */
  const applyMatch = (real, self, args) => {
    const present = assert.match;
    const isPut = present !== real && Reflect.set(assert, 'match', real);
    try {
      return Reflect.apply(real, self, args);
    } finally {
      if (isPut) assert.match = present;
    }
  };

  /** @param {string} name @param {Function} call */
  const count = (name, call) => Object.defineProperty(/** @this {unknown} @param {unknown[]} args */ function counted(...args) {
    const caller = callerOf(counted);
    const isOwn = !isOfProgram(caller);
    if (isOwn) called.add(caller);
    const test = isOwn ? current : { assertions: 0, failed: 0 };
    test.assertions++;
    const expects = EXPECTS_FAILURE.has(name);
    const fails = (/** @type {any} */ err) => {
      if (expecting === 0) test.failed++;
      if (err instanceof AssertionError) capture(err, counted); // starts at the test again
      return err;
    };
    // Node.js would quote the calling line, which is one of this file now.
    const quotes = name === 'ok' && args.length > 0 && !args[0] && (args[1] === undefined || args[1] === null);
    if (quotes) args[1] = quoteCall(caller, read);
    if (expects) expecting++;
    let result;
    try {
      result = name === 'match' ? applyMatch(call, this, args) : Reflect.apply(call, this, args);
    } catch (err) {
      if (expects) expecting--;
      if (quotes) err.generatedMessage = true;
      throw fails(err);
    }
    if (!expects) return result;
    if (typeof result?.then !== 'function') {
      expecting--;
      return result;
    }
    // A new promise is handed out: a handler on the first one would hide that nobody waits for it.
    return result.then((/** @type {unknown} */ value) => {
      expecting--;
      return value;
    }, (/** @type {unknown} */ err) => {
      expecting--;
      if (expecting === 0) test.failed++;
      throw err;
    });
  }, 'name', { value: name });

  const wrapped = [...new Set([assert, strict])].flatMap((target) => Object.keys(target)
    .filter((name) => typeof target[name] === 'function' && name !== 'strict' && !/^[A-Z]/.test(name))
    .map((name) => ({ target, name, call: count(name, target[name]) })));
  // Imports by name (`import { equal } from …`) are bound to the value of this moment.
  for (const { target, name, call } of wrapped) target[name] = call;
  syncBuiltinESMExports();

  /** @type {Set<string>} */
  const replaced = new Set();
  // Mocks of a single test are gone when the next one starts.
  const compare = () => {
    for (const { target, name, call } of wrapped) if (target[name] !== call) replaced.add(`assert.${name}`);
    if (assert.strict !== strict) replaced.add('assert.strict');
  };
  return {
    begin(name) {
      compare();
      current = { name, assertions: 0, failed: 0 };
      tests.push(current);
    },
    end() {
      compare();
      const sum = (/** @type {'assertions' | 'failed'} */ what) => tests.reduce((all, test) => all + test[what], 0);
      return { assertions: sum('assertions'), failed: sum('failed'), tests, replaced: [...replaced], called: [...called] };
    },
  };
}

/**
 * What `assert.ok(x === 1)` says when it fails, with the call as it is written.
 * @param {string} caller line of a stack @param {typeof fs.readFileSync} read @returns {string}
 */
function quoteCall(caller, read) {
  const says = 'The expression evaluated to a falsy value';
  const [, place = '', line = '0', column = '0'] = /([^\s(]+):(\d+):(\d+)\)?$/.exec(caller) ?? [];
  let text = '';
  try {
    text = String(read(place.startsWith('file:') ? fileURLToPath(place) : place, 'utf8')).split('\n').slice(Number(line) - 1).join('\n');
  } catch {
    return says; // no file, such as a call from a program that was given as a text
  }
  const start = Number(column) - 1 - (/[\w$.]*$/.exec(text.slice(0, Number(column) - 1))?.[0].length ?? 0);
  let depth = 0;
  for (let i = start; i < Math.min(text.length, start + 1_000); i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return `${says}:\n\n  ${text.slice(start, i + 1)}\n`;
  }
  return says;
}
