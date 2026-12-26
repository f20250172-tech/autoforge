// @ts-check
/**
 * Locked tests: the tests of finished steps. No model may change them, and code of the project that overwrites one
 * must not get away with it. What was locked is known by its digest; the text itself is kept outside the project, in
 * AutoForge's own folder, because everything inside the project can be changed by the project.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../../core/fsx.js';
import { sha256 } from '../../core/util.js';

/** @typedef {import('./attempt.js').StepContext} StepContext */

/** The digest of a locked test, the same as for foundation files. @param {string | Uint8Array} text @returns {string} */
export function digestOf(text) {
  return sha256(/** @type {Buffer} */ (text));
}

/** @param {string} file absolute @returns {Buffer | null} null when there is no readable file */
export function readBytes(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/** @param {string} root @param {string} rel @returns {Buffer | null} null as well when the path leaves the folder */
function readInside(root, rel) {
  try {
    return readBytes(resolveInside(root, rel));
  } catch {
    return null;
  }
}

/** @param {string} file @returns {string} */
const lockName = (file) => path.basename(file).replace(/[^\w.-]/g, '_');

/**
 * Keep the texts of locked tests, so that they can be put back whatever happens to the project's folder.
 * @param {string} store folder @param {string} projectDir @param {Record<string, string>} locks
 */
export function storeLocks(store, projectDir, locks) {
  fs.mkdirSync(store, { recursive: true });
  for (const [file, digest] of Object.entries(locks)) {
    const text = readInside(projectDir, file);
    if (text && digestOf(text) === digest) fs.writeFileSync(path.join(store, `${digest.slice(0, 16)}-${lockName(file)}`), text);
  }
}

/**
 * Put every locked test in `env.projectDir` back to its locked content.
 * @param {{ projectDir: string, step?: Pick<StepContext, 'locks' | 'projectDir' | 'lockStore'> }} env
 * @returns {{ restored: string[], lost: string[] }} `lost`: still not what was locked, because the text is nowhere to
 *   be found or the file cannot be written
 */
export function restoreLocks({ projectDir, step }) {
  /** @type {string[]} */
  const restored = [];
  /** @type {string[]} */
  const lost = [];
  for (const [file, digest] of Object.entries(step?.locks ?? {})) {
    const isRight = (/** @type {Buffer | null} */ text) => text !== null && digestOf(text) === digest;
    if (isRight(readInside(projectDir, file))) continue;
    const kept = step?.lockStore ? readBytes(path.join(step.lockStore, `${digest.slice(0, 16)}-${lockName(file)}`)) : null;
    const text = isRight(kept) ? kept : readInside(step?.projectDir ?? projectDir, file);
    if (text === null || !isRight(text)) {
      lost.push(file);
      continue;
    }
    try {
      // Only the folder is resolved: a link in the place of the file itself is replaced and not followed.
      const target = path.join(resolveInside(projectDir, path.posix.dirname(file)), path.posix.basename(file));
      const now = fs.lstatSync(target, { throwIfNoEntry: false });
      if (now && !now.isFile()) fs.rmSync(target, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
      restored.push(file);
    } catch {
      lost.push(file);
    }
  }
  return { restored, lost };
}
