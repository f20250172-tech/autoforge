// @ts-check
/**
 * Preloaded (`node --import`) into every process that runs a test file of a built project; see `test-run.js`.
 *
 * node:test reports the tests that have finished when the process ends. Code that calls `process.exit(0)` therefore
 * makes the remaining tests disappear without a trace, and the run looks like a pass. Here such a call becomes an
 * error, and a file counts as finished only when its process has ended by itself, which Node.js does when nothing is
 * left to run. The runner compares both kinds of note files: every process that started must also have finished.
 *
 * This module has to act when it is imported: that is what a preload is for.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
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
  /** @type {string[]} */
  const exitCalls = [];
  let ranDry = false;
  write(`${file}.started`, JSON.stringify({ file: process.argv[1] ?? '' }));

  process.exit = /** @type {typeof process.exit} */ ((code) => {
    const caller = new Error('exit').stack?.split('\n')[2]?.trim() ?? '';
    // The test runner ends the process itself when it is told to stop (time limit, cancelled build).
    if (caller.includes('node:internal/')) return realExit.call(process, code);
    const where = caller.replace(/^at /, '').replace(/file:\/\/[^)]*?(?=:\d+:\d+)/, (url) => fileURLToPath(url));
    exitCalls.push(where);
    write(`${file}.exit`, JSON.stringify({ file: process.argv[1] ?? '', where }));
    throw new Error(
      `process.exit(${code ?? ''}) was called while the tests were running (${where}). It would end the test process and `
        + 'silently drop every test that has not run yet. Return, throw, or set process.exitCode instead.',
    );
  });
  syncBuiltinESMExports(); // for `import { exit } from 'node:process'`

  process.on('beforeExit', () => {
    ranDry = true;
  });
  process.on('exit', () => {
    if (ranDry && exitCalls.length === 0) write(`${file}.finished`, '');
  });
}
