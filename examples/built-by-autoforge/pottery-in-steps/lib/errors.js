// @ts-check
/** Errors that become an answer to the visitor. Every other error is logged and answered with a plain 500. */

/**
 * Thrown by a handler to answer with an error. The message is shown to people: say what is wrong and what they can do,
 * and never put internals into it.
 */
export class HttpError extends Error {
  /**
   * @param {number} status 400 to 599
   * @param {string} message
   * @param {{ fields?: Record<string, string>, code?: string, headers?: Record<string, string>,
   *   cause?: unknown }} [more] `fields`: message per form field; `code`: for programs that must tell two errors of one
   *   status apart
   */
  constructor(status, message, more = {}) {
    if (!Number.isInteger(status) || status < 400 || status > 599) {
      throw new TypeError(`HttpError(status, message) needs a status from 400 to 599, not ${String(status)}`);
    }
    super(message, more.cause === undefined ? undefined : { cause: more.cause });
    this.name = 'HttpError';
    this.status = status;
    this.fields = more.fields;
    this.code = more.code;
    this.headers = more.headers ?? {};
  }
}

/**
 * 400 with one message per wrong field, for example `throw validationError({ day: 'We are closed on that day.' })`.
 * @param {Record<string, string>} fields
 * @param {string} [message]
 */
export function validationError(fields, message = 'Please check the marked fields.') {
  return new HttpError(400, message, { fields });
}

/** Read from every object by the language and by tools; that one of these is missing is no mistake of the project. */
const PROBES = new Set(['then', 'catch', 'toJSON', 'inspect', 'length', 'size', 'nodeType', 'asymmetricMatch',
  '$$typeof', 'name', 'message', 'stack', 'code', 'cause']);

/**
 * `console.log`, `assert` and the like look for more names, others in each version. `assert` turns the stack off
 * meanwhile, so a reader that cannot be told counts as one of them.
 */
const isReadByNode = () => {
  const reader = String(new Error().stack).split('\n')[3]; // after the message, this function and the trap
  return reader === undefined || /^\s+at (?:.*\()?node:/.test(reader);
};

/**
 * A prototype that answers the read of a property that does not exist with a readable error. Otherwise
 * `router.handlers.get(…)` only says "Cannot read properties of undefined (reading 'get')".
 * @param {string} what for example `router` @param {string[]} names what the project can use @param {string} [hint]
 * @returns {object}
 */
export const namesWhatExists = (what, names, hint = '') => new Proxy(Object.prototype, {
  get(target, key, receiver) {
    if (typeof key === 'symbol' || key in target || PROBES.has(key) || isReadByNode()) {
      return Reflect.get(target, key, receiver);
    }
    throw new TypeError(`${what}.${key} does not exist. A ${what} has: ${names.join(', ')}.${hint}`);
  },
});

/** @param {unknown} err @returns {string} one line about anything that was thrown */
export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}
