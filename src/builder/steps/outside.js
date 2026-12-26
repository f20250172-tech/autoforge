// @ts-check
/**
 * Whether code of a step wrote outside its working copy. The tests and the software of a step run with the rights of the
 * person, so nothing stops them; but it is measured, the person is told, and what can be put back is put back.
 *
 * Watched are the real project with everything in it, what AutoForge remembers about the project, and the names in the
 * folder of the working copies. They are compared before and after every child process that runs code. What changes while
 * none runs was written by somebody else: the person, or their own software that is in use meanwhile. A file that somebody
 * else is seen to write says nothing about the step any more.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ForgeError } from '../../core/errors.js';
import { removeDir } from '../../core/fsx.js';
import { PRIVATE_DIR } from '../../core/paths.js';
import { runCommand, which } from '../../core/proc.js';
import { isPlainObject, safeJsonParse } from '../../core/util.js';
import { readBytes } from './locks.js';
import { SHARED_FOLDERS, copyPlace, isLeftover, memoryPlace, workDir } from './workcopy.js';

/**
 * @typedef {Map<string, { stamp: string, digest: string }>} Tree path below the folder → what it is
 * @typedef {{ file: string, how: 'changed' | 'added' | 'deleted' }} Change
 * @typedef {{ project: Change[], memory: Change[], work: Change[] }} Written
 */

/** Of the history of a project, what decides about it. An editor that is open writes the rest all the time. */
const HISTORY = /^\.git\/(?:HEAD|config|packed-refs|refs|refs\/heads(?:\/.*)?|hooks(?:\/.*)?)$/;
/** The content of a larger file is not read; its size and times stand for it. */
const LARGE_BYTES = 64 * 1024 * 1024;

/** @param {string} file @param {fs.BigIntStats} stat @param {string} stamp @returns {string} */
function digestOfEntry(file, stat, stamp) {
  if (stat.isSymbolicLink()) return `link ${fs.readlinkSync(file)}`;
  if (!stat.isFile() || stat.size > LARGE_BYTES) return stamp;
  const content = readBytes(file);
  return content ? createHash('sha256').update(content).digest('hex') : stamp;
}

/**
 * Everything below a folder, without following links. A file is read again only when its size or its times have changed.
 * @param {string} root @param {Tree} [before] @returns {Tree} empty when there is no such folder
 */
export function readTree(root, before) {
  /** @type {Tree} */
  const tree = new Map();
  /** @param {string} prefix */
  const walk = (prefix) => {
    /** @type {fs.Dirent[]} */
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, prefix), { withFileTypes: true });
    } catch {
      return; // gone, or not readable for anybody: then nothing in it can be compared
    }
    for (const entry of entries) {
      const rel = prefix + entry.name;
      if (rel.startsWith('.git/') && !HISTORY.test(rel)) continue;
      if (entry.isDirectory()) {
        walk(`${rel}/`);
        continue;
      }
      if (isLeftover(rel)) continue;
      const file = path.join(root, rel);
      try {
        const stat = fs.lstatSync(file, { bigint: true });
        const stamp = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(' ');
        const known = before?.get(rel);
        tree.set(rel, known?.stamp === stamp ? known : { stamp, digest: digestOfEntry(file, stat, stamp) });
      } catch {
        // It was deleted a moment ago.
      }
    }
  };
  walk('');
  return tree;
}

/** @param {Tree} before @param {Tree} after @returns {Change[]} */
function changesBetween(before, after) {
  /** @type {Change[]} */
  const changes = [];
  for (const [file, { digest }] of before) {
    const now = after.get(file);
    if (now?.digest !== digest) changes.push({ file, how: now ? 'changed' : 'deleted' });
  }
  for (const file of after.keys()) if (!before.has(file)) changes.push({ file, how: 'added' });
  return changes.sort((a, b) => (a.file < b.file ? -1 : 1));
}

/** A database and the files that SQLite keeps beside it are written together. @param {string} file */
const written = (file) => file.replace(/-(?:wal|shm|journal)$/, '');

/** Commands that do not run code of the project. @param {{ cmd: string, args: string[] }} child */
const runsCode = ({ cmd, args }) => path.basename(cmd) !== 'git' && !args.includes('--check');

/** @param {string} projectDir @param {string[]} args */
const git = (projectDir, args) => runCommand({
  // Nothing that the history itself names as a program is started.
  cmd: 'git', args: ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false', '-c', `core.hooksPath=${path.join(projectDir, '.git', 'forge-no-hooks')}`, ...args],
  cwd: projectDir, timeoutMs: 60_000,
});

