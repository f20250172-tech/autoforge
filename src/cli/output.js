// @ts-check
/**
 * Terminal output: plain text that reads the same in Windows cmd, PowerShell and POSIX terminals.
 *
 * Much of what is printed comes from models, web pages and generated programs. Control characters are removed from
 * every line, so such text cannot move the cursor, rewrite earlier lines or talk to the terminal.
 */
import { formatDuration } from '../core/util.js';

/** @typedef {{ write(text: string): unknown, isTTY?: boolean, columns?: number }} OutStream */
/** @typedef {'bold' | 'dim' | 'red' | 'green' | 'yellow' | 'cyan'} Style */

/**
 * @typedef {object} Column
 * @property {string} title
 * @property {(row: any) => unknown} value
 * @property {boolean} [fixed] never shortened (ids that people copy)
 */

const STYLES = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, cyan: 36 };
const SGR = /\x1b\[\d{1,2}m/g;
const MIN_COLUMN = 8;
const WIDE = new RegExp(
  '[\\u1100-\\u115f\\u2e80-\\ua4cf\\uac00-\\ud7a3\\uf900-\\ufaff\\ufe30-\\ufe6f\\uff00-\\uff60\\uffe0-\\uffe6]'
    + '|\\p{Extended_Pictographic}',
  'u',
);
/** @type {Array<[RegExp, string]>} */
const TYPOGRAPHY = [
  [/[\u2013\u2014\u2212]/g, '-'], [/\u2026/g, '...'], [/[\u201c\u201d\u201e]/g, '"'], [/[\u2018\u2019]/g, "'"],
  [/\u2022/g, '*'], [/\u2192/g, '->'], [/\u00a0/g, ' '], [/\u2713|\u2714/g, 'ok'], [/\u2717|\u2718/g, 'x'],
];

/**
 * Remove escape sequences, control characters and text-direction overrides. Line breaks and tabs stay.
 * @param {string} text
 */
export function cleanText(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)?|[ -/]*[0-~])/g, '')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '');
}

/** One line, whatever is in it. @param {unknown} value */
export function oneLine(value) {
  return cleanText(value === null || value === undefined ? '' : String(value)).replace(/\s+/g, ' ').trim();
}

/** @param {string} text @returns {number} columns; East Asian and emoji characters take two */
export function displayWidth(text) {
  let width = 0;
  for (const char of text.replace(SGR, '')) {
    if (/\p{M}/u.test(char)) continue;
    width += WIDE.test(char) ? 2 : 1;
  }
  return width;
}

/** @param {string} text @param {number} width */
export function fit(text, width) {
  if (displayWidth(text) <= width) return text;
  let out = '';
  for (const char of text) {
    if (displayWidth(out + char) > width - 3) break;
    out += char;
  }
  return `${out.trimEnd()}...`;
}

/** Lines that end between two words. @param {string} text @param {number} width @returns {string[]} */
export function wrap(text, width) {
  /** @type {string[]} */
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && displayWidth(line) + 1 + displayWidth(word) > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === '' ? word : `${line} ${word}`;
    }
  }
  return [...lines, line];
}

/** @param {string} text @param {number} width */
const pad = (text, width) => text + ' '.repeat(Math.max(0, width - displayWidth(text)));

/**
 * @param {Column[]} columns @param {readonly any[]} rows @param {number} maxWidth Infinity: nothing is shortened
 * @returns {string[]} header and rows
 */
export function formatTable(columns, rows, maxWidth) {
  const cells = rows.map((row) => columns.map((column) => oneLine(column.value(row))));
  const widths = columns.map((c, i) => Math.max(displayWidth(c.title), ...cells.map((row) => displayWidth(row[i]))));
  const gaps = 2 * (columns.length - 1);
  for (let extra = widths.reduce((a, b) => a + b, gaps) - maxWidth; extra > 0; extra--) {
    let widest = -1;
    columns.forEach((c, i) => {
      if (!c.fixed && widths[i] > MIN_COLUMN && (widest === -1 || widths[i] > widths[widest])) widest = i;
    });
    if (widest === -1) break; // too narrow: let the terminal wrap instead of hiding ids
    widths[widest]--;
  }
  /** @param {string[]} row */
  const line = (row) => row.map((cell, i) => pad(fit(cell, widths[i]), widths[i])).join('  ').trimEnd();
  return [line(columns.map((c) => c.title)), ...cells.map(line)];
}

