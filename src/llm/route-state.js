// @ts-check
/**
 * What is remembered about a route (a provider with one of its models): how long it rests, and why. Table
 * `llm_route_state`; a row disappears when its provider is changed or when the model answers a test.
 *
 * "The provider does not offer this model" is believed only when a second request, at least ten minutes after the first,
 * gets the same answer. Until then the route rests for those ten minutes, afterwards for a day at a time.
 */
import { LlmModelGoneError } from '../core/errors.js';
import { safeJsonParse } from '../core/util.js';

/** @typedef {import('../types.js').Db} Db */
/** @typedef {import('../types.js').Clock} Clock */
/**
 * `gone_once`: said once that it does not offer the model; `gone`: said it again; `missing`: a local server does not
 * have it; null: any other reason to rest, or none.
 * @typedef {'gone_once' | 'gone' | 'missing' | null} ModelState
 */
/**
 * @typedef {object} RouteState
 * @property {number} cooldownUntil
 * @property {number} failures
 * @property {string | null} lastError the provider's words
 * @property {string | null} disabledReason
 * @property {number} changedAt when it was last asked: a rest begins with an answer
 * @property {ModelState} model
 * @property {number | null} firstGoneAt
 */
/**
 * What a person is told about a route that is not used at the moment.
 * @typedef {{ state: 'gone_once' | 'gone' | 'missing' | 'resting' | 'disabled', until: number | null, text: string }} RouteNote
 */

export const GONE_CHECK_MS = 10 * 60_000;
export const GONE_REST_MS = 24 * 3600_000;

/** Both states of a model that the provider says it does not offer. @param {ModelState} model */
const isGone = (model) => model === 'gone_once' || model === 'gone';

/** @param {{ db: Db, clock: Clock }} deps */
export function createRouteStates({ db, clock }) {
  /** @param {string} key @returns {RouteState} */
  function read(key) {
    const row = db.get('SELECT * FROM llm_route_state WHERE route_key = ?', [key]);
    // The state of the model shares a column with the words, because the table has none for it.
    const stored = /** @type {string | null} */ (row?.last_error ?? null);
    const marked = stored?.startsWith('{"model":') ? safeJsonParse(stored, /** @type {any} */ (null)) : null;
    return {
      cooldownUntil: Number(row?.cooldown_until ?? 0),
      failures: Number(row?.consecutive_failures ?? 0),
      lastError: marked ? String(marked.text) : stored,
      disabledReason: /** @type {string | null} */ (row?.disabled_reason ?? null),
      changedAt: Number(row?.updated_at ?? 0),
      model: marked?.model ?? null,
      firstGoneAt: isGone(marked?.model) ? Number(marked.firstGoneAt) : null,
    };
  }

  /**
   * @param {string} key
   * @param {{ cooldownUntil: number, failures: number, lastError: string | null, disabledReason: string | null,
   *   model?: ModelState, firstGoneAt?: number | null, ok?: boolean }} s
   */
  function write(key, s) {
    const now = clock.now();
    const error = s.model ? JSON.stringify({ model: s.model, firstGoneAt: s.firstGoneAt ?? null, text: s.lastError }) : s.lastError;
    db.run(
      `INSERT INTO llm_route_state (route_key, cooldown_until, consecutive_failures, last_error, last_ok_at, disabled_reason, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (route_key) DO UPDATE SET cooldown_until = excluded.cooldown_until,
         consecutive_failures = excluded.consecutive_failures, last_error = excluded.last_error,
         last_ok_at = COALESCE(excluded.last_ok_at, llm_route_state.last_ok_at),
         disabled_reason = excluded.disabled_reason, updated_at = excluded.updated_at`,
      [key, s.cooldownUntil, s.failures, error, s.ok ? now : null, s.disabledReason, now],
    );
  }

  return {
    read,
    /** @param {string} key */
    succeeded(key) {
      write(key, { cooldownUntil: 0, failures: 0, lastError: null, disabledReason: null, ok: true });
    },
    /** @param {string} key @param {string} message */
    disable(key, message) {
      write(key, { ...read(key), model: null, lastError: message, disabledReason: message });
    },
    /**
     * @param {string} key @param {unknown} err @param {(failures: number) => number} cooldownFor for anything but a
     *   model that is gone
     * @returns {number} until when the route rests
     */
    failed(key, err, cooldownFor) {
      const now = clock.now();
      const before = read(key);
      const failures = before.failures + 1;
      const entry = { failures, lastError: err instanceof Error ? err.message : String(err), disabledReason: null };
      if (!(err instanceof LlmModelGoneError)) {
        const cooldownUntil = now + cooldownFor(failures);
        write(key, { ...entry, cooldownUntil, model: isModelMissing(err) ? 'missing' : null });
        return cooldownUntil;
      }
      // A clock that was set back must not make the first answer lie in the future for ever.
      const firstGoneAt = Math.min(before.firstGoneAt ?? now, now);
      const isConfirmed = now - firstGoneAt >= GONE_CHECK_MS;
      const cooldownUntil = isConfirmed ? now + GONE_REST_MS : firstGoneAt + GONE_CHECK_MS;
      write(key, { ...entry, cooldownUntil, model: isConfirmed ? 'gone' : 'gone_once', firstGoneAt });
      return cooldownUntil;
    },
    /** End the rest of one route, or of every route of a provider. @param {string} providerId @param {string} [model] */
    clear(providerId, model) {
      if (model !== undefined) db.run('DELETE FROM llm_route_state WHERE route_key = ?', [`${providerId}|${model}`]);
      else db.run("DELETE FROM llm_route_state WHERE route_key LIKE ? ESCAPE '\\'", [`${providerId.replace(/[%_\\]/g, '\\$&')}|%`]);
    },
  };
}

/** Whether a local server said that it does not have the model. @param {unknown} err */
export function isModelMissing(err) {
  return /** @type {any} */ (err)?.details?.modelMissing === true;
}

/**
 * @param {RouteState} state @param {number} now
 * @returns {RouteNote | null} null when the route may be used
 */
export function noteOf(state, now) {
  if (state.disabledReason) {
    return { state: 'disabled', until: null, text: 'refused by the provider; not used until a test in which it answers, or until the key or address is changed' };
  }
  if (state.cooldownUntil <= now) return null;
  const until = state.cooldownUntil;
  const at = clockText(until, now);
  if (state.model === 'gone_once') {
    return { state: 'gone_once', until, text: `the provider answered that it does not offer this model; asking once more at ${at}` };
  }
  if (state.model === 'gone') return { state: 'gone', until, text: `the provider does not offer this model; it rests until ${at}` };
  if (state.model === 'missing') return { state: 'missing', until, text: `not installed on the server; asking again from ${at}` };
  return { state: 'resting', until, text: `rests until ${at}` };
}

/** `14:05`, with the date when it is not today. @param {number} at @param {number} now */
export function clockText(at, now) {
  const day = (/** @type {number} */ ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const time = new Date(at).toTimeString().slice(0, 5);
  return day(at) === day(now) ? time : `${day(at)} ${time}`;
}
