// @ts-check
/**
 * The working copy of a step. A step is built in a copy of the project, and only what passed every check is moved back.
 * So a step that fails cannot leave a trace in the project, and nothing has to be undone.
 *
 * Folders below `<data>/work/`:
 *   <run>/s<number>.<attempt>/        the copy; beside it `….record`, what the tests saw the routes answer, `….tmp`, the
 *                                     temporary folder of its tests, and `….outside.json`, see outside.js
 *   last-failed/<project>/            the last attempt that was not kept, for the person to read
 *   kept/<project>/                   what is remembered from step to step: texts of locked tests, the last record,
 *                                     and the verdicts about special cases
 *   put-back/<run>.s<number>.<attempt>/   files as they were found in the project before AutoForge put them back
 */
import fs from 'node:fs';
import path from 'node:path';
import { ForgeError } from '../../core/errors.js';
import { removeDir, renameWithRetry, resolveInside, writeFileAtomic } from '../../core/fsx.js';
import { PRIVATE_DIR } from '../../core/paths.js';
import { commitChanges } from '../checkpoints.js';
import { listProjectFiles } from '../projects.js';
import { digestOf, readBytes } from './locks.js';

/** @typedef {import('../../types.js').Paths} Paths */
/** @typedef {Record<string, string>} Digests project-relative path → digest of the content */

/** Folders in `work` that belong to no run. */
export const SHARED_FOLDERS = Object.freeze(['kept', 'last-failed', 'put-back']);

/** What is left of a run that is over stays this long: until then a failed or cancelled run can go on where it was. */
export const KEEP_COPIES_MS = 7 * 24 * 60 * 60 * 1000;

const LEFTOVER = /^(?:\.ds_store|thumbs\.db|desktop\.ini|.*\.sw[po]|.*~|\.#.*|#.*#|.*\.log)$/;

/**
 * What operating systems, editors and running programs leave in a folder: nobody wrote it for the project. It counts as no
 * change of the project, is not copied with it and never deleted from it.
 * @param {string} rel project-relative path of a file @returns {boolean}
 */
export const isLeftover = (rel) => LEFTOVER.test(path.posix.basename(rel).toLowerCase());

/** @param {string} dir @returns {Promise<string[]>} the files of the project, without leftovers */
const filesOf = async (dir) => (await listProjectFiles(dir)).filter((file) => !isLeftover(file));

/** @param {Pick<Paths, 'home'>} paths @returns {string} */
export const workDir = (paths) => path.join(paths.home, 'work');

/**
 * @param {Pick<Paths, 'home'>} paths @param {string} runId @param {string} name such as "s3.1"
 * @returns {{ dir: string, record: string, tmp: string, outside: string }}
 */
export function copyPlace(paths, runId, name) {
  const dir = path.join(workDir(paths), runId, name);
  return { dir, record: `${dir}.record`, tmp: `${dir}.tmp`, outside: `${dir}.outside.json` };
}

/** @param {Pick<Paths, 'home'>} paths @param {string} slug @returns {string} */
export const lastFailedDir = (paths, slug) => path.join(workDir(paths), 'last-failed', slug);

/** @param {Pick<Paths, 'home'>} paths @param {string} slug */
export function memoryPlace(paths, slug) {
  const dir = path.join(workDir(paths), 'kept', slug);
  return { dir, locks: path.join(dir, 'tests'), record: path.join(dir, 'record'), judged: path.join(dir, 'judged.json') };
}

/** @param {string} dir */
function makePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
}

/** The files of a project with their digests. @param {string} dir @returns {Promise<Digests>} */
export async function digestTree(dir) {
  /** @type {Digests} */
  const digests = {};
  for (const file of await filesOf(dir)) {
    const content = readBytes(path.join(dir, file));
    if (content) digests[file] = digestOf(content);
  }
  return digests;
}

/**
 * Copy the files of a project (not its data, its history or its settings) into an empty folder.
 * @param {string} projectDir @param {string} copyDir
 * @returns {Promise<Digests>} of what was copied
 */
export async function openCopy(projectDir, copyDir) {
  if (!fs.existsSync(projectDir)) {
    throw new ForgeError(`The folder of the project is gone: ${projectDir} . Put it back, then try again.`, { code: 'E_PROJECT_GONE' });
  }
  await removeDir(copyDir);
  makePrivateDir(copyDir);
  /** @type {Digests} */
  const digests = {};
  for (const file of await filesOf(projectDir)) {
    const content = fs.readFileSync(path.join(projectDir, file));
    const target = resolveInside(copyDir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { mode: fs.statSync(path.join(projectDir, file)).mode });
    digests[file] = digestOf(content); // of the same bytes, so that no change in between goes unnoticed
  }
  return digests;
}

/** @param {Digests} before @param {Digests} after */
export function compareTrees(before, after) {
  return {
    added: Object.keys(after).filter((file) => !Object.hasOwn(before, file)).sort(),
    changed: Object.keys(after).filter((file) => Object.hasOwn(before, file) && before[file] !== after[file]).sort(),
    removed: Object.keys(before).filter((file) => !Object.hasOwn(after, file)).sort(),
  };
}

/**
 * @typedef {{ added: string[], changed: string[], removed: string[], commit: string | null, problem: string }} Promotion
 *   `problem`: why nothing was moved; '' when the step is in the project
 */

