// @ts-check
/**
 * Moving a finished step into the project so that an interruption at any point leaves nothing half done.
 *
 * Before the first file is moved, the previous content of every file that will change is kept in AutoForge's own folder
 * (`work/kept/<project>/before/`), and the caller stores what is about to happen in the database. Whoever comes next
 * finishes the move (`finishPromotion`), or puts the project back when that is not possible any more. A file that a
 * person has changed meanwhile is never overwritten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ForgeError, errorMessage, rethrowIfControl } from '../../core/errors.js';
import { removeDir, resolveInside, writeFileAtomic } from '../../core/fsx.js';
import { digestOf, readBytes, storeLocks } from './locks.js';
import { compareTrees, copyPlace, digestTree, memoryPlace, promote, replaceDir } from './workcopy.js';

/** @typedef {import('../../types.js').PendingStep} PendingStep */
/** @typedef {import('./workcopy.js').Digests} Digests */
/** @typedef {{ dir: string, slug: string }} Place of a project */

/** Where the state before the step is kept until the step is settled. @param {{ home: string }} paths @param {string} slug */
const beforeDir = (paths, slug) => path.join(memoryPlace(paths, slug).dir, 'before');

/**
 * Keep what a promotion will change or remove. It can be repeated: what is kept already is not replaced by a file that
 * has been moved in since.
 * @param {{ home: string }} paths @param {Place} project @param {Pick<PendingStep, 'opened' | 'accepted'>} step
 */
export async function keepBefore(paths, project, { opened, accepted }) {
  const before = beforeDir(paths, project.slug);
  const { changed, removed } = compareTrees(opened, accepted);
  for (const file of [...changed, ...removed]) {
    const target = resolveInside(before, file);
    const kept = readBytes(target);
    if (kept && digestOf(kept) === opened[file]) continue;
    const now = readBytes(path.join(project.dir, file));
    // Otherwise somebody has changed it meanwhile; then the promotion refuses to touch it.
    if (now && digestOf(now) === opened[file]) await writeFileAtomic(target, now);
  }
}

/**
 * Undo what a promotion has moved so far. Only files that are exactly what the step put there are touched.
 * @param {{ home: string }} paths @param {Place} project @param {Pick<PendingStep, 'opened' | 'accepted'>} step
 * @returns {Promise<string[]>} files of the step that somebody has changed since; they stay as they are
 * @throws {ForgeError} when a file cannot be put back
 */
export async function putBack(paths, project, { opened, accepted }) {
  const before = beforeDir(paths, project.slug);
  const now = await digestTree(project.dir);
  const { added, changed, removed } = compareTrees(opened, accepted);
  const own = [...added, ...changed].filter((file) => now[file] === accepted[file]);
  const foreign = [...added, ...changed].filter((file) => now[file] !== undefined && now[file] !== opened[file] && now[file] !== accepted[file]);
  /** @type {string[]} */
  const lost = [];
  for (const file of [...own, ...removed.filter((name) => now[name] === undefined)]) {
    try {
      if (!Object.hasOwn(opened, file)) {
        fs.rmSync(resolveInside(project.dir, file), { force: true });
        continue;
      }
      const text = readBytes(resolveInside(before, file));
      if (text && digestOf(text) === opened[file]) await writeFileAtomic(resolveInside(project.dir, file), text);
      else lost.push(file);
    } catch (err) {
      rethrowIfControl(err);
      lost.push(`${file} (${errorMessage(err)})`);
    }
  }
  if (lost.length > 0) {
    throw new ForgeError(`A step was interrupted while it was moved into the project, and these files could not be put back: ${lost.slice(0, 5).join(', ')}. `
      + `Check that ${project.dir} can be written to, then try again.`, { code: 'E_PROMOTE' });
  }
  return foreign;
}

/** The promotion is settled: the state before it is needed no more. @param {{ home: string }} paths @param {string} slug */
export const forgetBefore = (paths, slug) => removeDir(beforeDir(paths, slug));

/**
 * What later steps know from this one: the texts of its locked tests, what the routes answered, judged special cases.
 * @param {{ home: string }} paths @param {Place} project
 * @param {{ record: string, locks: Record<string, string>, judged: Record<string, unknown> }} step `record`: folder
 */
export async function remember(paths, project, { record, locks, judged }) {
  const memory = memoryPlace(paths, project.slug);
  storeLocks(memory.locks, project.dir, locks);
  await replaceDir(record, memory.record);
  await writeFileAtomic(memory.judged, `${JSON.stringify(judged)}\n`);
}

/**
 * End a promotion that was interrupted: complete it from what is there, or put the project back.
 * @param {{ home: string }} paths @param {Place} project @param {PendingStep} pending
 * @returns {Promise<{ kept: boolean, commit: string | null, foreign: string[] }>} `foreign`: see `putBack`
 */
export async function finishPromotion(paths, project, pending) {
  const { opened, accepted, record, judged } = pending;
  const place = copyPlace(paths, pending.run, pending.name);
  try {
    // What is in place already needs no copy, so this also recognises a promotion that lacks only the entry about it.
    const moved = await promote({ projectDir: project.dir, copyDir: place.dir, opened, accepted, message: `${record.id} ${record.title}` });
    if (!moved.problem) {
      await remember(paths, project, { record: place.record, locks: record.locks ?? {}, judged });
      return { kept: true, commit: moved.commit, foreign: [] };
    }
  } catch (err) {
    rethrowIfControl(err); // everything else, such as a file that cannot be written: back to the state before
  }
  return { kept: false, commit: null, foreign: await putBack(paths, project, pending) };
}
