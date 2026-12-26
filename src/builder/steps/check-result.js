// @ts-check
/** How a check that code has made is written down. */

/** @typedef {import('../../types.js').CheckResult} CheckResult */
/** @typedef {import('../../types.js').Failure} Failure */

/**
 * @param {string} name @param {number} started @param {Failure[]} failures @param {string} [passed] output when it passed
 * @returns {CheckResult}
 */
export function checkOf(name, started, failures, passed = '') {
  const ok = failures.length === 0;
  return {
    name, ok, skipped: false, exitCode: ok ? 0 : 1, timedOut: false, durationMs: Date.now() - started,
    output: ok ? passed : failures.map((f) => f.title).join('\n').slice(0, 3000),
  };
}

/** A check that could not be made. It never counts as passed. @param {string} name @param {string} reason @returns {CheckResult} */
export function notChecked(name, reason) {
  return { name, ok: false, skipped: true, exitCode: null, timedOut: false, durationMs: 0, output: '', reason };
}
