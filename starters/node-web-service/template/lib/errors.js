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

/** @param {unknown} err @returns {string} one line about anything that was thrown */
export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}
