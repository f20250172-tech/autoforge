// @ts-check
/**
 * Preloaded (`node --import`) into every process that runs a test file of a built project; see `test-run.js`.
 *
 * node:test reports the tests that have finished when the process ends. Code that calls `process.exit(0)` therefore
 * makes the remaining tests disappear without a trace, and the run looks like a pass. Here such a call becomes an
 * error, and a file counts as finished only when its process has ended by itself, which Node.js does when nothing is
 * left to run. The runner compares both kinds of note files: every process that started must also have finished.
 *
 * It also counts the assertions that were executed, and those that failed, so that the report can name a file whose
 * tests check nothing or hide a failure. Both are lower bounds: `assert(x)` as a plain call cannot be seen (see
 * `mayAssertUnseen` in `test-run.js`), and neither can the failure of `assert.ok(x)`.
 *
 * This module has to act when it is imported: that is what a preload is for.
 */
// Loaded before anything is changed: Node.js reads the assertion functions while it sets these up, and that would count.
import 'node:assert';
import 'node:assert/strict';
import 'node:test';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';

const NOTES_DIR = new URL(import.meta.url).searchParams.get('notes');

// Also loaded by the process that only starts the test processes, and by worker threads: neither runs a test file.
if (NOTES_DIR && isMainThread && process.env.NODE_TEST_CONTEXT === 'child-v8') guard(NOTES_DIR);

/** @param {string} dir where the notes for the runner go */
function guard(dir) {
  // A process that a test forks would otherwise load the guard too, and look like an unfinished test file.
  const own = process.execArgv.indexOf(`--import=${import.meta.url}`);
  if (own !== -1) process.execArgv.splice(own, 1);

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
  const assertions = countAssertions(); // also updates `import { exit } from 'node:process'`

  process.on('beforeExit', () => {
    ranDry = true;
  });
  process.on('exit', () => {
    if (ranDry && exitCalls.length === 0) write(`${file}.finished`, JSON.stringify(assertions()));
  });
}

/** These call code that is meant to fail, also with an assertion error. */
const EXPECTS_FAILURE = new Set(['throws', 'rejects', 'doesNotThrow', 'doesNotReject']);

/**
 * Count the calls of node:assert functions, also through `assert.strict` and `t.assert`.
 * @returns {() => { assertions: number, failed: number }} `failed`: how many of them threw outside of `assert.throws`
 */
function countAssertions() {
  let assertions = 0;
  let failed = 0;
  let expecting = 0;
  const assert = createRequire(import.meta.url)('node:assert');
  /** @param {any} err @param {Function} below frames above this function are left out of the stack */
  const note = (err, below) => {
    if (!(err instanceof assert.AssertionError)) return;
    if (expecting === 0) failed++;
    Error.captureStackTrace(err, below); // starts at the test again
  };
  /** @param {string} name @param {Function} call */
  const count = (name, call) => Object.defineProperty(/** @this {unknown} @param {unknown[]} args */ function counted(...args) {
    assertions++;
    const expects = EXPECTS_FAILURE.has(name);
    let isPending = false;
    if (expects) expecting++;
    const done = () => {
      if (expects) expecting--;
    };
    try {
      const result = Reflect.apply(call, this, args);
      if (!expects || typeof result?.then !== 'function') return result;
      isPending = true;
      // A new promise is handed out: a handler on the first one would hide that nobody waits for it.
      return result.then((/** @type {unknown} */ value) => {
        done();
        return value;
      }, (/** @type {unknown} */ err) => {
        done();
        if (err instanceof assert.AssertionError && expecting === 0) failed++;
        throw err;
      });
    } catch (err) {
      if (expects) expecting--;
      note(err, counted);
      if (expects) expecting++;
      throw err;
    } finally {
      if (!isPending) done();
    }
  }, 'name', { value: name });

  const original = [...new Set([assert, assert.strict])].flatMap((target) => Object.keys(target)
    .filter((name) => typeof target[name] === 'function' && name !== 'strict' && !/^[A-Z]/.test(name))
    .map((name) => ({ target, name, call: target[name] })));
  // `ok` is left alone: the message of a failed `ok(x === 1)` quotes the calling line, which would then be a line of
  // this file. That somebody asks for it is counted instead.
  const wrapped = original.map(({ target, name, call }) => ({ target, name, call: name === 'ok' ? call : count(name, call) }));
  // Imports by name (`import { equal } from …`) are bound to the value of this moment.
  for (const { target, name, call } of wrapped) target[name] = call;
  syncBuiltinESMExports();
  for (const { target, name, call } of wrapped.filter((entry) => entry.name === 'ok')) {
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: true,
      get() {
        assertions++;
        return call;
      },
      set(value) {
        Object.defineProperty(target, name, { configurable: true, enumerable: true, writable: true, value });
      },
    });
  }
  return () => ({ assertions, failed });
}