/** The last commit, when the project is exactly in that state. @param {string} projectDir @returns {Promise<string | null>} */
async function cleanCommit(projectDir) {
  if (!fs.existsSync(path.join(projectDir, '.git')) || !which('git')) return null;
  const status = await git(projectDir, ['status', '--porcelain', '-z', '--untracked-files=all']);
  if (status.code !== 0 || status.stdout.split('\0').some((line) => line !== '' && !isLeftover(line.slice(3)))) return null;
  const head = await git(projectDir, ['rev-parse', 'HEAD']);
  return head.code === 0 ? head.stdout.trim() : null;
}

/**
 * The sentence that an interrupted attempt has already come to. @param {{ outside: string }} place @returns {string} or ''
 */
export function writtenOutside({ outside }) {
  const stored = safeJsonParse(readBytes(outside)?.toString('utf8') ?? '', /** @type {unknown} */ (null));
  return isPlainObject(stored) && typeof stored.sentence === 'string' ? stored.sentence : '';
}

/**
 * Begin to watch. What is there now counts as right.
 * @param {import('../../types.js').RunContext} ctx @param {{ id: string, dir: string, slug: string }} project
 * @param {string} name of the attempt, such as "s3.1"
 */
export async function watchOutside(ctx, project, name) {
  const { paths, engine, processes } = ctx.services;
  const work = workDir(paths);
  const memoryDir = memoryPlace(paths, project.slug).dir;
  const commit = await cleanCommit(project.dir);
  const start = readTree(project.dir);
  const memory = readTree(memoryDir);
  /** The copy of the memory is held here, where no code of a step can reach it. @type {Map<string, Buffer>} */
  const texts = new Map([...memory.keys()].flatMap((file) => { const text = readBytes(path.join(memoryDir, file)); return text ? [[file, text]] : []; }));
  const namesInWork = () => (fs.existsSync(work) ? fs.readdirSync(work).filter((one) => !isLeftover(one)) : []);
  const names = new Set(namesInWork());
  const isRun = (/** @type {string} */ one) => {
    try {
      return Boolean(engine.getRun(one));
    } catch {
      return false;
    }
  };
  // The project's own server, started from the dashboard, writes into its data folder.
  const isInUse = () => processes?.status(project.id).running === true;

  let seen = start;
  let running = 0;
  let wasInUse = false;
  /** @type {Set<string>} */
  const byOthers = new Set();
  /** @type {Written | null} */
  let found = null;

  const look = () => {
    const now = readTree(project.dir, seen);
    const changes = changesBetween(seen, now);
    seen = now;
    return changes;
  };

  const onStart = (/** @type {{ cmd: string, args: string[] }} */ child) => {
    if (!runsCode(child)) return;
    if (found) throw new ForgeError('The attempt has ended: its code wrote outside the working copy.', { code: 'E_WROTE_OUTSIDE' });
    if (running === 0) {
      for (const { file } of look()) byOthers.add(written(file));
      wasInUse = isInUse();
    }
    running++;
  };

  const onEnd = (/** @type {{ cmd: string, args: string[] }} */ child) => {
    if (!runsCode(child)) return;
    running--;
    const others = wasInUse || isInUse();
    const inProject = look().filter(({ file }) => !byOthers.has(written(file)) && !(others && file.startsWith('data/')));
    const inMemory = changesBetween(memory, readTree(memoryDir, memory));
    const now = namesInWork();
    /** @type {Change[]} */
    const inWork = [
      // Another run may open its copy at any time, and only AutoForge knows the names of runs.
      ...now.filter((one) => !names.has(one) && !SHARED_FOLDERS.includes(one) && !isRun(one)).map((file) => /** @type {Change} */ ({ file, how: 'added' })),
      ...[...names].filter((one) => !now.includes(one) && (one === ctx.runId || SHARED_FOLDERS.includes(one))).map((file) => /** @type {Change} */ ({ file, how: 'deleted' })),
    ];
    if (inProject.length + inMemory.length + inWork.length === 0) return;
    found = { project: [...found?.project ?? [], ...inProject], memory: inMemory, work: inWork };
  };

  /** Put the memory back as it was. @returns {boolean} whether it is */
  const restoreMemory = () => {
    try {
      for (const { file, how } of changesBetween(memory, readTree(memoryDir, memory))) {
        const target = path.join(memoryDir, file);
        fs.rmSync(target, { recursive: true, force: true });
        const text = texts.get(file);
        if (how === 'added' || !text) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: PRIVATE_DIR });
        fs.writeFileSync(target, text);
      }
    } catch {
      // The comparison says whether it worked.
    }
    return changesBetween(memory, readTree(memoryDir)).length === 0;
  };

  /**
   * Put a file of the project back from its history. The version that was found is kept: a person may have written it.
   * @param {string} file @param {string} aside @returns {Promise<boolean>}
   */
  const restoreFile = async (file, aside) => {
    const right = start.get(file)?.digest;
    if (commit === null || right === undefined) return false;
    if ((await git(project.dir, ['cat-file', '-e', `${commit}:${file}`])).code !== 0) return false;
    const target = path.join(project.dir, file);
    if (fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(path.join(aside, file)), { recursive: true, mode: PRIVATE_DIR });
      fs.copyFileSync(target, path.join(aside, file));
    }
    await git(project.dir, ['--literal-pathspecs', 'checkout', '-q', commit, '--', file]);
    return readTree(project.dir).get(file)?.digest === right;
  };

  /**
   * Put back what can be put back, and say what happened. The sentence is stored as well, so that a run which is
   * interrupted now does not go on later as if nothing had been.
   * @returns {Promise<string>} '' when nothing was written outside
   */
  const settle = async () => {
    if (!found) return '';
    const { project: inProject, memory: inMemory, work: inWork } = found;
    const sentences = [];
    if (inMemory.length > 0) {
      sentences.push(`What AutoForge remembers about the project was written to (${listed(inMemory)} in ${memoryDir}); ${restoreMemory() ? 'it was put back' : 'it could NOT be put back'}.`);
    }
    if (inProject.length > 0) {
      const aside = path.join(work, 'put-back', `${ctx.runId}.${name}`);
      // Whoever changes the history can also change what comes out of it.
      const isTrusted = !inProject.some(({ file }) => file.startsWith('.git/'));
      /** @type {Change[]} */
      const back = [];
      for (const change of new Map(inProject.map((one) => [one.file, one])).values()) {
        if (isTrusted && await restoreFile(change.file, aside).catch(() => false)) back.push(change);
      }
      const left = inProject.filter(({ file }) => !back.some((one) => one.file === file));
      sentences.push(`In the folder of the project: ${listed(inProject)}.`);
      if (back.length > 0) sentences.push(`Put back from its history: ${listed(back)}${fs.existsSync(aside) ? ` (as found: ${aside})` : ''}.`);
      if (left.length > 0) sentences.push(`NOT put back: ${listed(left)}. Look at it, and take it from a backup if it is wrong.`);
    }
    if (inWork.length > 0) sentences.push(`In the folder of the working copies (${work}): ${listed(inWork)}.`);
    const sentence = `While the tests and the software of this step ran, something was written outside the working copy. ${sentences.join(' ')} `
      + 'The step was not added. If you or your own software wrote there at that moment, stop that and try the step again.';
    const { outside } = copyPlace(paths, ctx.runId, name);
    fs.mkdirSync(path.dirname(outside), { recursive: true, mode: PRIVATE_DIR });
    fs.writeFileSync(outside, JSON.stringify({ sentence }));
    ctx.log('error', sentence);
    return sentence;
  };

  return { onStart, onEnd, settle };
}

