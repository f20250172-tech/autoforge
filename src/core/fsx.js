// @ts-check
/**
 * File-system helpers: confinement of untrusted paths, crash-safe writes, tree listing / copying / packing.
 *
 * Relative paths returned by this module are POSIX style (`a/b.js`). Nothing here follows a symbolic link out of
 * the directory it was asked to work on.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { ConfigError, NotFoundError, PolicyError, ValidationError } from './errors.js';
import { sleep } from './util.js';

const deflateRaw = promisify(zlib.deflateRaw);

/** Skipped by `listFiles` and `createZip` unless the caller passes its own list or a filter. */
export const DEFAULT_IGNORE = Object.freeze([
  'node_modules', '.git', 'data', 'coverage', 'dist', '*.db', '*.db-wal', '*.db-shm', '.env',
]);

/* ------------------------------------------------------------------------------------------------
 * Paths
 * ---------------------------------------------------------------------------------------------- */

/** @param {string} p @returns {string} the path with forward slashes */
export function toPosix(p) {
  return p.replaceAll('\\', '/');
}

/** Whether `target` is `root` or below it (both absolute). @param {string} root @param {string} target */
function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Real path of `target`, where the part that does not exist yet is kept as written.
 * Throws when an existing link cannot be resolved: writing through a dangling link would create its target.
 * @param {string} target absolute path
 */
