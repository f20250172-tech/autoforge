// @ts-check
/**
 * Preloaded (`node --import`) into every process that runs a test file of a built project; see `test-run.js`.
 *
 * node:test reports the tests that have finished when the process ends. Code that calls `process.exit(0)` therefore
 * makes the remaining tests disappear without a trace, and the run looks like a pass. Here such a call becomes an
 * error, and a file counts as finished only when its process has ended by itself, which Node.js does when nothing is
 * left to run. The runner compares both kinds of note files: every process that started must also have finished.
 *
 * It also counts the assertions that were executed, so that a file whose tests check nothing is noticed. The count is
 * a lower bound: `assert(x)` as a plain call cannot be seen (see `mayAssertUnseen` in `test-run.js`).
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
  write(`${file}.started`, JSON.stringify({ file: process.argv[1] ?? '' }));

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
    if (ranDry && exitCalls.length === 0) write(`${file}.finished`, JSON.stringify({ assertions: assertions() }));
  });
}

/**
 * Count the calls of node:assert functions, also through `assert.strict` and `t.assert`.
 * @returns {() => number}
 */
function countAssertions() {
  let count = 0;
  const assert = createRequire(import.meta.url)('node:assert');
  const original = [...new Set([assert, assert.strict])].flatMap((target) => Object.keys(target)
    .filter((name) => typeof target[name] === 'function' && name !== 'strict' && !/^[A-Z]/.test(name))
    .map((name) => ({ target, name, call: target[name] })));
  // Imports by name (`import { equal } from …`) are bound to the value of this moment. `ok` is left alone: the message
  // of a failed `ok(x === 1)` quotes the calling line, which would then be a line of this file.
  for (const { target, name, call } of original) {
    if (name === 'ok') continue;
    target[name] = Object.defineProperty(/** @this {unknown} @param {unknown[]} args */ function counted(...args) {
      count++;
      try {
        return Reflect.apply(call, this, args);
      } catch (err) {
        if (err instanceof assert.AssertionError) Error.captureStackTrace(err, counted); // starts at the test again
        throw err;
      }
    }, 'name', { value: name });
  }
  syncBuiltinESMExports();
  // `assert.equal` hands out the real function, and asking for it counts.
  for (const { target, name, call } of original) {
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: true,
      get() {
        count++;
        return call;
      },
      set(value) {
        Object.defineProperty(target, name, { configurable: true, enumerable: true, writable: true, value });
      },
    });
  }
  return () => count;
}