/** @param {Change[]} changes */
const listed = (changes) => {
  const all = [...new Set(changes.map(({ file, how }) => `${file} ${how}`))];
  return all.slice(0, 5).join(', ') + (all.length > 5 ? ` and ${all.length - 5} more` : '');
};

/**
 * A browser makes a socket in the temporary folder, and the address of a socket has at most 103 characters, of which the
 * browser needs 45. With a longer folder it ends at once.
 */
const LONGEST_TEMP = 55;

/**
 * The temporary folder of an attempt, below the place of its working copy. Where that has a long name, a link with a
 * short one leads there.
 * @param {string} dir @param {NodeJS.Platform} [platform]
 * @returns {{ env: Record<string, string>, close: () => Promise<void> }} `close` removes the link
 */
export function openTemp(dir, platform = process.platform) {
  fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
  let link = '';
  if (dir.length > LONGEST_TEMP && platform !== 'win32') {
    // Made and removed first, so that nobody else has this name.
    const base = fs.existsSync('/tmp') ? '/tmp' : os.tmpdir();
    link = fs.mkdtempSync(path.join(base, 'forge-'));
    fs.rmdirSync(link);
    fs.symlinkSync(dir, link);
  }
  const temp = link || dir;
  return { env: { TMPDIR: temp, TEMP: temp, TMP: temp }, close: async () => { if (link) await removeDir(link); } };
}
