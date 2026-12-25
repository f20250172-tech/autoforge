// @ts-check
/** Temporary directories for tests. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Directories made by this process: the only ones `removeTempDir` will ever delete. */
const created = new Set();

/**
 * Create a fresh temp directory. The real path is returned (on macOS the temp dir is a symlink, on Windows it can
 * be an 8.3 short name) so tests can compare paths literally.
 * @param {string} [prefix]
 * @returns {string} absolute path
 */
export function makeTempDir(prefix = 'forge-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  created.add(dir);
  return dir;
}

/**
 * Delete a directory made by `makeTempDir`; doing so twice is fine. Any other path is refused, so a wrong variable
 * in a test can never delete real files.
 * @param {string} dir
 * @returns {void}
 */
export function removeTempDir(dir) {
  if (!created.has(dir)) throw new Error(`removeTempDir: ${dir} was not created by makeTempDir`);
  // Retries: Windows keeps files locked for a moment after a handle or child process closes.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

/**
 * Create a temp directory that is deleted when test `t` ends. `t.after` hooks run in registration order, so close
 * databases and processes that use the directory in the test body, not in a hook registered later.
 * @param {{ after(fn: () => void): void }} t the node:test context
 * @param {string} [prefix]
 * @returns {string} absolute path
 */
export function useTempDir(t, prefix) {
  const dir = makeTempDir(prefix);
  t.after(() => removeTempDir(dir));
  return dir;
}
