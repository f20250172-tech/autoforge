// @ts-check
/**
 * The backlog: work waiting to be turned into runs by the scheduler, one item at a time (ARCHITECTURE.md §13).
 */
import { NotFoundError, ValidationError, errorMessage } from '../core/errors.js';
import { newId, safeJsonParse } from '../core/util.js';

/** @typedef {import('../types.js').BacklogItem} BacklogItem */
/** @typedef {import('../types.js').BacklogStore} BacklogStore */

/** @type {readonly BacklogItem['status'][]} */
const STATUSES = ['pending', 'started', 'done', 'failed', 'skipped'];
/** rowid settles ties: ids are random within one millisecond. */
const FEED_ORDER = 'ORDER BY priority DESC, created_at ASC, rowid ASC';

/**
 * @param {{ db: import('../types.js').Db, clock: import('../types.js').Clock }} deps
 * @returns {BacklogStore}
 */
export function createBacklogStore({ db, clock }) {
  /** @param {string} id */
  function get(id) {
    const row = db.get('SELECT * FROM backlog WHERE id = ?', [id]);
    return row ? toItem(row) : undefined;
  }

  return {
    add(item) {
      const now = clock.now();
      const id = newId('blg', now);
      db.run(
        `INSERT INTO backlog (id, title, kind, input, status, priority, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
        [id, asText(item.title, 'title'), asText(item.kind ?? 'build', 'kind'), asJson(item.input),
          asPriority(item.priority ?? 0), now, now],
      );
      return /** @type {BacklogItem} */ (get(id));
    },

    list(filter = {}) {
      const statuses = filter.status ?? [];
      const where = statuses.length > 0 ? `WHERE status IN (${statuses.map(() => '?').join(', ')})` : '';
      return db.all(`SELECT * FROM backlog ${where} ${FEED_ORDER}`, [...statuses]).map(toItem);
    },

    get,

    update(id, patch) {
      return db.tx(() => {
        const current = get(id);
        if (!current) throw new NotFoundError(`backlog item ${id}`);
        const { title, status, priority, note, runId, input } = patch;
        if (status !== undefined && !STATUSES.includes(status)) {
          throw new ValidationError(`Unknown backlog status "${status}". Use one of: ${STATUSES.join(', ')}.`);
        }
        db.run(
          `UPDATE backlog SET title = ?, status = ?, priority = ?, note = ?, run_id = ?, input = ?, updated_at = ?
           WHERE id = ?`,
          [
            title === undefined ? current.title : asText(title, 'title'),
            status ?? current.status,
            priority === undefined ? current.priority : asPriority(priority),
            note === undefined ? current.note : String(note),
            runId === undefined ? current.runId : runId,
            asJson(input === undefined ? current.input : input),
            clock.now(),
            id,
          ],
        );
        return /** @type {BacklogItem} */ (get(id));
      });
    },

    /** Removes the item only: a run that was already started from it goes on. */
    remove(id) {
      if (db.run('DELETE FROM backlog WHERE id = ?', [id]).changes === 0) throw new NotFoundError(`backlog item ${id}`);
    },

    next() {
      const row = db.get(`SELECT * FROM backlog WHERE status = 'pending' ${FEED_ORDER} LIMIT 1`);
      return row ? toItem(row) : undefined;
    },
  };
}

/** @param {any} row @returns {BacklogItem} */
function toItem(row) {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    input: safeJsonParse(row.input, {}),
    status: row.status,
    priority: row.priority,
    runId: row.run_id ?? null,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** @param {unknown} value @param {string} field @returns {string} */
function asText(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new ValidationError(`A backlog item needs a ${field}.`);
  return value.trim();
}

/** @param {unknown} value @returns {number} */
function asPriority(value) {
  if (!Number.isSafeInteger(value)) throw new ValidationError('The priority of a backlog item must be a whole number.');
  return /** @type {number} */ (value);
}

/** @param {unknown} value @returns {string} */
function asJson(value) {
  let text;
  try {
    text = JSON.stringify(value ?? {});
  } catch (err) {
    throw new ValidationError(`The input of a backlog item must be JSON: ${errorMessage(err)}`);
  }
  if (text === undefined) throw new ValidationError(`The input of a backlog item must be JSON, got a ${typeof value}.`);
  return text;
}
