// @ts-check
/**
 * The files that a starter brought into a project. They are tested, later builds rely on them, and no model may change
 * them: generation refuses their paths, and the final check compares each one with what was written at the start.
 *
 * The comparison is with digests stored in the run and not with the starter itself, so that an update of AutoForge in
 * the middle of a build does not make the project look manipulated. Before every check changed files are put back from
 * the starter, as far as it still holds the same content: damage that a test did once must not last after that test has
 * been corrected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../core/fsx.js';
import { sha256 } from '../core/util.js';

/** @typedef {Record<string, string>} Foundation project-relative path → digest of the content */
/**
 * @typedef {object} HasFoundation
 * @property {string} projectDir
 * @property {Foundation} [foundation]
 * @property {Record<string, string>} [originals] path → content, to put a changed file back
 */

/** The only file of a foundation that holds text of the project (its name and summary). */
export const FILLED_IN_FILE = 'package.json';

/** @param {Record<string, string>} files path → content @returns {Foundation} */
export function digestsOf(files) {
  return Object.fromEntries(Object.entries(files).map(([file, content]) => [file, sha256(content)]));
}

/**
 * @param {Pick<HasFoundation, 'foundation'>} env @param {string} file
 * @returns {boolean} also for another spelling: on Windows and macOS `SRC/App.js` and `src/app.js` are one file
 */
export function isFoundationFile({ foundation }, file) {
  if (!foundation) return false;
  if (Object.hasOwn(foundation, file)) return true;
  // `lib//service.js`, `lib/./service.js` and `lib\\service.js` are the same file on disk.
  const wanted = path.posix.normalize(file.replaceAll('\\', '/')).replace(/\/+$/, '').toLowerCase();
  return Object.keys(foundation).some((known) => known.toLowerCase() === wanted);
}

/** @param {HasFoundation} env @returns {string[]} the files that are not what the starter brought, or are gone */
export function changedFoundationFiles({ projectDir, foundation = {} }) {
  return Object.entries(foundation).filter(([file, digest]) => {
    try {
      return sha256(fs.readFileSync(resolveInside(projectDir, file))) !== digest;
    } catch {
      return true; // deleted, or replaced by something that is no readable file of the project
    }
  }).map(([file]) => file);
}

/**
 * Put changed files of the foundation back.
 * @param {HasFoundation} env
 * @returns {{ restored: string[], lost: string[] }} `lost`: still changed, because the original is not known or the
 *   file cannot be written
 */
export function restoreFoundation(env) {
  const changed = changedFoundationFiles(env);
  for (const file of changed) {
    const original = env.originals?.[file];
    if (original === undefined || sha256(original) !== env.foundation?.[file]) continue;
    try {
      // Only the folder is resolved: a link in the place of the file itself is replaced and not followed.
      const folder = path.posix.dirname(file);
      const target = path.join(folder === '.' ? env.projectDir : resolveInside(env.projectDir, folder), path.posix.basename(file));
      const now = fs.lstatSync(target, { throwIfNoEntry: false });
      if (now && !now.isFile()) fs.rmSync(target, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, original, 'utf8');
    } catch {
      continue; // it stays in the list of those that are still changed
    }
  }
  const lost = changed.length === 0 ? [] : changedFoundationFiles(env);
  return { restored: changed.filter((file) => !lost.includes(file)), lost };
}

/**
 * What a model has to know when a failure points into the foundation: it cannot be repaired there.
 * @param {Pick<HasFoundation, 'foundation'>} env @param {string} failure
 * @returns {string} '' when the failure names no such file
 */
export function foundationNote({ foundation }, failure) {
  const text = failure.replaceAll('\\', '/'); // stack traces on Windows
  const named = Object.keys(foundation ?? {}).filter((file) => names(text, file)).slice(0, 5);
  if (named.length === 0) return '';
  return `${named.join(', ')}: fixed foundation code of this project. It is tested and nobody may change it. `
    + "The cause is in the project's own files, for example in what they pass to it.";
}

/** Whether the whole path is there, not the end of another. @param {string} text @param {string} file */
function names(text, file) {
  for (let at = text.indexOf(file); at !== -1; at = text.indexOf(file, at + 1)) {
    if (!/[\w.-]/.test(text[at - 1] ?? ' ') && !/[\w-]/.test(text[at + file.length] ?? ' ')) return true;
  }
  return false;
}
