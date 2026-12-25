// @ts-check
/**
 * The lessons of this installation: built-in ones (files) together with those of people and builds (table `lessons`).
 *
 * A row without a lesson body is an override: it remembers that a built-in lesson was switched off. A row with a body
 * takes the place of a built-in lesson of the same id, which can only happen when an update of AutoForge brings one
 * that was stored here before. A row whose body says only `removed` keeps the name of a deleted lesson, so that the
 * report of an earlier build can still say what it was given; it is no lesson for anything else.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ConflictError, NotFoundError, ValidationError, errorMessage } from '../core/errors.js';
import { toPosix } from '../core/fsx.js';
import { isPlainObject, safeJsonParse, sha256 } from '../core/util.js';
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
 * @typedef {{ type: 'builtin' | 'person' | 'build' | 'program', runId?: string, projectId?: string }} LessonOrigin
 *   `program`: something that used the token of the dashboard, not a person at a screen
 * @typedef {{ lesson: Lesson, status: LessonStatus, origin: LessonOrigin, accepted: boolean, file?: string }} LessonRecord
 *   `accepted`: a person has decided that builds may use it, or it came with AutoForge; stays true when it is switched
 *   off. `file` is the path of a built-in lesson inside the folder of built-in lessons, POSIX style
 * @typedef {{ hash?: string, status?: LessonStatus }} Shown what a person saw when they decided: `lessonHash` of the
 *   text, and the status. A change is refused when either is no longer true
 * @typedef {{ where: string, message: string, id?: string }} SkippedLesson something that was left out because it is
 *   damaged or cannot be read; with `id` when it is a stored lesson, which can be removed
 * @typedef {{ id: string, lesson: string | null, status: LessonStatus, origin: string }} Row
 * @typedef {{
 *   list(options?: { status?: LessonStatus }): LessonRecord[],
 *   get(id: string): LessonRecord | null,
 *   add(lesson: Lesson, options: { origin: LessonOrigin, status?: LessonStatus }): LessonRecord,
 *   setStatus(id: string, status: LessonStatus, options?: { by?: 'person', shown?: Shown }): LessonRecord,
 *   remove(id: string, options?: { shown?: Shown }): void,
 *   nameOf(id: string): { id: string, title: string, status: LessonStatus | 'removed' } | null,
 *   active(): Lesson[],
 *   match(options: MatchOptions): LessonMatch[],
 *   reload(): void,
 *   counts(): Record<LessonStatus, number>,
 *   skipped(): SkippedLesson[],
 * }} LessonStore
 */

/** Migration 2 of src/core/schema.js: once released it stays as it is; a change needs a migration of its own. */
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

export const LESSON_STATUSES = Object.freeze(['proposed', 'active', 'off']);
/** Stored lessons come from these; the others are files. */
const STORED_ORIGINS = ['person', 'build', 'program'];
/** How the body of a row begins that is only the name of a deleted lesson. */
const REMOVED = '{"removed":';
const IS_LESSON = `(lesson IS NULL OR substr(lesson, 1, ${REMOVED.length}) <> '${REMOVED}')`;

/** Changes with every change of the text. @param {Lesson} lesson valid @returns {string} */
export function lessonHash(lesson) {
  return sha256(renderLesson(lesson));
}

/**
 * @param {{ db: Db, builtinDir: string, clock: Clock, logger: Pick<Logger, 'warn'>, onChange?: () => void }} deps
 *   `onChange` is called after every change of the store, once the change is stored; it must not throw, but nothing
 *   is lost when it does
 * @returns {LessonStore}
 */
