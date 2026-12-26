// @ts-check
/**
 * What the tests saw the routes take and answer: one line of JSON for each answer, with the names of the fields and never
 * their values. lib/testing.js writes it when AutoForge asks for it, lib/describe.js reads it.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * @typedef {{ method: string, pattern: string, status: number, fields: string, takes?: string, page?: true }} RecordLine
 *   `takes`: the fields that were sent, of a request that was not refused; `page`: a page in a browser asked, and not the test itself
 */

/** A name that somebody wrote in the code. Others can be data, such as the counts by e-mail address of `{ … }`. */
const NAME = /^[A-Za-z_$][\w$]{0,39}$/;
const MAX_NAMES = 40;
const MAX_DEPTH = 3;
const MAX_ENTRIES = 50;

/** @param {any} value data of JSON @param {number} depth @returns {string} */
function describe(value, depth) {
  if (Array.isArray(value)) {
    const entries = value.slice(0, MAX_ENTRIES).filter((one) => typeof one === 'object' && one && !Array.isArray(one));
    // Entries of one list can have different fields.
    return entries.length === 0 ? '[]' : `[${describe(Object.assign({}, ...entries), depth)}]`;
  }
  if (typeof value !== 'object' || value === null) return '';
  const names = Object.keys(value);
  if (names.length === 0) return '{}';
  if (depth > MAX_DEPTH || names.length > MAX_NAMES || !names.every((name) => NAME.test(name))) return '{ … }';
  return `{ ${names.map((name) => {
    const inside = describe(value[name], depth + 1);
    return inside === '' ? name : `${name}: ${inside}`;
  }).join(', ')} }`;
}

/**
 * The names of the fields of an answer: `{ id, code, status }`, `[{ id, name }]` or `{ orders: [{ id }], total }`. A list
 * without entries, or of texts and numbers, is `[]`.
 * @param {unknown} body what the handler returned @returns {string} '' for a text, a download or nothing
 */
export function fieldsOf(body) {
  if (typeof body !== 'object' || body === null || body instanceof Uint8Array) return '';
  return describe(JSON.parse(JSON.stringify(body)), 1);
}

/**
 * The names of the fields that a request brought. One that was refused does not tell what the route takes.
 * @param {number} status of its answer @param {unknown} sent
 * @returns {{ takes?: string }} nothing when it brought none
 */
export function takenBy(status, sent) {
  const takes = status >= 200 && status < 400 ? fieldsOf(sent) : '';
  return takes === '' || takes === '{}' ? {} : { takes };
}

/** @param {string} file @param {RecordLine} line */
export function appendRecord(file, line) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
}

/** @param {string} folder @returns {RecordLine[]} all lines of all files; a line that was cut off is left out */
export function readRecord(folder) {
  return fs.readdirSync(folder).filter((name) => name.endsWith('.jsonl')).sort()
    .flatMap((name) => fs.readFileSync(path.join(folder, name), 'utf8').split('\n'))
    .flatMap((line) => {
      try {
        return line === '' ? [] : [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}
