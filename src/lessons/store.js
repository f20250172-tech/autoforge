// @ts-check
/**
 * The lessons of this installation: built-in ones (files) together with those of people and builds (table `lessons`).
 *
 * A row without a lesson body is an override: it remembers that a built-in lesson was switched off. A row with a body
 * takes the place of a built-in lesson of the same id, which can only happen when an update of AutoForge brings one
 * that was stored here before.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConflictError, NotFoundError, ValidationError, errorMessage } from '../core/errors.js';
import { toPosix } from '../core/fsx.js';
import { isPlainObject, safeJsonParse } from '../core/util.js';
import { parseLesson, renderLesson, validateLesson } from './format.js';
import { matchLessons } from './match.js';

/**
 * @typedef {import('../types.js').Clock} Clock
 * @typedef {import('../types.js').Db} Db
 * @typedef {import('../types.js').Logger} Logger
 * @typedef {import('./format.js').Lesson} Lesson
 * @typedef {import('./match.js').LessonMatch} LessonMatch
 * @typedef {import('./match.js').MatchOptions} MatchOptions
 * @typedef {'proposed' | 'active' | 'off'} LessonStatus
 * @typedef {{ type: 'builtin' | 'person' | 'build', runId?: string, projectId?: string }} LessonOrigin
 * @typedef {{ lesson: Lesson, status: LessonStatus, origin: LessonOrigin, file?: string }} LessonRecord
 *   `file` is the path of a built-in lesson inside the folder of built-in lessons, POSIX style
 * @typedef {{ id: string, lesson: string | null, status: LessonStatus, origin: string }} Row
 * @typedef {{
 *   list(options?: { status?: LessonStatus }): LessonRecord[],
 *   get(id: string): LessonRecord | null,
 *   add(lesson: Lesson, options: { origin: LessonOrigin, status?: LessonStatus }): LessonRecord,
 *   setStatus(id: string, status: LessonStatus): LessonRecord,
 *   remove(id: string): void,
 *   active(): Lesson[],
 *   match(options: MatchOptions): LessonMatch[],
 *   reload(): void,
 * }} LessonStore
 */

