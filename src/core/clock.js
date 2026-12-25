// @ts-check
/**
 * Time sources. Everything that depends on the current time takes a `Clock` so tests can control it.
 */
import { ValidationError } from './errors.js';

/** @typedef {import('../types.js').Clock} Clock */

/**
 * The real wall clock.
 * @type {Readonly<Clock>}
 */
export const systemClock = Object.freeze({ now: () => Date.now() });

/**
 * A clock that only moves when told to.
 * @param {number} [startMs] epoch milliseconds; defaults to a fixed instant so tests stay deterministic
 * @returns {Clock & { advance(ms: number): void, set(ms: number): void }}
 */
export function createFakeClock(startMs = 1_700_000_000_000) {
  let current = finite(startMs, 'startMs');
  return {
    now: () => current,
    advance(ms) {
      if (finite(ms, 'ms') < 0) {
        throw new ValidationError(`advance() cannot move a clock backwards (got ${ms}); use set() for that.`);
      }
      current += ms;
    },
    set(ms) {
      current = finite(ms, 'ms');
    },
  };
}

/** @param {number} value @param {string} name @returns {number} */
function finite(value, name) {
  // A NaN clock would poison every timestamp derived from it, far from the mistake that caused it.
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ValidationError(`Fake clock: ${name} must be a finite number, got ${String(value)}.`);
  }
  return value;
}