/**
 * Move an accepted working copy into the project. It can be repeated: a file that is already in place counts as done.
 * @param {{ projectDir: string, copyDir: string, opened: Digests, accepted: Digests, message: string, signal?: AbortSignal }} step
 *   `opened`: the project when it was copied; `accepted`: the copy when it had passed every check
 * @returns {Promise<Promotion>}
 */
export async function promote({ projectDir, copyDir, message, signal, ...digests }) {
  // A run that was begun by an earlier version may have counted leftovers: they are never moved or deleted.
  const [opened, accepted] = [digests.opened, digests.accepted].map((all) => Object.fromEntries(Object.entries(all).filter(([file]) => !isLeftover(file))));
  const { added, changed, removed } = compareTrees(opened, accepted);
  const refuse = (/** @type {string} */ problem) => ({ added: [], changed: [], removed: [], commit: null, problem });
  const now = await digestTree(projectDir);
  // Neither as it was copied nor as the step leaves it: somebody else has written it meanwhile.
  const foreign = [...new Set([...Object.keys(now), ...Object.keys(opened)])].sort()
    .filter((file) => now[file] !== opened[file] && now[file] !== accepted[file]);
  if (foreign.length > 0) {
    return refuse(`While this step was built, somebody changed ${listed(foreign)} in the project's folder. Nothing was overwritten, and the `
      + 'step was not added. Try it again: it then starts from the project as it is now.');
  }
  const copies = [...added, ...changed].filter((file) => now[file] !== accepted[file]);
  const contents = new Map(copies.map((file) => [file, readBytes(path.join(copyDir, file))]));
  const damaged = copies.filter((file) => { const content = contents.get(file); return !content || digestOf(content) !== accepted[file]; });
  if (damaged.length > 0) {
    return refuse(`The working copy of this step is no longer what was checked (${listed(damaged)}), so it was not moved into the project.`);
  }
  for (const [file, content] of contents) await writeFileAtomic(resolveInside(projectDir, file), /** @type {Buffer} */ (content));
  for (const file of removed) fs.rmSync(resolveInside(projectDir, file), { force: true });

  const after = compareTrees(accepted, await digestTree(projectDir));
  const different = [...after.added, ...after.changed, ...after.removed];
  if (different.length > 0) {
    throw new ForgeError(`The step could not be moved into the project completely: ${listed(different)} ${different.length === 1 ? 'differs' : 'differ'} `
      + 'from what was checked. Check that the project folder can be written to and that nobody is working in it, then retry.', { code: 'E_PROMOTE' });
  }
  return { added, changed, removed, commit: await commitChanges(projectDir, message, signal), problem: '' };
}

/** @param {string[]} files */
const listed = (files) => files.slice(0, 5).join(', ') + (files.length > 5 ? ` and ${files.length - 5} more` : '');

/**
 * Keep the copy of an attempt that failed, in the place of the one before. It can be repeated.
 * @param {string} copyDir @param {string} failedDir
 */
export async function keepFailed(copyDir, failedDir) {
  if (!fs.existsSync(copyDir)) return; // it was moved before the run was interrupted
  await removeDir(path.join(copyDir, '.git')); // the history of the attempt, not of the project
  await removeDir(failedDir);
  makePrivateDir(path.dirname(failedDir));
  await renameWithRetry(copyDir, failedDir);
}

/**
 * Remove a copy, what lies beside it, and the folder of the run when nothing else is in it.
 * @param {{ dir: string, record: string }} place
 */
export async function removeCopy({ dir, record }) {
  for (const one of [dir, record, `${dir}.tmp`, `${dir}.outside.json`]) await removeDir(one);
  try {
    fs.rmdirSync(path.dirname(dir));
  } catch {
    // Another copy of this run is still there, or the folder is gone already.
  }
}

/**
 * Remove what runs have left behind that will not go on: one that fails or is cancelled in the middle of a step cannot do
 * it itself.
 * @param {Pick<Paths, 'home'>} paths @param {string} runId the run that asks
 * @param {(runId: string) => number | 'gone' | 'over' | 'open'} stateOf when the run ended, or "gone" when it does not exist any
 *   more. Everything else stays, also a run that is over when nobody says since when.
 * @param {number} [now]
 */
export async function removeOldCopies(paths, runId, stateOf, now = Date.now()) {
  const root = workDir(paths);
  const isOld = (/** @type {number} */ since) => now - since > KEEP_COPIES_MS;
  const names = (/** @type {string} */ dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
  for (const name of names(root)) {
    if (SHARED_FOLDERS.includes(name) || name === runId) continue;
    const state = stateOf(name);
    if (state === 'gone' || (typeof state === 'number' && isOld(state))) await removeDir(path.join(root, name));
  }
  for (const name of names(path.join(root, 'put-back'))) {
    const dir = path.join(root, 'put-back', name);
    if (isOld(fs.statSync(dir).mtimeMs)) await removeDir(dir);
  }
}

/** Put a folder in the place of another. @param {string} from @param {string} to */
export async function replaceDir(from, to) {
  if (!fs.existsSync(from)) return;
  await removeDir(to);
  makePrivateDir(path.dirname(to));
  fs.cpSync(from, to, { recursive: true });
}
