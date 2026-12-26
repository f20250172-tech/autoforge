// @ts-check
/**
 * ProjectStore: the registry of everything AutoForge has built (table `projects`) and their directories.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NotFoundError } from '../core/errors.js';
import { createZip, isUnfinishedFile, listFiles } from '../core/fsx.js';
import { newId, safeJsonParse, slugify } from '../core/util.js';

/**
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Paths} Paths
 * @typedef {import('../types.js').Project} Project
 * @typedef {import('../types.js').ProjectStore} ProjectStore
 */

/** Left out at any depth. */
const HIDDEN_NAMES = ['node_modules', '.git'];
/** Runtime data of the project (databases, uploads). Only at the top: `src/data/prices.js` is a source file. */
const DATA_DIR = 'data';
/** SQLite and other single-file databases, with the files SQLite keeps next to them. */
const DATABASE = /\.(?:db3?|sqlite3?)(?:-(?:wal|shm|journal))?$/;
/** What SQLite writes next to a database: the newest rows are often only there. */
const DATABASE_COMPANION = /-(?:wal|shm|journal)$/;
/** Every SQLite database starts with these 16 bytes, whatever it is called. */
const SQLITE_HEADER = Buffer.from('SQLite format 3\0');
/** Files with real settings: `.env` and its variants, `prod.env`, and the settings of direnv and npm. */
const SETTINGS = /^\.env(?:$|[._~-])|\.env$|^\.envrc$|^\.npmrc$/;
/** Only shows which settings exist, or explains them. */
const SETTINGS_TEMPLATE = /^\.env(?:[._-][\w-]+)*[._-](?:example|sample|template)$|^(?:example|sample|template)\.env$|\.md$/;

/** The same rule for git, so that a built project does not commit what a download leaves out. */
export const PROJECT_GITIGNORE = [
  'node_modules/', '/data/', '*.log',
  ...['db', 'db3', 'sqlite', 'sqlite3'].flatMap((ending) => [`*.${ending}`, `*.${ending}-wal`, `*.${ending}-shm`, `*.${ending}-journal`]),
  '.env', '.env.*', '.env_*', '.env-*', '.env~*', '*.env', '.envrc', '!.env.example', '!.env.sample', '!.env.template',
  '!.env.*.example', '!.env.*.sample', '!.env.*.template', '!example.env', '!sample.env', '!template.env', '!.env*.md',
  '.npmrc',
  // What operating systems and editors drop into a folder (`isLeftover` in steps/workcopy.js): a commit takes everything else.
  '.DS_Store', '[Tt]humbs.db', '[Dd]esktop.ini', '*.sw[abdeg-z]', '*~', '.#*', '\\#*#',
  '._*', '.~lock.*#', '.idea/', '.vscode/', `.forge-${'[0-9a-f]'.repeat(16)}.tmp`, '',
].join('\n');

/** What AutoForge itself writes into the folder of every project, at its end and at the end of every check. The one list of it. */
export const WRITTEN_BY_FORGE = Object.freeze(['README.md', 'FORGE_REPORT.md', 'forge.spec.json']);
/** @param {string} rel project-relative path @returns {boolean} a README.md in another folder belongs to the project */
export const isWrittenByForge = (rel) => WRITTEN_BY_FORGE.includes(rel);

/**
 * The one rule for what belongs to a project: decides which files are listed, checked, exported and downloaded.
 * Left out are installed packages, the history, runtime data, databases, and files with real settings (`.env`), which
 * hold passwords and keys, and files that AutoForge was still writing when it was killed. `.env.example` only shows which settings exist and stays. Databases with another name are
 * recognised by their content, see `listProjectFiles`.
 * @param {string} rel POSIX path relative to the project, of a file or a directory
 * @returns {boolean}
 */
export function isProjectFile(rel) {
  const parts = rel.split('/');
  if (parts[0] === DATA_DIR || parts.some((part) => HIDDEN_NAMES.includes(part))) return false;
  return !parts.some((part) => {
    const name = part.toLowerCase(); // `.ENV` is the same file as `.env` on Windows and macOS
    return isUnfinishedFile(name) || DATABASE.test(name) || (SETTINGS.test(name) && !SETTINGS_TEMPLATE.test(name));
  });
}