export function createLessonStore({ db, builtinDir, clock, logger, onChange }) {
  /** Built-in lessons by id. @type {Map<string, { lesson: Lesson, file: string }>} */
  let builtins = new Map();
  /** Built-in files that were left out at the last reading. @type {SkippedLesson[]} */
  let skippedFiles = [];
  /** Damaged rows by id. Rows are read for every build, and the log needs one line about each, not one per reading.
   * @type {Map<string, SkippedLesson>} */
  const skippedRows = new Map();

  /** The change is made; whoever follows it must not be able to turn it into a failure. */
  function changed() {
    try {
      onChange?.();
    } catch (err) {
      logger.warn(`The lessons were changed, but not everything that follows from it was done. ${errorMessage(err)}`);
    }
  }

  function readBuiltins() {
    /** @type {typeof builtins} */
    const found = new Map();
    skippedFiles = [];
    skippedRows.clear();
    /** @param {string} where @param {string} message @param {Record<string, unknown>} details */
    const skip = (where, message, details) => {
      skippedFiles.push({ where, message });
      logger.warn(message, details);
    };
    const files = findLessonFiles(builtinDir, (dir, err) =>
      skip(dir, `Cannot read the folder of built-in lessons ${dir}: ${errorMessage(err)}`, { dir }));
    for (const file of files) {
      const name = toPosix(path.relative(builtinDir, file));
      try {
        const lesson = parseLesson(fs.readFileSync(file, 'utf8'), { file: name });
        const twin = found.get(lesson.id);
        if (twin) throw new ConflictError(`The lesson ${name} has the same id as ${twin.file}`);
        found.set(lesson.id, { lesson, file: name });
      } catch (err) {
        skip(name, `Skipped the built-in lesson ${name}. ${errorMessage(err)}`, { file });
      }
    }
    builtins = found;
  }

  /** @param {string} id @returns {Row | undefined} */
  function findRow(id) {
    return db.get(`SELECT id, lesson, status, origin FROM lessons WHERE id = ? AND ${IS_LESSON}`, [id]);
  }

  /** @param {string} id @returns {{ title: string, hash: string, origin: LessonOrigin } | null} a deleted lesson */
  function findRemoved(id) {
    const row = /** @type {Row | undefined} */ (db.get(`SELECT lesson, origin FROM lessons WHERE id = ? AND NOT ${IS_LESSON}`, [id]));
    const { removed } = safeJsonParse(row?.lesson, /** @type {any} */ ({})) ?? {};
    const origin = /** @type {unknown} */ (safeJsonParse(row?.origin, null));
    if (typeof removed?.title !== 'string' || !isOrigin(origin)) return null;
    return { title: removed.title, hash: String(removed.hash), origin: originOnly(origin) };
  }

  /** @param {string} id @param {Shown} [shown] @throws {ConflictError} when the lesson is not what somebody saw */
  function assertAsShown(id, shown) {
    if (shown?.hash === undefined && shown?.status === undefined) return;
    const record = get(id);
    // A damaged lesson has no text that could have been shown.
    if (!record) return;
    if (shown.status !== undefined && shown.status !== record.status) {
      const now = { proposed: 'waits for a decision', active: 'is in use', off: 'is switched off' }[record.status];
      throw new ConflictError(`Nothing was changed: the lesson "${id}" ${now} by now. Look at it again.`, { id });
    }
    if (shown.hash !== undefined && shown.hash !== lessonHash(record.lesson)) {
      throw new ConflictError(
        `Nothing was changed: the lesson "${id}" has another text now than the one that was shown. Read it again.`, { id },
      );
    }
  }

  /** @param {Row} row with a lesson body @returns {LessonRecord | null} null when it is unreadable */
  function storedRecord(row) {
    const lesson = safeJsonParse(row.lesson, null);
    const origin = /** @type {unknown} */ (safeJsonParse(row.origin, null));
    const { ok, errors } = validateLesson(lesson);
    if (!ok || !isOrigin(origin)) {
      const reason = errors.join('; ') || 'its origin is unreadable';
      const message = `Skipped the stored lesson "${row.id}": ${reason}.`;
      if (skippedRows.get(row.id)?.message !== message) {
        skippedRows.set(row.id, { where: 'database', message, id: row.id });
        logger.warn(message, { id: row.id });
      }
      return null;
    }
    skippedRows.delete(row.id);
    return {
      lesson: /** @type {Lesson} */ (/** @type {unknown} */ (lesson)),
      status: row.status,
      origin: originOnly(origin),
      accepted: origin.type === 'person' || /** @type {{ accepted?: unknown }} */ (origin).accepted === true,
    };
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
      accepted: true,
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
    const all = db.all(`SELECT id, lesson, status, origin FROM lessons WHERE ${IS_LESSON}`);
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

  readBuiltins();

  return {
    get,
    active,

    reload() {
      readBuiltins();
      changed();
    },

    counts() {
      const counts = { proposed: 0, active: 0, off: 0 };
      for (const { status } of readAll().records) counts[status] += 1;
      return counts;
    },

    skipped() {
      const { rows } = readAll();
      return [...skippedFiles, ...[...skippedRows.values()].filter(({ id }) => id !== undefined && rows.has(id))];
    },

    list({ status } = {}) {
      if (status !== undefined) assertStatus(status);
      return readAll().records.filter((record) => status === undefined || record.status === status);
    },

    add(lesson, { origin, status }) {
      if (!isOrigin(origin) || !STORED_ORIGINS.includes(origin.type)) {
        throw new ValidationError(
          `A stored lesson comes from a person, a build or a program: origin.type must be ${STORED_ORIGINS.join(', ')}.`,
        );
      }
      const isPerson = origin.type === 'person';
      const initial = status ?? (isPerson ? 'active' : 'proposed');
      assertStatus(initial);
      if (!isPerson && initial !== 'proposed') {
        throw new ValidationError('Only a person\'s lesson is used at once; others start as "proposed" and wait for one.');
      }
      // Through the file format and back: the same checks and the same white space as for a built-in lesson.
      const clean = parseLesson(renderLesson(lesson));
      const now = clock.now();
      const added = db.tx(() => {
        if (builtins.has(clean.id) || (findRow(clean.id)?.lesson ?? null) !== null) {
          throw new ConflictError(`There already is a lesson "${clean.id}". Choose another id.`, { id: clean.id });
        }
        const before = findRemoved(clean.id);
        // A discarded proposal that is sent again is the same proposal, and keeps saying which build it came from.
        const isSame = !isPerson && before?.hash === lessonHash(clean) && before.origin.type !== 'person';
        const cleanOrigin = isSame ? before.origin : originOnly(origin);
        // REPLACE: an override can be left over from a built-in lesson that no longer exists, or a deleted lesson.
        db.run(
          `INSERT OR REPLACE INTO lessons (id, lesson, status, origin, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [clean.id, JSON.stringify(clean), initial, JSON.stringify(cleanOrigin), now, now],
        );
        return { lesson: clean, status: initial, origin: cleanOrigin, accepted: isPerson };
      });
      changed();
      return added;
    },

    setStatus(id, status, { by, shown } = {}) {
      assertStatus(status);
      const now = clock.now();
      const updated = db.tx(() => {
        assertAsShown(id, shown);
        const row = findRow(id);
        if (row && row.lesson !== null) {
          db.run('UPDATE lessons SET status = ?, updated_at = ? WHERE id = ?', [status, now, id]);
          const origin = /** @type {unknown} */ (safeJsonParse(row.origin, null));
          if (by === 'person' && status === 'active' && isOrigin(origin) && origin.type !== 'person') {
            db.run('UPDATE lessons SET origin = ? WHERE id = ?', [JSON.stringify({ ...origin, accepted: true }), id]);
          }
        } else if (!builtins.has(id)) {
          throw new NotFoundError(`lesson ${id}`);
        } else if (status === 'proposed') {
          throw new ConflictError(`"${id}" is a built-in lesson: it can only be switched "off" or "active".`, { id });
        } else {
          db.run(
            `INSERT INTO lessons (id, lesson, status, origin, created_at, updated_at) VALUES (?, NULL, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE
             SET lesson = NULL, status = excluded.status, origin = excluded.origin, updated_at = excluded.updated_at`,
            [id, status, JSON.stringify({ type: 'builtin' }), now, now],
          );
        }
        const record = get(id);
        if (!record) throw new NotFoundError(`readable lesson ${id}`);
        return record;
      });
      changed();
      return updated;
    },

    remove(id, { shown } = {}) {
      db.tx(() => {
        assertAsShown(id, shown);
        const row = findRow(id);
        if (!row || row.lesson === null) {
          if (!builtins.has(id)) throw new NotFoundError(`lesson ${id}`);
          throw new ConflictError(`"${id}" is a built-in lesson and cannot be removed; switch it off instead.`, { id });
        }
        const record = storedRecord(row);
        if (record) {
          const { lesson, origin } = record;
          const body = JSON.stringify({ removed: { title: lesson.title, hash: lessonHash(lesson) } });
          db.run("UPDATE lessons SET lesson = ?, status = 'off', origin = ?, updated_at = ? WHERE id = ?",
            [body, JSON.stringify(origin), clock.now(), id]);
        } else {
          db.run('DELETE FROM lessons WHERE id = ?', [id]); // damaged: there is no name to keep
        }
      });
      skippedRows.delete(id);
      changed();
    },

    nameOf(id) {
      const record = get(id);
      if (record) return { id, title: record.lesson.title, status: record.status };
      const removed = findRemoved(id);
      return removed && { id, title: removed.title, status: 'removed' };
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
 * @param {(dir: string, err: unknown) => void} onUnreadable
 * @returns {string[]}
 */
function findLessonFiles(dir, onUnreadable) {
  /** @type {fs.Dirent[]} */
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    onUnreadable(dir, err);
    return [];
  }
  return entries
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return findLessonFiles(file, onUnreadable);
      return entry.isFile() && /\.md$/i.test(entry.name) && !/^readme\.md$/i.test(entry.name) ? [file] : [];
    });
}

/** @param {unknown} status */
function assertStatus(status) {
  if (typeof status !== 'string' || !LESSON_STATUSES.includes(status)) {
    throw new ValidationError(`Unknown lesson status "${status}". Use one of: ${LESSON_STATUSES.join(', ')}.`);
  }
}

/** @param {LessonOrigin} origin @returns {LessonOrigin} without what the row remembers beside it */
function originOnly({ type, runId, projectId }) {
  return { type, ...(runId === undefined ? {} : { runId }), ...(projectId === undefined ? {} : { projectId }) };
}

/** @param {unknown} value @returns {value is LessonOrigin} */
function isOrigin(value) {
  if (!isPlainObject(value) || !['builtin', ...STORED_ORIGINS].includes(String(value.type))) return false;
  return [value.runId, value.projectId].every((id) => id === undefined || typeof id === 'string');
}