/** @param {number} ms */
export function formatTime(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  /** @param {number} n */
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** @param {number} ms @param {boolean} [seconds] */
export function formatClock(ms, seconds = false) {
  const d = new Date(ms);
  const parts = seconds ? [d.getHours(), d.getMinutes(), d.getSeconds()] : [d.getHours(), d.getMinutes()];
  return parts.map((n) => String(n).padStart(2, '0')).join(':');
}

/** @param {number} at @param {number} now @returns {string} such as `14:05 (in 12 min 3 s)` */
export function formatWhen(at, now) {
  const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
  return `${sameDay ? formatClock(at) : formatTime(at)} (in ${formatDuration(Math.max(0, at - now))})`;
}

/** @param {Record<string, string | undefined>} env @param {NodeJS.Platform} platform */
function showsUnicode(env, platform) {
  if (platform === 'win32') return Boolean(env.WT_SESSION || env.TERM_PROGRAM === 'vscode');
  return platform === 'darwin' || /utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '');
}

/**
 * @param {{ stdout: OutStream, stderr: OutStream, env: Record<string, string | undefined>, json?: boolean,
 *   quiet?: boolean, platform?: NodeJS.Platform }} options
 */
export function createOutput({ stdout, stderr, env, json = false, quiet = false, platform = process.platform }) {
  const color = stdout.isTTY === true && !env.NO_COLOR && env.TERM !== 'dumb';
  const unicode = showsUnicode(env, platform);
  const width = stdout.isTTY === true && Number(stdout.columns) > 0 ? Math.max(40, Number(stdout.columns)) : Infinity;

  /** @param {OutStream} stream @param {string} text @param {Style} [style] */
  function write(stream, text, style) {
    let safe = cleanText(text);
    if (!unicode) for (const [pattern, plain] of TYPOGRAPHY) safe = safe.replace(pattern, plain);
    stream.write(`${style && color ? `\x1b[${STYLES[style]}m${safe}\x1b[0m` : safe}\n`);
  }

  return {
    isJson: json,
    isQuiet: quiet,
    /** Text columns available; Infinity when the output is not a terminal. */
    width,
    /** A result. Not printed in JSON mode. @param {string} [text] @param {Style} [style] */
    print(text = '', style) {
      if (!json) write(stdout, text, style);
    },
    /**
     * Progress, hints and explanations. Not printed with --quiet or --json.
     * @param {string} [text] @param {Style} [style]
     */
    info(text = '', style) {
      if (!json && !quiet) write(stdout, text, style);
    },
    /** @param {string} text */
    warn(text) {
      write(stderr, `Note: ${text}`);
    },
    /** @param {string} text */
    error(text) {
      write(stderr, text);
    },
    /** Prints `value` in JSON mode. @param {unknown} value @returns {boolean} whether it did */
    json(value) {
      if (json) stdout.write(`${JSON.stringify(value, null, 2)}\n`);
      return json;
    },
    /** One JSON value per line, for output that keeps coming. @param {unknown} value */
    jsonLine(value) {
      if (json) stdout.write(`${JSON.stringify(value)}\n`);
    },
    /**
     * @param {Column[]} columns @param {readonly any[]} rows @param {string} [empty] printed instead of an empty table
     */
    table(columns, rows, empty = 'Nothing here yet.') {
      if (json) return;
      if (rows.length === 0) {
        write(stdout, empty);
        return;
      }
      const [header, ...lines] = formatTable(columns, rows, width);
      write(stdout, header, 'bold');
      for (const line of lines) write(stdout, line);
    },
  };
}

/** @typedef {ReturnType<typeof createOutput>} Output */