/** @param {string} file absolute @returns {boolean} */
function isSqliteFile(file) {
  let handle;
  try {
    if (!fs.statSync(file).isFile()) return false; // opening a named pipe would wait for ever
    handle = fs.openSync(file, 'r');
    const head = Buffer.alloc(SQLITE_HEADER.length);
    return fs.readSync(handle, head, 0, head.length, 0) === head.length && head.equals(SQLITE_HEADER);
  } catch {
    return false; // unreadable or gone: whoever reads it next reports that
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

/** The complete rule for the files of a folder. @param {string} dir @returns {(rel: string) => boolean} */
function projectFilter(dir) {
  return (rel) => isProjectFile(rel) && !isSqliteFile(path.join(dir, rel))
    && !(DATABASE_COMPANION.test(rel) && isSqliteFile(path.join(dir, rel.replace(DATABASE_COMPANION, ''))));
}

/**
 * Files that belong to a project, sorted, as POSIX-relative paths.
 * @param {string} dir
 * @param {{ maxFiles?: number }} [options]
 * @returns {Promise<string[]>}
 */
export function listProjectFiles(dir, options = {}) {
  return listFiles(dir, { filter: projectFilter(dir), maxFiles: options.maxFiles });
}

/** More names than this would not be read by anybody. */
const MAX_LEFT_OUT = 20;

/** A filter that remembers what it left out. @param {string} dir */
function recordingFilter(dir) {
  const isWanted = projectFilter(dir);
  /** @type {Set<string>} */
  const leftOut = new Set();
  return {
    filter(/** @type {string} */ rel) {
      if (isWanted(rel)) return true;
      if (!HIDDEN_NAMES.includes(path.posix.basename(rel)) && leftOut.size < MAX_LEFT_OUT) leftOut.add(rel);
      return false;
    },
    /** Databases and settings files that do not leave with the project, so that the person can be told. */
    leftOut: () => [...leftOut].sort(),
  };
}

/**
 * The files of a project, and what a download of it leaves out.
 * @param {string} dir @param {{ maxFiles?: number }} [options]
 * @returns {Promise<{ files: string[], leftOut: string[] }>}
 */
export async function describeProjectFiles(dir, options = {}) {
  const { filter, leftOut } = recordingFilter(dir);
  const files = await listFiles(dir, { filter, maxFiles: options.maxFiles });
  return { files, leftOut: leftOut() };
}

/**
 * Pack a project into a ZIP file that can be passed on.
 * @param {string} dir @param {string} outFile
 * @returns {Promise<{ files: number, bytes: number, leftOut: string[] }>}
 */
export async function packProject(dir, outFile) {
  const { filter, leftOut } = recordingFilter(dir);
  const packed = await createZip(dir, outFile, { filter });
  return { ...packed, leftOut: leftOut() };
}

/** Where a link leads; the address as it is written when nothing is there any more. @param {string} link @returns {string} */
function realPathOf(link) {
  try {
    return fs.realpathSync(link);
  } catch {
    return path.resolve(path.dirname(link), fs.readlinkSync(link));
  }
}

/** @param {any} row @returns {Project} */
function toProject(row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    kind: row.kind,
    dir: row.dir,
    stack: row.stack ?? null,
    blueprint: row.blueprint ?? null,
    status: row.status,
    request: row.request,
    summary: safeJsonParse(row.summary, {}),
    lastRunId: row.last_run_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {{ db: Db, clock: Clock, paths: Paths }} deps
 * @returns {ProjectStore}
 */
export function createProjectStore({ db, clock, paths }) {
  /** @param {string} base @returns {string} a slug that is free in the table and on disk */
  function uniqueSlug(base) {
    const root = slugify(base, { max: 40, fallback: 'project' });
    for (let n = 1; n < 10_000; n++) {
      const slug = n === 1 ? root : `${root}-${n}`;
      const taken = db.get('SELECT 1 AS x FROM projects WHERE slug = ?', [slug]);
      if (!taken && !fs.existsSync(path.join(paths.projectsDir, slug))) return slug;
    }
    return `${root}-${newId('p', clock.now()).slice(2)}`;
  }

  /** @type {ProjectStore['get']} */
  function get(id) {
    const row = db.get('SELECT * FROM projects WHERE id = ?', [id]);
    return row ? toProject(row) : undefined;
  }

  /**
   * Whether the folder of a project may be deleted, whatever its row says: only below the projects folder, or directly
   * in the place where projects were built before they moved into the data directory.
   * @param {Project} project
   */
  function mayDelete(project) {
    const dir = path.resolve(project.dir);
    if (dir.startsWith(path.resolve(paths.projectsDir) + path.sep)) return true;
    const formerDefault = path.join(path.resolve(paths.root), 'projects');
    return path.dirname(dir) === formerDefault && path.basename(dir) === project.slug;
  }

  /**
   * Remove what the steps of a project's runs have left: their working copies, and the files of the project that were put
   * aside when its own version was put back.
   * @param {string} work @param {string} id
   */
  function removeWorkOfRuns(work, id) {
    const runs = new Set(db.all('SELECT id FROM runs WHERE project_id = ?', [id]).map((row) => String(row.id)));
    const aside = path.join(work, 'put-back');
    const names = fs.existsSync(aside) ? fs.readdirSync(aside).filter((name) => runs.has(name.split('.')[0])) : [];
    for (const dir of [...[...runs].map((run) => path.join(work, run)), ...names.map((name) => path.join(aside, name))]) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }

  return {
    create(input) {
      const slug = uniqueSlug(input.name);
      const dir = path.join(paths.projectsDir, slug);
      fs.mkdirSync(dir, { recursive: true });
      const id = newId('prj', clock.now());
      const now = clock.now();
      db.run(
        `INSERT INTO projects (id, slug, name, kind, dir, stack, blueprint, status, request, summary, last_run_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'building', ?, '{}', ?, ?, ?)`,
        [id, slug, input.name.slice(0, 120), input.kind, dir, input.stack ?? null, input.blueprint ?? null, input.request, input.runId ?? null, now, now],
      );
      return /** @type {Project} */ (get(id));
    },
    get,
    getBySlug(slug) {
      const row = db.get('SELECT * FROM projects WHERE slug = ?', [slug]);
      return row ? toProject(row) : undefined;
    },
    list(filter = {}) {
      /** @type {string[]} */
      const where = [];
      /** @type {import('../types.js').SqlValue[]} */
      const params = [];
      if (filter.status?.length) {
        where.push(`status IN (${filter.status.map(() => '?').join(', ')})`);
        params.push(...filter.status);
      }
      if (filter.kind) {
        where.push('kind = ?');
        params.push(filter.kind);
      }
      return db
        .all(`SELECT * FROM projects ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC`, params)
        .map(toProject);
    },
    update(id, patch) {
      const current = get(id);
      if (!current) throw new NotFoundError(`project ${id}`);
      const next = { ...current, ...patch };
      db.run(
        'UPDATE projects SET name = ?, status = ?, stack = ?, blueprint = ?, summary = ?, last_run_id = ?, updated_at = ? WHERE id = ?',
        [next.name, next.status, next.stack, next.blueprint, JSON.stringify(next.summary ?? {}), next.lastRunId, clock.now(), id],
      );
      return /** @type {Project} */ (get(id));
    },
    archive(id, options = {}) {
      const current = get(id);
      if (!current) throw new NotFoundError(`project ${id}`);
      const dir = path.resolve(current.dir);
      // Asked without following links: of a link only the link itself is ours to delete.
      const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
      const existed = entry !== undefined;
      const linkedTo = entry?.isSymbolicLink() ? realPathOf(dir) : null;
      const remove = options.deleteFiles === true && mayDelete(current);
      if (remove && linkedTo !== null) fs.rmSync(dir, { force: true });
      else if (remove) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      // What the steps kept about it (locked tests, the record of its routes, the last attempt that failed). A new
      // project of the same name would otherwise find the old one's memory.
      if (remove && current.slug && paths.home) {
        for (const kind of ['kept', 'last-failed']) {
          fs.rmSync(path.join(paths.home, 'work', kind, current.slug), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        }
        removeWorkOfRuns(path.join(paths.home, 'work'), id);
      }
      db.run("UPDATE projects SET status = 'archived', updated_at = ? WHERE id = ?", [clock.now(), id]);
      const filesDeleted = options.deleteFiles === true && linkedTo === null && !fs.existsSync(dir);
      let message = `Its files are still in ${dir} .`;
      if (!existed) message = 'Its files were already gone.';
      else if (remove && linkedTo !== null) {
        message = `Its files were NOT deleted, because ${dir} was only a link. The link was removed; the files are still in ${linkedTo} . `
          + 'They may hold passwords and customer data; delete that folder yourself if you no longer need it.';
      } else if (filesDeleted) message = 'Its files were deleted.';
      else if (options.deleteFiles) {
        message = `Its files were NOT deleted, because the folder is outside the projects folder of AutoForge: ${dir} . `
          + 'They may hold passwords and customer data; delete that folder yourself if you no longer need it.';
      }
      return { filesDeleted, dir, message };
    },
  };
}
