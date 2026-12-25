// @ts-check
/** Prepared answers, for handlers that need another status, headers, or something else than JSON. */
import { csv, safeFileName } from './text.js';

/** Made by `reply()`. A class, so that data which happens to have a `status` is never taken for an answer. */
export class Reply {
  /** @param {number} status @param {unknown} body @param {Record<string, string | string[]>} headers */
  constructor(status, body, headers) {
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}

/**
 * `return reply(201, { id })`, `return reply(303, '', { Location: '/thanks.html' })`,
 * `return reply(200, html, { 'Content-Type': 'text/html; charset=utf-8' })`
 * @param {number} status
 * @param {unknown} [body] an object is sent as JSON, a text as plain text unless a Content-Type says otherwise
 * @param {Record<string, string | string[]>} [headers]
 */
export function reply(status, body = '', headers = {}) {
  if (!Number.isInteger(status) || status < 200 || status > 599) {
    throw new TypeError('reply(status, body, headers) needs the status first, for example reply(201, { id })');
  }
  return new Reply(status, body, headers);
}

/**
 * A CSV file that the browser saves.
 * @param {string} name for example `appointments.csv`
 * @param {Parameters<typeof csv>[0]} rows see `csv`
 */
export function csvFile(name, rows) {
  return reply(200, csv(rows), {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${safeFileName(name)}"`,
  });
}
