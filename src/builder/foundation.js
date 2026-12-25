// @ts-check
/**
 * The files that a starter brought into a project. They are tested, later builds rely on them, and no model may change
 * them: generation refuses their paths, and the final check compares each one with what was written at the start.
 *
 * The comparison is with digests stored in the run and not with the starter itself, so that an update of AutoForge in
 * the middle of a build does not make the project look manipulated.
 */
import fs from 'node:fs';
import { resolveInside } from '../core/fsx.js';
import { sha256 } from '../core/util.js';

/** @typedef {Record<string, string>} Foundation project-relative path → digest of the content */
/** @typedef {{ projectDir: string, foundation?: Foundation }} HasFoundation */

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
  const wanted = file.toLowerCase();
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
