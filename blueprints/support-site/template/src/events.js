// @ts-check
/**
 * In-process event bus (SPEC §4 "Bus events").
 *
 * `emit` never throws and never waits: a broken listener must not fail the visitor's request that caused the event.
 * With a database attached every event is first appended to `event_log`, which feeds digests and the activity feed.
 * Emit after a transaction has committed, never inside it.
 */
import { redact } from './log.js';
import { errorMessage } from './util.js';

/** @typedef {import('./db.js').Db} Db */
/** @typedef {(payload: any, type: string) => void | Promise<void>} EventListener */

/**
 * @typedef {object} EventBus
 * @property {(type: string, fn: EventListener) => () => void} on   `*` receives every event; returns an unsubscribe function
 * @property {(type: string, payload?: any) => void} emit
 * @property {(db: Db | null) => void} attachDb                      start (or stop) writing events to `event_log`
 * @property {() => Promise<void>} idle                              resolves when no asynchronous listener is running
 */

const MAX_PAYLOAD_CHARS = 20_000;

/** Rows kept in `event_log`. */
export const EVENT_LOG_KEEP = 5000;

/**
 * @param {{ log: import('./log.js').Logger, clock?: { now(): number }, db?: Db }} options
 * @returns {EventBus}
 */
export function createEventBus({ log, clock = Date, db }) {
  /** @type {Map<string, Set<EventListener>>} */
  const listeners = new Map();
  /** @type {Set<Promise<void>>} */
  const running = new Set();
  /** @type {Db | null} */
  let store = db ?? null;

  /** @param {string} type @param {unknown} payload */
  const record = (type, payload) => {
    if (!store?.isOpen) return;
    try {
      let json = JSON.stringify(redact(payload ?? {}));
      if (json.length > MAX_PAYLOAD_CHARS) json = JSON.stringify({ truncated: true, chars: json.length });
      store.run('INSERT INTO event_log (type, payload, ts) VALUES (?, ?, ?)', type, json, clock.now());
    } catch (err) {
      log.error('Could not write to the event log', { type, err });
    }
  };

  /** @param {EventListener} fn @param {string} type @param {unknown} payload */
  const call = (fn, type, payload) => {
    /** @param {unknown} err */
    const failed = (err) => log.error(`A listener for "${type}" failed: ${errorMessage(err)}`, { err });
    try {
      const result = fn(payload, type);
      if (typeof result?.then === 'function') {
        const pending = Promise.resolve(result).catch(failed).finally(() => running.delete(pending));
        running.add(pending);
      }
    } catch (err) {
      failed(err);
    }
  };

  return {
    on(type, fn) {
      const set = listeners.get(type) ?? new Set();
      listeners.set(type, set);
      set.add(fn);
      return () => {
        set.delete(fn);
      };
    },
    emit(type, payload = {}) {
      record(type, payload);
      // Copied first, so listeners may subscribe or unsubscribe while the event is being delivered.
      for (const fn of [...(listeners.get(type) ?? []), ...(listeners.get('*') ?? [])]) call(fn, type, payload);
    },
    attachDb(next) {
      store = next;
    },
    async idle() {
      while (running.size > 0) await Promise.allSettled([...running]);
    },
  };
}

/**
 * Delete all but the newest `keep` rows of `event_log`.
 * @param {Db} db
 * @param {number} [keep]
 * @returns {number} deleted rows
 */
export function pruneEventLog(db, keep = EVENT_LOG_KEEP) {
  return db.run(
    'DELETE FROM event_log WHERE id <= (SELECT id FROM event_log ORDER BY id DESC LIMIT 1 OFFSET ?)',
    keep,
  ).changes;
}
