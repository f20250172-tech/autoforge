// @ts-check
/**
 * In-process publish/subscribe with synchronous delivery.
 */
import { ValidationError } from './errors.js';

/** @typedef {import('../types.js').EventBus} EventBus */
/** @typedef {(topic: string, payload: Record<string, unknown>) => void} Listener */

/**
 * Create an event bus.
 *
 * Patterns: an exact topic (`run.status`), a prefix ending in `.*` (`run.*` matches `run.status` and `run.a.b`, but
 * not `run`), or `*` for everything. Listeners run in subscription order. A listener that throws, or whose promise
 * rejects, is reported through `onError` and affects nobody else. Listeners may emit, subscribe and unsubscribe:
 * a nested event is delivered completely before the outer one continues, a listener added during an event first sees
 * the next one, and a removed listener is not called again.
 * @param {{ onError?: (err: unknown, topic: string) => void }} [options] `onError` defaults to console.error
 * @returns {EventBus}
 */
export function createEventBus(options = {}) {
  const onError = options.onError ?? logToConsole;
  /** One entry per subscription, so subscribing the same function twice gives two independent subscriptions.
   * @type {Set<{ matches: (topic: string) => boolean, listener: Listener }>} */
  const subscriptions = new Set();

  /** @param {unknown} err @param {string} topic */
  function report(err, topic) {
    try {
      onError(err, topic);
    } catch (reporterError) {
      logToConsole(err, topic);
      logToConsole(reporterError, topic);
    }
  }

  return {
    emit(topic, payload) {
      for (const subscription of [...subscriptions]) {
        if (!subscriptions.has(subscription) || !subscription.matches(topic)) continue;
        try {
          // The type says void, but an async listener is easy to pass; its rejection would otherwise end the process.
          const result = /** @type {unknown} */ (subscription.listener(topic, payload));
          if (result instanceof Promise) result.catch((err) => report(err, topic));
        } catch (err) {
          report(err, topic);
        }
      }
    },
    on(pattern, listener) {
      if (typeof listener !== 'function') throw new ValidationError('An event listener must be a function.');
      const subscription = { matches: matcher(pattern), listener };
      subscriptions.add(subscription);
      return () => {
        subscriptions.delete(subscription);
      };
    },
  };
}

/** @param {string} pattern @returns {(topic: string) => boolean} */
function matcher(pattern) {
  if (pattern === '*') return () => true;
  const isPrefix = typeof pattern === 'string' && pattern.endsWith('.*');
  const literal = isPrefix ? pattern.slice(0, -2) : pattern;
  if (typeof literal !== 'string' || literal === '' || literal.includes('*')) {
    // Such a pattern would silently never match.
    throw new ValidationError(
      `Invalid event pattern "${String(pattern)}". Use an exact topic, a prefix such as "run.*", or "*".`,
    );
  }
  return isPrefix ? (topic) => topic.startsWith(`${literal}.`) : (topic) => topic === literal;
}

/** @param {unknown} err @param {string} topic */
function logToConsole(err, topic) {
  console.error(`Event listener for "${topic}" failed:`, err);
}
