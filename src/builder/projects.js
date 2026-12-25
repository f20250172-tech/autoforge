// @ts-check
/**
 * ProjectStore: the registry of everything AutoForge has built (table `projects`) and their directories.
 */
import fs from 'node:fs';
import path from 'node:path';
import { NotFoundError } from '../core/errors.js';
import { createZip, listFiles } from '../core/fsx.js';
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

/**
 * The one rule for what belongs to a project: decides which files are listed, checked, exported and downloaded.
 * Left out are installed packages, the history, runtime data, databases, and files with real settings (`.env`), which
 * hold passwords and keys. `.env.example` only shows which settings exist and stays.
 * @param {string} rel POSIX path relative to the project, of a file or a directory
 * @returns {boolean}
 */
export function isProjectFile(rel) {
  const parts = rel.split('/');
  if (parts[0] === DATA_DIR || parts.some((part) => HIDDEN_NAMES.includes(part))) return false;
  return !parts.some((part) => {
    const name = part.toLowerCase(); // `.ENV` is the same file as `.env` on Windows and macOS
    if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) return true;
    return /\.db(?:-(?:wal|shm|journal))?$/.test(name);
  });
}

/**
 * Files that belong to a project, sorted, as POSIX-relative paths.
 * @param {string} dir
 * @param {{ maxFiles?: number }} [options]
 * @returns {Promise<string[]>}
 */
export function listProjectFiles(dir, options = {}) {
  return listFiles(dir, { filter: isProjectFile, maxFiles: options.maxFiles });
}

/**
 * Pack a project into a ZIP file that can be passed on.
 * @param {string} dir @param {string} outFile
 * @returns {Promise<{ files: number, bytes: number }>}
 */
export function packProject(dir, outFile) {
  return createZip(dir, outFile, { filter: isProjectFile });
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
      if (options.deleteFiles) {
        // Only ever delete inside the projects directory, whatever the row says.
        const dir = path.resolve(current.dir);
        const root = path.resolve(paths.projectsDir) + path.sep;
        if (dir.startsWith(root)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
      db.run("UPDATE projects SET status = 'archived', updated_at = ? WHERE id = ?", [clock.now(), id]);
    },
  };
}
