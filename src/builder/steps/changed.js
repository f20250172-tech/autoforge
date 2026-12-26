// @ts-check
/**
 * What a step may not do to a file of an earlier step that it changes: take away something that others use, or edit SQL
 * that has already run on the owner's database. The checks start with an empty database, so only this gate can see that
 * the software would refuse to open the one that is in use.
 */
import { exportSurface } from '../../agent/protocol.js';
import { runCommand } from '../../core/proc.js';
import { safeJsonParse } from '../../core/util.js';
import { readProjectFile } from '../generate.js';

/** @param {string} source @returns {string[]} the names that a module exports */
export function exportedNames(source) {
  return exportSurface(source).flatMap((signature) => {
    const list = /^export\s*\{([^}]*)\}/.exec(signature)?.[1];
    if (list !== undefined) return list.split(',').map((part) => part.trim().split(/\s+as\s+/).at(-1) ?? '').filter(Boolean);
    if (/^export\s+default\b/.test(signature)) return ['default'];
    return /^export\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s*([\w$]+)/.exec(signature)?.slice(1) ?? [];
  });
}

const PRINT = (/** @type {string} */ file) => `import(${JSON.stringify(`./${file}`)}).then(({ feature }) => {
  console.log('@@SQL@@' + JSON.stringify(feature?.migrations ?? [])); process.exit(0); }, () => process.exit(1));`;

/** @param {string} dir @param {string} file @param {AbortSignal} [signal] @returns {Promise<string[] | null>} null when it cannot be loaded */
async function migrationsOf(dir, file, signal) {
  const res = await runCommand({
    cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', PRINT(file)], cwd: dir, timeoutMs: 10_000, signal,
  });
  const list = safeJsonParse(/@@SQL@@(.*)/.exec(res.stdout)?.[1] ?? '', /** @type {unknown} */ (null));
  return Array.isArray(list) ? list.map(String) : null;
}

/**
 * @param {{ projectDir: string, step?: { projectDir: string }, signal?: AbortSignal }} env @param {string} file @param {string} content its new version, already on disk
 * @returns {Promise<string[]>} sentences for the model; empty for a file that the step brings
 */
export async function changedFileProblems(env, file, content) {
  const before = env.step ? readProjectFile(env.step.projectDir, file) : null;
  if (!env.step || before === null || !/\.m?js$/.test(file)) return [];
  /** @type {string[]} */
  const problems = [];
  const names = new Set(exportedNames(content));
  const lost = exportedNames(before).filter((name) => !names.has(name));
  if (lost.length > 0) problems.push(`the file no longer exports ${lost.join(', ')}, which other files use: keep every export under its name`);
  if (file.startsWith('src/features/')) {
    const [old, now] = [await migrationsOf(env.step.projectDir, file, env.signal), await migrationsOf(env.projectDir, file, env.signal)];
    // A module that cannot be loaded has its own message.
    const edited = old && now ? old.findIndex((sql, i) => now[i] !== sql) : -1;
    if (edited !== -1) {
      problems.push(`the SQL text number ${edited + 1} in "migrations" was changed or removed. It has already run on the database in use, which could then not be `
        + 'opened any more: put back every text of the list exactly as it was, and add what is new as another text at the end');
    }
  }
  return problems;
}
