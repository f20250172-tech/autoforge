// @ts-check
/**
 * Log lines on stderr. A line never contains the value of something named like a secret, foreign text cannot forge a
 * second line, and logging never throws: it runs inside error handlers.
 */

import { hideVisitor } from './visitor-id.js';

/** @typedef {(message: string, details?: Record<string, unknown>) => void} LogMethod */
/** @typedef {{ info: LogMethod, warn: LogMethod, error: LogMethod }} Log */

const SECRET_NAME = /pass(?:word|wd|phrase)?$|password|secret|token|api[_-]?key|authori[sz]ation|cookie|csrf|^visitor(?:_?id)?$/i;

/** @param {string} text */
const oneLine = (text) => text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,
  (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** @param {string} key @param {unknown} value */
function printable(key, value) {
  if (SECRET_NAME.test(key) && value) return '[hidden]';
  if (typeof value === 'bigint') return String(value);
  return value;
}

/** @param {unknown} err @returns {string} the stack, indented so that it belongs to the line above */
function describeError(err) {
  if (!(err instanceof Error)) return `\n    ${oneLine(String(err))}`;
  const lines = (err.stack ?? `${err.name}: ${err.message}`).split(/\r?\n/).slice(0, 12);
  const cause = err.cause instanceof Error ? `\n    caused by: ${oneLine(err.cause.message)}` : '';
  return lines.map((line) => `\n    ${oneLine(line.trim())}`).join('') + cause;
}

/**
 * @param {{ now?: () => number, write?: (line: string) => unknown }} [options]
 * @returns {Log}
 */
export function createLog({ now = Date.now, write = (line) => process.stderr.write(line) } = {}) {
  /** @param {string} level @returns {LogMethod} */
  const method = (level) => (message, details = {}) => {
    try {
      const { err, ...rest } = details;
      const extra = Object.keys(rest).length > 0 ? ` ${oneLine(JSON.stringify(rest, printable))}` : '';
      const line = `${new Date(now()).toISOString()} ${level} ${oneLine(String(message))}${extra}`;
      write(hideVisitor(`${line}${err === undefined ? '' : describeError(err)}\n`));
    } catch {
      // A detail that cannot be printed, or stderr is gone: the program must go on.
    }
  };
  return { info: method('INFO '), warn: method('WARN '), error: method('ERROR') };
}
