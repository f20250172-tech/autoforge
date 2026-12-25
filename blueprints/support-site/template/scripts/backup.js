// @ts-check
/**
 * Backup of the database: `npm run backup`. Safe while the site is running.
 *
 *   node scripts/backup.js [--keep 7]
 *
 * Writes DATA_DIR/backups/site-YYYYMMDD-HHMMSS.db (local time), a complete database in a single file, and removes all
 * but the newest ones. The site itself calls `backupDatabase()` for its daily job and the "Back up now" button.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openDb } from '../src/db.js';
import { loadEnv } from '../src/env.js';
import { errorMessage, newId } from '../src/util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const BACKUPS_KEPT = 7;

/**
 * Also matches the `-2` of a second backup within the same second, and dates written with dashes. Anything else in the
 * folder is never deleted.
 */
const BACKUP_NAME = /^site-(\d{4}-?\d{2}-?\d{2}-\d{6})(?:-(\d{1,6}))?\.db$/;
const PARTIAL_NAME = /^\.partial-[0-9a-f]+(?:-journal|-wal|-shm)?$/;
const PARTIAL_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Big steps: a copy starts again whenever another connection writes between two steps. */
const PAGES_PER_STEP = 20_000;

/**
 * @typedef {object} BackupResult
 * @property {string} file       absolute path of the new backup
 * @property {string} name       its file name
 * @property {number} size       bytes
 * @property {string[]} removed  names of old backups that were deleted
 */

/** @param {number} ms @returns {string} `YYYYMMDD-HHMMSS` in the time zone of this computer */
export function backupStamp(ms) {
  const d = new Date(ms);
  /** @param {number} n @param {number} [width] */
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return `${pad(d.getFullYear(), 4)}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
    + `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** @param {string} dir @returns {string[]} names of the backups in a folder, newest first */
export function listBackups(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .map((name) => ({ name, match: BACKUP_NAME.exec(name) }))
    .filter(({ match }) => match !== null)
    .map(({ name, match }) => ({ name, stamp: (match?.[1] ?? '').replaceAll('-', ''), copy: Number(match?.[2] ?? 1) }))
    .sort((a, b) => (a.stamp === b.stamp ? b.copy - a.copy : a.stamp < b.stamp ? 1 : -1))
    .map(({ name }) => name);
}

/**
 * Copy the live database. Uses SQLite's online backup, or `VACUUM INTO` where this Node.js does not offer it.
 * @param {string} source @param {string} target must not exist
 */
async function copyDatabase(source, target) {
  // Opening it through the wrapper first loads node:sqlite without its "experimental" notice.
  const db = openDb(source);
  try {
    const { backup, DatabaseSync } = process.getBuiltinModule('node:sqlite');
    if (typeof backup !== 'function') {
      db.run('VACUUM INTO ?', target);
      return;
    }
    const reader = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(reader, target, { rate: PAGES_PER_STEP });
    } finally {
      reader.close();
    }
  } finally {
    db.close();
  }
}

/**
 * Make the copy a single self-contained file and prove that it can be read. A backup nobody can restore is worse than
 * an error message today.
 * @param {string} file
 */
function verifyCopy(file) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const copy = new DatabaseSync(file);
  try {
    copy.exec('PRAGMA journal_mode = DELETE');
    const [first] = copy.prepare('PRAGMA quick_check(1)').all();
    const answer = first && Object.values(first)[0];
    if (answer !== 'ok') throw new Error(`the copy is damaged (${answer})`);
  } finally {
    copy.close();
  }
}

/** Run by root in a container (`docker exec`), the files must still belong to the account of the site.
 * @param {string} dataDir @param {string[]} files */
function keepOwner(dataDir, files) {
  if (process.platform === 'win32' || process.getuid?.() !== 0) return;
  const { uid, gid } = fs.statSync(dataDir);
  for (const file of files) fs.chownSync(file, uid, gid);
}

/** @param {string} dir */
function removeLeftovers(dir) {
  for (const name of fs.readdirSync(dir).filter((entry) => PARTIAL_NAME.test(entry))) {
    const file = path.join(dir, name);
    const age = Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > PARTIAL_MAX_AGE_MS) fs.rmSync(file, { force: true });
  }
}

/**
 * Write a consistent backup and delete old ones. Old backups are only touched after the new one is complete.
 * @param {object} options
 * @param {string} options.dataDir                 folder of site.db (`app.dataDir`)
 * @param {number} [options.keep]                  how many backups stay, at least 1
 * @param {number | (() => number)} [options.now]  epoch milliseconds, for the file name
 * @returns {Promise<BackupResult>}
 * @throws {Error} with a message for the owner
 */
export async function backupDatabase({ dataDir, keep = BACKUPS_KEPT, now = Date.now }) {
  if (!dataDir) throw new Error('A database that lives in memory cannot be backed up.');
  if (!Number.isInteger(keep) || keep < 1) throw new RangeError('Keep at least 1 backup.');
  const source = path.join(path.resolve(dataDir), 'site.db');
  if (!fs.existsSync(source)) throw new Error(`There is no database at ${source}. Start the site once first.`);
  const dir = path.join(path.resolve(dataDir), 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  removeLeftovers(dir);

  // Under another name until it is complete, so that a crash never leaves something that looks like a backup.
  const partial = path.join(dir, `.partial-${newId()}`);
  let file = '';
  try {
    await copyDatabase(source, partial);
    verifyCopy(partial);
    fs.chmodSync(partial, 0o600);
    keepOwner(dataDir, [dir, partial]);
    const base = `site-${backupStamp(typeof now === 'function' ? now() : now)}`;
    file = path.join(dir, `${base}.db`);
    for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${base}-${n}.db`);
    fs.renameSync(partial, file);
  } catch (err) {
    for (const suffix of ['', '-journal', '-wal', '-shm']) fs.rmSync(partial + suffix, { force: true });
    throw new Error(`The backup failed: ${errorMessage(err)}`, { cause: err });
  }

  const name = path.basename(file);
  // The new file always stays, even when the clock was set back and older backups have later names.
  const old = listBackups(dir).filter((entry) => entry !== name).slice(keep - 1);
  for (const entry of old) fs.rmSync(path.join(dir, entry), { force: true });
  return { file, name, size: fs.statSync(file).size, removed: old };
}

async function main() {
  const { values } = parseArgs({ options: { keep: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) {
    console.log('Usage: node scripts/backup.js [--keep NUMBER]   (default: keep the newest 7)');
    return;
  }
  const { DATA_DIR } = loadEnv({ cwd: ROOT });
  const keep = values.keep === undefined ? BACKUPS_KEPT : Number(values.keep);
  const { file, size, removed } = await backupDatabase({ dataDir: DATA_DIR, keep });
  console.log(file);
  console.log(`${Math.max(1, Math.round(size / 1024))} KB. Copy it to another device from time to time.`);
  if (removed.length > 0) console.log(`Removed ${removed.length} old backup(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((err) => {
    console.error(errorMessage(err));
    process.exitCode = 1;
  });
}