export const LESSONS_TABLE_SQL = /* sql */ `
CREATE TABLE lessons (
  id         TEXT PRIMARY KEY,
  lesson     TEXT,                        -- JSON Lesson; NULL = override of the built-in lesson with this id
  status     TEXT NOT NULL CHECK (status IN ('proposed', 'active', 'off')),
  origin     TEXT NOT NULL,               -- JSON { type: builtin | person | build, runId?, projectId? }
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const STATUSES = ['proposed', 'active', 'off'];

/**
 * @param {{ db: Db, builtinDir: string, clock: Clock, logger: Pick<Logger, 'warn'> }} deps
 * @returns {LessonStore}
 */
export function createLessonStore({ db, builtinDir, clock, logger }) {
  /** Built-in lessons by id. @type {Map<string, { lesson: Lesson, file: string }>} */
  let builtins = new Map();

  function reload() {
    /** @type {typeof builtins} */
    const found = new Map();
    for (const file of findLessonFiles(builtinDir, logger)) {
      const name = toPosix(path.relative(builtinDir, file));
      try {
        const lesson = parseLesson(fs.readFileSync(file, 'utf8'), { file: name });
        const twin = found.get(lesson.id);
        if (twin) throw new ConflictError(`The lesson ${name} has the same id as ${twin.file}`);
        found.set(lesson.id, { lesson, file: name });
      } catch (err) {
        logger.warn(`Skipped the built-in lesson ${name}. ${errorMessage(err)}`, { file });
      }
    }
    builtins = found;
  }

  /** @param {string} id @returns {Row | undefined} */
  function findRow(id) {
    return db.get('SELECT id, lesson, status, origin FROM lessons WHERE id = ?', [id]);
  }

  /** @param {Row} row with a lesson body @returns {LessonRecord | null} null when it is unreadable */
  function storedRecord(row) {
    const lesson = safeJsonParse(row.lesson, null);
    const origin = safeJsonParse(row.origin, null);
    const { ok, errors } = validateLesson(lesson);
    if (!ok || !isOrigin(origin)) {
      const reason = errors.join('; ') || 'its origin is unreadable';
      logger.warn(`Skipped the stored lesson "${row.id}": ${reason}.`, { id: row.id });
      return null;
    }
    return { lesson: /** @type {Lesson} */ (/** @type {unknown} */ (lesson)), status: row.status, origin };
  }

  /** Copies, so that no caller can change a lesson for the others. @param {string} id @param {Row} [row] override */
  function builtinRecord(id, row) {
    const builtin = builtins.get(id);
    if (!builtin) return null;
    /** @type {LessonRecord} */
    const record = {
      lesson: structuredClone(builtin.lesson),
      status: row?.lesson === null && row.status === 'off' ? 'off' : 'active',
      origin: { type: 'builtin' },
      file: builtin.file,
    };
    return record;
  }

  /** @param {string} id @returns {LessonRecord | null} */
  function get(id) {
    const row = findRow(id);
    return (row && row.lesson !== null ? storedRecord(row) : null) ?? builtinRecord(id, row);
  }

  /** @returns {{ rows: Map<string, Row>, records: LessonRecord[] }} */
  function readAll() {
    /** @type {Row[]} */
    const all = db.all('SELECT id, lesson, status, origin FROM lessons');
    const rows = new Map(all.map((row) => [row.id, row]));
    const records = [...new Set([...builtins.keys(), ...rows.keys()])].sort().flatMap((id) => {
      const row = rows.get(id);
      return (row && row.lesson !== null ? storedRecord(row) : null) ?? builtinRecord(id, row) ?? [];
    });
    return { rows, records };
  }

  /** @returns {Lesson[]} */
  function active() {
    const { records } = readAll();
    return records.flatMap((record) => {
      if (record.status === 'active') return record.lesson;
      // A proposal nobody has accepted yet must not silence the built-in lesson it would replace.
      const builtin = record.status === 'proposed' ? builtinRecord(record.lesson.id) : null;
      return builtin ? builtin.lesson : [];
    });
  }

  reload();

  return {
    get,
    active,
    reload,

    list({ status } = {}) {
      if (status !== undefined) assertStatus(status);
      return readAll().records.filter((record) => status === undefined || record.status === status);
    },

    add(lesson, { origin, status }) {
      if (!isOrigin(origin) || origin.type === 'builtin') {
        throw new ValidationError('A stored lesson comes from a person or a build: origin.type must be one of these.');
      }
      const initial = status ?? (origin.type === 'build' ? 'proposed' : 'active');
      assertStatus(initial);
      if (origin.type === 'build' && initial !== 'proposed') {
        throw new ValidationError('A lesson from a build starts as "proposed"; a person activates it with setStatus.');
      }
      // Through the file format and back: the same checks and the same white space as for a built-in lesson.
      const clean = parseLesson(renderLesson(lesson));
      const cleanOrigin = {
        type: origin.type,
        ...(origin.runId === undefined ? {} : { runId: origin.runId }),
        ...(origin.projectId === undefined ? {} : { projectId: origin.projectId }),
      };
      const now = clock.now();
      db.tx(() => {
        if (builtins.has(clean.id) || (findRow(clean.id)?.lesson ?? null) !== null) {
          throw new ConflictError(`There already is a lesson "${clean.id}". Choose another id.`, { id: clean.id });
        }
        // REPLACE: an override can be left over from a built-in lesson that no longer exists.
        db.run(
          `INSERT OR REPLACE INTO lessons (id, lesson, status, origin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [clean.id, JSON.stringify(clean), initial, JSON.stringify(cleanOrigin), now, now],
        );
      });
      return { lesson: clean, status: initial, origin: cleanOrigin };
    },

    setStatus(id, status) {
      assertStatus(status);
      const now = clock.now();
      return db.tx(() => {
        const row = findRow(id);
        if (row && row.lesson !== null) {
          db.run('UPDATE lessons SET status = ?, updated_at = ? WHERE id = ?', [status, now, id]);
        } else if (!builtins.has(id)) {
          throw new NotFoundError(`lesson ${id}`);
        } else if (status === 'proposed') {
          throw new ConflictError(`"${id}" is a built-in lesson: it can only be switched "off" or "active".`, { id });
        } else {
          db.run(
            `INSERT INTO lessons (id, lesson, status, origin, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
            [id, status, JSON.stringify({ type: 'builtin' }), now, now],
          );
        }
        const record = get(id);
        if (!record) throw new NotFoundError(`readable lesson ${id}`);
        return record;
      });
    },

    remove(id) {
      if (db.run('DELETE FROM lessons WHERE id = ? AND lesson IS NOT NULL', [id]).changes > 0) return;
      if (builtins.has(id)) {
        throw new ConflictError(`"${id}" is a built-in lesson and cannot be removed; switch it off instead.`, { id });
      }
      throw new NotFoundError(`lesson ${id}`);
    },

    match(options) {
      return matchLessons(active(), options);
    },
  };
}

/**
 * Every Markdown file below `dir` except README.md, sorted by path. A folder that cannot be read is reported and
 * skipped: AutoForge must start without its lessons rather than not at all.
 * @param {string} dir
 * @param {Pick<Logger, 'warn'>} logger
 * @returns {string[]}
 */
function findLessonFiles(dir, logger) {
  /** @type {fs.Dirent[]} */
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    logger.warn(`Cannot read the folder of built-in lessons ${dir}: ${errorMessage(err)}`, { dir });
    return [];
  }
  return entries
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return findLessonFiles(file, logger);
      return entry.isFile() && /\.md$/i.test(entry.name) && !/^readme\.md$/i.test(entry.name) ? [file] : [];
    });
}

/** @param {unknown} status */
function assertStatus(status) {
  if (typeof status !== 'string' || !STATUSES.includes(status)) {
    throw new ValidationError(`Unknown lesson status "${status}". Use one of: ${STATUSES.join(', ')}.`);
  }
}

/** @param {unknown} value @returns {value is LessonOrigin} */
function isOrigin(value) {
  return isPlainObject(value) && ['builtin', 'person', 'build'].includes(String(value.type));
}