function realPathOfExisting(target) {
  let existing = target;
  /** @type {string[]} */
  const missing = [];
  for (;;) {
    try {
      fs.lstatSync(existing); // unlike existsSync, this also sees dangling links
      break;
    } catch (err) {
      const parent = path.dirname(existing);
      if ((err.code !== 'ENOENT' && err.code !== 'ENOTDIR') || parent === existing) throw err;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  return path.join(fs.realpathSync.native(existing), ...missing);
}

/**
 * Windows gives special meaning to names that look harmless: streams (`a.txt:x`), devices (`NUL`, `com1.txt`), and
 * trailing dots or spaces, which it drops.
 * @param {string} segment
 */
function isUnsafeWindowsName(segment) {
  return /[<>:"|?*\u0001-\u001f]|[. ]$/.test(segment)
    || /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i.test(segment);
}

/**
 * Resolve a path that comes from a model, a request or a manifest, guaranteeing that it stays inside `root`.
 * Both `/` and `\` are separators. The target does not need to exist.
 * @param {string} root trusted directory
 * @param {string} rel untrusted relative path
 * @param {{ platform?: NodeJS.Platform }} [options] injectable for tests
 * @returns {string} absolute path
 */
export function resolveInside(root, rel, options = {}) {
  if (typeof root !== 'string' || root === '') throw new ConfigError('No project directory was given.');
  /** @param {string} why @returns {never} */
  const refuse = (why) => {
    const shown = String(rel).slice(0, 300);
    throw new PolicyError(
      `Path not allowed: ${JSON.stringify(shown)} ${why}. Use a path relative to the project directory.`,
      { path: shown },
    );
  };
  if (typeof rel !== 'string' || rel.trim() === '') refuse('is empty');
  if (rel.includes('\0')) refuse('contains a NUL character');
  if (/^[\\/]/.test(rel)) refuse('is absolute'); // includes UNC and \\?\ forms
  if (/^\s*[A-Za-z]:/.test(rel)) refuse('names a drive');

  const normal = path.posix.normalize(toPosix(rel));
  const segments = normal.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) refuse('leaves the project directory');
  // `.. ` or `...` are ordinary names on POSIX, but Windows may read them as something else; nobody needs them.
  if (segments.some((s) => /^[. ]+$/.test(s))) refuse('contains a name made of dots or spaces');
  if ((options.platform ?? process.platform) === 'win32' && segments.some(isUnsafeWindowsName)) {
    refuse('contains a name that Windows does not allow');
  }

  const base = path.resolve(root);
  const target = path.join(base, ...segments);
  let inside = false;
  try {
    inside = isInside(realPathOfExisting(base), realPathOfExisting(target));
  } catch (err) {
    refuse(`cannot be checked (${err.code ?? err.message})`);
  }
  if (!inside) refuse('leads out of the project directory through a symbolic link');
  return target;
}

/* ------------------------------------------------------------------------------------------------
 * Reading and writing files
 * ---------------------------------------------------------------------------------------------- */

/**
 * Rename, waiting out virus scanners and indexers that briefly lock files on Windows.
 * @param {string} from
 * @param {string} to
 * @param {{ platform?: NodeJS.Platform, rename?: typeof fsp.rename, delayMs?: number }} [options] injectable for tests
 */
export async function renameWithRetry(from, to, options = {}) {
  const { platform = process.platform, rename = fsp.rename, delayMs = 20 } = options;
  const attempts = platform === 'win32' ? 7 : 1;
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (err) {
      if (attempt >= attempts || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      await sleep(delayMs * 2 ** (attempt - 1));
    }
  }
}

/** The name of a file that `replaceFile` is still writing. Whoever is killed at that moment leaves it behind. */
const UNFINISHED = /^\.forge-[0-9a-f]{16}\.tmp$/;

/** @param {string} name of a file, without its folder @returns {boolean} */
export const isUnfinishedFile = (name) => UNFINISHED.test(name);

/**
 * Remove what a killed process was still writing in a folder. Only for a folder in which nobody writes now.
 * @param {string} dir
 */
export async function removeUnfinishedFiles(dir) {
  const names = await fsp.readdir(dir).catch(() => /** @type {string[]} */ ([])); // no such folder: nothing to remove
  for (const name of names.filter(isUnfinishedFile)) await fsp.rm(path.join(dir, name), { force: true });
}

/**
 * Create a file next to `file`, let `write` fill it, then move it into place. Readers see the old or the new
 * content, never a part; on failure the old file stays and the temporary one is removed.
 * @template T
 * @param {string} file
 * @param {(handle: fsp.FileHandle) => Promise<T>} write
 * @returns {Promise<T>}
 */
async function replaceFile(file, write) {
  const target = path.resolve(file);
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const temp = path.join(path.dirname(target), `.forge-${randomBytes(8).toString('hex')}.tmp`);
  try {
    const handle = await fsp.open(temp, 'wx');
    /** @type {T} */
    let result;
    try {
      result = await write(handle);
      const previous = await fsp.stat(target).catch(() => null);
      if (previous?.isFile()) await handle.chmod(previous.mode & 0o777); // keep scripts executable
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(temp, target);
    return result;
  } catch (err) {
    await fsp.rm(temp, { force: true }).catch(() => {}); // the original error matters more
    throw err;
  }
}

/**
 * Write a file atomically, creating parent directories. An existing file keeps its permissions.
 * @param {string} file
 * @param {string | Uint8Array} data strings are written as UTF-8
 * @returns {Promise<void>}
 */
export async function writeFileAtomic(file, data) {
  await replaceFile(file, (handle) => handle.writeFile(data));
}

/**
 * @param {string} file
 * @param {number} [maxBytes] return only the first maxBytes of a longer file (never half a character)
 * @returns {Promise<string | null>} null when the file does not exist
 */
export async function readTextIfExists(file, maxBytes = Infinity) {
  /** @type {fsp.FileHandle} */
  let handle;
  try {
    // Checked before opening: opening a FIFO blocks until somebody writes to it.
    if (!(await fsp.stat(file)).isFile()) throw new ValidationError(`Cannot read ${file}: it is not a regular file.`);
    handle = await fsp.open(file, 'r');
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  }
  try {
    if (maxBytes >= (await handle.stat()).size) return await handle.readFile('utf8');
    const buffer = Buffer.alloc(Math.max(0, Math.floor(maxBytes)));
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return new StringDecoder('utf8').write(buffer.subarray(0, length));
  } finally {
    await handle.close();
  }
}

/**
 * Guess from the first 8000 bytes whether content is binary (NUL bytes or mostly unprintable).
 * @param {Uint8Array} buf
 * @returns {boolean}
 */
export function isProbablyBinary(buf) {
  const sample = buf.subarray(0, 8_000);
  if (sample.length === 0) return false;
  if (sample.includes(0)) return true;
  let validUtf8 = true;
  try {
    // `stream` tolerates a character cut off by the end of the sample.
    new TextDecoder('utf-8', { fatal: true }).decode(sample, { stream: true });
  } catch {
    validUtf8 = false; // legacy 8-bit text, or binary: decided by the share of unprintable bytes
  }
  let odd = 0;
  for (const byte of sample) {
    const isTextControl = (byte >= 8 && byte <= 13) || byte === 27;
    if ((byte < 32 && !isTextControl) || byte === 127 || (byte > 127 && !validUtf8)) odd++;
  }
  return odd / sample.length > (validUtf8 ? 0.1 : 0.3);
}

/* ------------------------------------------------------------------------------------------------
 * Directory trees
 * ---------------------------------------------------------------------------------------------- */

/** @param {string} dir @returns {Promise<string>} its real path */
async function requireDir(dir) {
  const stat = await fsp.stat(dir).catch((err) => {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null;
    throw err;
  });
  if (!stat?.isDirectory()) throw new NotFoundError(`folder ${dir}`, { dir });
  return fsp.realpath(dir);
}

/** Entries, or none when the directory disappeared meanwhile. @param {string} dir */
async function readEntries(dir) {
  try {
    return await fsp.readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/**
 * Where a symbolic link leads, or null when it dangles, loops or leaves `realRoot`.
 * @param {string} link @param {string} realRoot
 */
async function linkTargetInside(link, realRoot) {
  try {
    const real = await fsp.realpath(link);
    return isInside(realRoot, real) ? { real, stat: await fsp.stat(real) } : null;
  } catch {
    return null;
  }
}

/** @param {readonly string[]} patterns names or `*.ext` @returns {(name: string) => boolean} */
function ignoreMatcher(patterns) {
  const names = new Set(patterns.filter((p) => !p.startsWith('*')).map((p) => p.replace(/\/$/, '')));
  const suffixes = patterns.filter((p) => p.startsWith('*')).map((p) => p.slice(1));
  return (name) => names.has(name) || suffixes.some((s) => name.endsWith(s));
}

/**
 * Regular files below `root`, sorted, as POSIX-relative paths. Symbolic links to directories are not entered; links
 * to files are listed only when the file is inside `root` (so that reading a listed file never leaves it).
 * @param {string} root
 * @param {{ ignore?: readonly string[], filter?: (relPath: string) => boolean, maxFiles?: number }} [options]
 *   `ignore` holds names (matched at any depth) or `*.ext` patterns and replaces DEFAULT_IGNORE; `filter` returns
 *   false for the relative path of a file or directory to leave out, and also replaces DEFAULT_IGNORE;
 *   `maxFiles` keeps the first files in sort order
 * @returns {Promise<string[]>}
 */
export async function listFiles(root, options = {}) {
  const { filter = () => true, maxFiles = Infinity } = options;
  const ignore = options.ignore ?? (options.filter ? [] : DEFAULT_IGNORE);
  const isIgnored = ignoreMatcher(ignore);
  const realRoot = await requireDir(root);
  /** @type {string[]} */
  const files = [];

  /** A link must not bring in a file that is left out under its own name. @param {string} link */
  const isWantedLink = async (link) => {
    const target = await linkTargetInside(link, realRoot);
    return target !== null && target.stat.isFile() && filter(toPosix(path.relative(realRoot, target.real)));
  };

  /** @param {string} dir @param {string} prefix */
  const walk = async (dir, prefix) => {
    const entries = (await readEntries(dir)).filter((e) => !isIgnored(e.name) && filter(prefix + e.name));
    // Ordering directories as `name/` makes the depth-first walk produce the sorted order of the full paths,
    // so stopping at maxFiles always keeps the same files.
    const keyed = entries.map((entry) => ({ entry, key: entry.isDirectory() ? `${entry.name}/` : entry.name }));
    keyed.sort((a, b) => (a.key < b.key ? -1 : 1));
    for (const { entry, key } of keyed) {
      if (files.length >= maxFiles) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, prefix + key);
      } else if (entry.isFile() || (entry.isSymbolicLink() && (await isWantedLink(full)))) {
        files.push(prefix + key);
      }
    }
  };
  await walk(realRoot, '');
  return files;
}

/** Make sure `target` is not a link that a write would go through. @param {string} target */
async function removeLink(target) {
  const stat = await fsp.lstat(target).catch(() => null);
  if (stat?.isSymbolicLink()) await fsp.rm(target, { force: true });
}

/**
 * Copy a directory tree into `dst` (merging with what is there). File modes are preserved. Links that stay inside
 * `src` are recreated so that they point into the copy; links that leave it, dangling links and special files are
 * not copied and are reported in `skipped`.
 * @param {string} src
 * @param {string} dst may be inside `src`; it is then not copied into itself
 * @param {{ filter?: (relPath: string) => boolean }} [options] return false to leave out a file or a whole directory
 * @returns {Promise<{ files: number, skipped: string[] }>}
 */
export async function copyDir(src, dst, options = {}) {
  const filter = options.filter ?? (() => true);
  const realSrc = await requireDir(src);
  await fsp.mkdir(dst, { recursive: true });
  const realDst = await fsp.realpath(dst);
  if (realDst === realSrc) throw new ConfigError(`Cannot copy ${src} onto itself.`);
  let files = 0;
  /** @type {string[]} */
  const skipped = [];

  /** @param {string} from @param {string} to @param {string} rel */
  const copyLink = async (from, to, rel) => {
    const target = await linkTargetInside(from, realSrc);
    const isDir = target?.stat.isDirectory() ?? false;
    if (!target || !(isDir || target.stat.isFile())) {
      skipped.push(rel);
      return;
    }
    const inCopy = path.join(realDst, path.relative(realSrc, target.real));
    await fsp.rm(to, { force: true });
    try {
      // Junctions need no privilege on Windows; the type is ignored elsewhere.
      await fsp.symlink(path.relative(path.dirname(to), inCopy), to, isDir ? 'junction' : 'file');
    } catch (err) {
      if (err.code !== 'EPERM' || isDir) throw err;
      await fsp.copyFile(target.real, to); // Windows without the right to create file links
    }
    files++;
  };

  /** @param {string} from @param {string} to @param {string} prefix */
  const copy = async (from, to, prefix) => {
    for (const entry of await readEntries(from)) {
      const source = path.join(from, entry.name);
      const target = path.join(to, entry.name);
      const rel = prefix + entry.name;
      if (source === realDst || !filter(rel)) continue;
      if (entry.isDirectory()) {
        await removeLink(target);
        await fsp.mkdir(target, { recursive: true });
        await copy(source, target, `${rel}/`);
      } else if (entry.isFile()) {
        await removeLink(target);
        await fsp.copyFile(source, target);
        files++;
      } else if (entry.isSymbolicLink()) {
        await copyLink(source, target, rel);
      } else {
        skipped.push(rel);
      }
    }
  };
  await copy(realSrc, realDst, '');
  return { files, skipped: skipped.sort() };
}

/**
 * Delete a directory (or file, or link) recursively. Missing is fine; locked files on Windows are retried.
 * @param {string} dir
 * @returns {Promise<void>}
 */
export async function removeDir(dir) {
  if (typeof dir !== 'string' || dir === '') throw new ConfigError('No folder was given to delete.');
  const target = path.resolve(dir);
  if (target === path.parse(target).root || target === os.homedir()) {
    throw new PolicyError(`Refusing to delete ${target}.`, { dir: target });
  }
  await fsp.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/**
 * Total size of all files below `dir` in bytes, without following links. 0 when it does not exist.
 * @param {string} dir
 * @returns {Promise<number>}
 */
export async function dirSize(dir) {
  let total = 0;
  for (const entry of await readEntries(dir)) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await dirSize(full);
    else if (entry.isFile()) total += (await fsp.lstat(full).catch(() => null))?.size ?? 0;
  }
  return total;
}

/* ------------------------------------------------------------------------------------------------
 * ZIP (APPNOTE.TXT 6.3, without ZIP64)
 * ---------------------------------------------------------------------------------------------- */

const ZIP_VERSION = 20;
const ZIP_MADE_BY_UNIX = (3 << 8) | ZIP_VERSION; // the upper half of the external attributes is a Unix mode
const ZIP_FLAG_UTF8 = 0x0800;
const ZIP_MAX_ENTRIES = 0xfffe;
const ZIP_MAX_OFFSET = 0xfffffffe;

/** @type {Uint32Array | undefined} */
let crcTable;

/** CRC-32 without native help, for Node builds that lack `zlib.crc32`. @param {Uint8Array} data */
export function crc32Fallback(data) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    return c;
  });
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

/** @param {Buffer} data */
const crc32 = (data) => (typeof zlib.crc32 === 'function' ? zlib.crc32(data) : crc32Fallback(data));

/** Local time in DOS format, which covers 1980 to 2107 in steps of two seconds. @param {Date} date */
function dosTimestamp(date) {
  const year = date.getFullYear();
  if (!(year >= 1980)) return { time: 0, date: (1 << 5) | 1 };
  if (year > 2107) return { time: (23 << 11) | (59 << 5) | 29, date: (127 << 9) | (12 << 5) | 31 };
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** @param {string} what @returns {never} */
function zipTooLarge(what) {
  throw new ValidationError(`Cannot create the ZIP file: ${what}. Exclude large data files and try again.`);
}

/**
 * Pack the files below `rootDir` (as listed by `listFiles`) into a ZIP archive that Windows Explorer, macOS and
 * `unzip` can read. The archive appears atomically and never contains itself; empty directories are not stored.
 * @param {string} rootDir
 * @param {string} outFile
 * @param {{ ignore?: readonly string[], filter?: (relPath: string) => boolean }} [options] as for `listFiles`
 * @returns {Promise<{ files: number, bytes: number }>} number of entries and size of the archive
 */
export async function createZip(rootDir, outFile, options = {}) {
  const root = await requireDir(rootDir);
  const names = await listFiles(root, options);
  if (names.length > ZIP_MAX_ENTRIES) {
    zipTooLarge(`${names.length} files are more than the format allows (${ZIP_MAX_ENTRIES})`);
  }
  await fsp.mkdir(path.dirname(path.resolve(outFile)), { recursive: true });
  const out = path.join(await fsp.realpath(path.dirname(path.resolve(outFile))), path.basename(outFile));

  return replaceFile(out, async (handle) => {
    /** @type {Buffer[]} */
    const central = [];
    let offset = 0;
    /** @param {Buffer} data */
    const append = async (data) => {
      await handle.writeFile(data); // unlike write(), never writes only a part
      offset += data.length;
    };

    for (const name of names) {
      const file = path.join(root, name);
      if (file === out) continue;
      /** @type {{ mode: number, mtime: Date, size: number }} */
      let stat;
      /** @type {Buffer} */
      let data;
      try {
        stat = await fsp.stat(file);
        if (stat.size > 0x7fffffff) zipTooLarge(`${name} is larger than 2 GB`);
        data = await fsp.readFile(file);
      } catch (err) {
        if (err.code === 'ENOENT') continue; // removed since it was listed
        throw err;
      }
      const deflated = await deflateRaw(data, { level: 9 });
      const stored = deflated.length >= data.length;
      const body = stored ? data : deflated;
      // Extractors on Windows would take a backslash (legal in POSIX names) for a directory separator.
      const nameBytes = Buffer.from(name.replaceAll('\\', '_'));
      const stamp = dosTimestamp(stat.mtime);

      // Bytes shared by the local and the central header, from "version needed" to "extra length".
      const common = Buffer.alloc(26);
      common.writeUInt16LE(ZIP_VERSION, 0);
      common.writeUInt16LE(ZIP_FLAG_UTF8, 2);
      common.writeUInt16LE(stored ? 0 : 8, 4);
      common.writeUInt16LE(stamp.time, 6);
      common.writeUInt16LE(stamp.date, 8);
      common.writeUInt32LE(crc32(data), 10);
      common.writeUInt32LE(body.length, 14);
      common.writeUInt32LE(data.length, 18);
      common.writeUInt16LE(nameBytes.length, 22);

      const head = Buffer.alloc(6);
      head.writeUInt32LE(0x02014b50, 0);
      head.writeUInt16LE(ZIP_MADE_BY_UNIX, 4);
      const tail = Buffer.alloc(14); // comment length, disk number, internal attributes, external attributes, offset
      tail.writeUInt32LE(((0o100000 | (stat.mode & 0o777)) << 16) >>> 0, 6);
      tail.writeUInt32LE(offset, 10);
      central.push(head, common, tail, nameBytes);

      await append(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), common, nameBytes]));
      await append(body);
      if (offset > ZIP_MAX_OFFSET) zipTooLarge('it would be larger than 4 GB');
    }

    const files = central.length / 4;
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files, 8);
    end.writeUInt16LE(files, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    if (offset + directory.length > ZIP_MAX_OFFSET) zipTooLarge('it would be larger than 4 GB');
    await append(directory);
    await append(end);
    return { files, bytes: offset };
  });
}
