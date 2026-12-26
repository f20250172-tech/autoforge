// @ts-check
/**
 * Going back to an earlier state of a project that is being repaired.
 *
 * A safe point is taken before files are rewritten and stored with the run, so it is still known after a pause, an
 * exhausted quota or a restart. It holds a git commit (when git is available) and the previous contents of the files
 * about to be rewritten, so undoing a change never depends on git.
 */
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage, rethrowIfControl } from '../core/errors.js';
import { resolveInside } from '../core/fsx.js';
import { runCommand, which } from '../core/proc.js';

/** @typedef {{ commit: string | null, files: Record<string, string | null> }} SafePoint `null` = file did not exist */

/**
 * Settings of the person's own git must not stop or change a checkpoint: no hooks, no signing, no converted line ends.
 * @param {string} projectDir
 */
function gitOptions(projectDir) {
  const options = {
    'user.name': 'AutoForge', 'user.email': 'autoforge@localhost', 'commit.gpgsign': 'false',
    'core.hooksPath': noHooksDir(projectDir), 'core.autocrlf': 'false', 'core.safecrlf': 'false',
  };
  return Object.entries(options).flatMap(([name, value]) => ['-c', `${name}=${value}`]);
}

/** An empty folder of the project's own repository. @param {string} projectDir */
function noHooksDir(projectDir) {
  return path.join(projectDir, '.git', 'forge-no-hooks');
}

/**
 * @param {string} projectDir
 * @param {string[]} args
 * @param {AbortSignal} [signal]
 */
async function git(projectDir, args, signal) {
  return runCommand({ cmd: 'git', args: [...gitOptions(projectDir), ...args], cwd: projectDir, timeoutMs: 60_000, signal });
}

/**
 * Commit the current project state.
 * @param {string} projectDir @param {string} message @param {AbortSignal} [signal]
 * @returns {Promise<string | null>} the commit id, or null when git is missing or did not take the commit
 */
export async function checkpoint(projectDir, message, signal) {
  if (!which('git')) return null;
  const inside = await git(projectDir, ['rev-parse', '--show-toplevel'], signal);
  const top = inside.code === 0 ? path.resolve(inside.stdout.trim()) : '';
  if (top !== path.resolve(projectDir)) {
    const init = await git(projectDir, ['init', '-q', '-b', 'main'], signal);
    if (init.code !== 0) return null;
  }
  try {
    fs.mkdirSync(noHooksDir(projectDir), { recursive: true });
  } catch {
    return null; // the project folder cannot be written to
  }
  const add = await git(projectDir, ['add', '-A'], signal);
  if (add.code !== 0) return null; // a commit without the current files would be a false safe point
  const commit = await git(projectDir, ['commit', '-q', '--no-verify', '--allow-empty', '-m', message], signal);
  if (commit.code !== 0) return null;
  const head = await git(projectDir, ['rev-parse', 'HEAD'], signal);
  return head.code === 0 ? head.stdout.trim() : null;
}

/**
 * Commit what has changed in a project that has a history of its own. Without one, none is begun: the person may have
 * taken it out. It can be repeated: when nothing is left to commit, the last commit is the answer.
 * @param {string} projectDir @param {string} message @param {AbortSignal} [signal]
 * @returns {Promise<string | null>} the commit id; null when there is no history or git did not take the commit
 */
export async function commitChanges(projectDir, message, signal) {
  if (!fs.existsSync(path.join(projectDir, '.git')) || !which('git')) return null;
  const status = await git(projectDir, ['status', '--porcelain'], signal);
  if (status.code !== 0) return null;
  if (status.stdout.trim() !== '') return checkpoint(projectDir, message, signal);
  const head = await git(projectDir, ['rev-parse', 'HEAD'], signal);
  return head.code === 0 ? head.stdout.trim() : null;
}

/**
 * Restore the project to a commit (tracked files reset, untracked files removed).
 * @param {string} projectDir @param {string | null} commit @param {AbortSignal} [signal]
 * @returns {Promise<boolean>}
 */
export async function restoreCheckpoint(projectDir, commit, signal) {
  if (!commit || !which('git')) return false;
  const reset = await git(projectDir, ['reset', '-q', '--hard', commit], signal);
  if (reset.code !== 0) return false;
  const clean = await git(projectDir, ['clean', '-fdq'], signal);
  return clean.code === 0;
}

/**
 * Remember the state of the project before `paths` are rewritten.
 * @param {string} projectDir
 * @param {string[]} paths project-relative files that are about to change
 * @param {string} message
 * @param {AbortSignal} [signal]
 * @returns {Promise<SafePoint>}
 */
export async function takeSafePoint(projectDir, paths, message, signal) {
  /** @type {SafePoint['files']} */
  const files = {};
  for (const rel of paths) files[rel] = readOrNull(resolveInside(projectDir, rel));
  return { commit: await checkpoint(projectDir, message, signal), files };
}

/**
 * Go back to a safe point.
 * @param {string} projectDir
 * @param {SafePoint} point
 * @param {AbortSignal} [signal]
 * @returns {Promise<string | null>} null when the previous state is back, otherwise what went wrong
 */
export async function returnToSafePoint(projectDir, point, signal) {
  // Best effort: also removes files that a test run left behind. What was rewritten is restored below in any case.
  if (point.commit) await restoreCheckpoint(projectDir, point.commit, signal);
  /** @type {string[]} */
  const failed = [];
  for (const [rel, content] of Object.entries(point.files)) {
    try {
      const file = resolveInside(projectDir, rel);
      if (readOrNull(file) === content) continue;
      if (content === null) {
        fs.rmSync(file, { force: true });
      } else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content, 'utf8');
      }
    } catch (err) {
      rethrowIfControl(err);
      failed.push(`${rel} (${errorMessage(err)})`);
    }
  }
  return failed.length === 0 ? null : `The previous version of ${failed.join(', ')} could not be restored.`;
}

/** @param {string} file @returns {string | null} null when it does not exist */
function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
}
