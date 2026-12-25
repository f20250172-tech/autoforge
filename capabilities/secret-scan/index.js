// @ts-check
/**
 * secret-scan: look for hard-coded credentials in the text files of a workspace. Read-only; does not follow links.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { findSecrets } from './detect.js';

/** @typedef {{ file: string, line: number, kind: string, preview: string, certain: boolean }} Finding `certain`: the format identifies it */
/** @typedef {{ workspace: string | null, log?: (message: string, data?: unknown) => void }} ToolContext */

const DEFAULT_MAX_FILES = 5_000;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_FINDINGS = 500;
const SKIPPED_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '.venv', '__pycache__', 'coverage']);
/** Templates that show which settings exist: random-looking values are examples there, real keys are not. */
const EXAMPLE_FILE = /\.(?:example|sample|template|dist)(?:\.\w+)?$|^(?:example|sample)\.env$/i;

/**
 * `filesSkipped` counts binary, very large and unreadable files; `complete` is false when a limit cut the scan short.
 * @param {{ dir?: string, maxFiles?: number }} input
 * @param {ToolContext} ctx
 * @returns {Promise<{ filesScanned: number, filesSkipped: number, complete: boolean, findings: Finding[] }>}
 */
async function scan(input, ctx) {
  if (!ctx.workspace) throw new TypeError('secret-scan needs a workspace: the project folder to scan.');
  const root = await fsp.realpath(ctx.workspace);
  const start = await resolveDir(root, input.dir ?? '.');
  const maxFiles = input.maxFiles ?? DEFAULT_MAX_FILES;

  /** @type {Finding[]} */
  const findings = [];
  let filesScanned = 0;
  let filesSkipped = 0;
  for await (const file of walk(start)) {
    if (filesScanned + filesSkipped >= maxFiles || findings.length >= MAX_FINDINGS) {
      return { filesScanned, filesSkipped, complete: false, findings };
    }
    const text = await readText(file);
    if (text === null) {
      filesSkipped++;
      continue;
    }
    filesScanned++;
    const name = path.relative(root, file).split(path.sep).join('/');
    let line = 1;
    let position = 0;
    const isExample = EXAMPLE_FILE.test(path.basename(file));
    for (const { index, kind, preview, certain } of findSecrets(text, name)) {
      if (isExample && !certain) continue;
      for (; position < index; position++) if (text[position] === '\n') line++;
      if (findings.length < MAX_FINDINGS) findings.push({ file: name, line, kind, preview, certain });
    }
  }
  return { filesScanned, filesSkipped, complete: findings.length < MAX_FINDINGS, findings };
}

export const tools = { scan };

/** @param {string} root real path @param {string} dir untrusted @returns {Promise<string>} */
async function resolveDir(root, dir) {
  const target = path.resolve(root, dir.replaceAll('\\', '/'));
  const real = await fsp.realpath(target).catch(() => null);
  const rel = path.relative(root, real ?? target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new TypeError(`dir must be a folder inside the project, got ${JSON.stringify(dir)}`);
  }
  if (!real || !(await fsp.stat(real)).isDirectory()) throw new TypeError(`There is no folder ${JSON.stringify(dir)}`);
  return real;
}

/** Regular files that should be scanned, in a stable order. @param {string} dir @returns {AsyncGenerator<string>} */
async function* walk(dir) {
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) yield* walk(full);
    } else if (entry.isFile()) {
      yield full;
    }
  }
}

/** @param {string} file @returns {Promise<string | null>} null for binary, very large and unreadable files */
async function readText(file) {
  try {
    if ((await fsp.stat(file)).size > MAX_FILE_BYTES) return null;
    const data = await fsp.readFile(file);
    // Windows tools write UTF-16, which is full of NUL bytes without being binary.
    if (data[0] === 0xff && data[1] === 0xfe) return data.toString('utf16le');
    return data.subarray(0, 8_000).includes(0) ? null : data.toString('utf8');
  } catch {
    return null;
  }
}
