// @ts-check
/**
 * Reading what people typed. Every field has one rule; all problems are reported together, each with a message that
 * tells the person what to do.
 *
 *   const input = readFields(body, {
 *     name: field.text({ max: 100 }),
 *     phone: field.phone({ optional: true, country: env.DEFAULT_COUNTRY }),
 *     guests: field.integer({ min: 1, max: 12 }),
 *   });
 */
import { HttpError, validationError } from './errors.js';
import { normalizePhone, phoneProblem } from './phone.js';

/** What is wrong with one field. Caught by `readFields`. */
class Problem extends Error {}

/**
 * @template T
 * @typedef {(value: unknown) => T} Field throws a Problem; `value` is undefined when the field was not sent
 */

/**
 * @template {Record<string, Field<any>>} F
 * @param {unknown} source the `body` or `query` of a request
 * @param {F} fields
 * @returns {{ [K in keyof F]: ReturnType<F[K]> }} exactly these fields; an optional one that is empty is null
 * @throws {HttpError} 400 with a message for every wrong field
 */
export function readFields(source, fields) {
  const data = /** @type {Record<string, unknown>} */ (typeof source === 'object' && source !== null ? source : {});
  /** @type {Record<string, any>} */
  const values = {};
  /** @type {Record<string, string>} */
  const problems = {};
  for (const [name, read] of Object.entries(fields)) {
    try {
      values[name] = read(Object.hasOwn(data, name) ? data[name] : undefined);
    } catch (err) {
      if (!(err instanceof Problem)) throw err;
      problems[name] = err.message;
    }
  }
  if (Object.keys(problems).length > 0) throw validationError(problems);
  return /** @type {any} */ (values);
}

/** Line breaks of Windows and old Macs as "\n". @param {string} text */
const unixLines = (text) => text.replace(/\r\n?/g, '\n');

/** @param {unknown} value @returns {string} trimmed; '' when nothing was sent */
function plain(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') throw new Problem('Please enter a text.');
  return value.toWellFormed().trim();
}

/**
 * @template T @template {boolean} [O=false]
 * @param {{ optional?: O } | undefined} options
 * @param {(text: string) => T} read gets a text that is not empty
 * @param {string} [missing]
 * @returns {Field<O extends true ? T | null : T>}
 */
const typed = (options, read, missing = 'Please fill in this field.') => (value) => {
  const text = plain(value);
  if (text !== '') return read(text);
  if (options?.optional) return /** @type {any} */ (null);
  throw new Problem(missing);
};

const EMAIL = /^[^\s@<>,;:"()[\]\\]{1,64}@[^\s@<>,;:"()[\]\\/]+\.[^\s@<>,;:"()[\]\\/.]{2,}$/;
const WHOLE_NUMBER = /^[+-]?\d{1,16}$/;

/** One rule per kind of field. With `optional: true` an empty field is null instead of a problem. */
export const field = {
  /**
   * @template {boolean} [O=false]
   * @param {{ max?: number, min?: number, multiline?: boolean, optional?: O }} [options] lengths in characters
   */
  text: (options) => typed(options, (raw) => {
    const { max = 200, min = 1, multiline = false } = options ?? {};
    const text = multiline ? unixLines(raw) : raw.replace(/\t/g, ' ');
    if (!multiline && /[\r\n]/.test(text)) throw new Problem('Please write this in one line.');
    if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)) {
      throw new Problem('This contains characters that cannot be used. Please type it again.');
    }
    const { length } = [...text];
    if (length > max) throw new Problem(`Please use at most ${max} characters (now ${length}).`);
    if (length < min) throw new Problem(`Please use at least ${min} characters.`);
    return text;
  }),

  /**
   * In lower case, because people write their own address in different ways.
   * @template {boolean} [O=false]
   * @param {{ optional?: O }} [options]
   */
  email: (options) => typed(options, (text) => {
    const address = text.toLowerCase();
    if (address.length > 254 || !EMAIL.test(address) || address.includes('..') || /@[.-]|\.@|^\./.test(address)
      || /[\u0000-\u001f\u007f-\u009f]/.test(address)) {
      throw new Problem('Please enter an e-mail address such as name@example.com.');
    }
    return address;
  }, 'Please enter your e-mail address.'),

  /**
   * As `+` and digits. A number without country code is refused unless `country` (calling code such as `44`) is known.
   * @template {boolean} [O=false]
   * @param {{ optional?: O, country?: string }} [options]
   */
  phone: (options) => typed(options, (text) => {
    const digits = normalizePhone(text, String(options?.country ?? '').replace(/^\s*(?:\+|00)|\s/g, ''));
    if (digits === null) throw new Problem(phoneProblem(text));
    return `+${digits}`;
  }, 'Please enter your phone number.'),

  /** @template {boolean} [O=false] @param {{ min?: number, max?: number, optional?: O }} [options] */
  integer: (options) => typed(options, (text) => {
    const { min = 0, max = Number.MAX_SAFE_INTEGER } = options ?? {};
    const compact = text.normalize('NFKC').replace(/\s/g, ''); // people type "12 000"
    const number = WHOLE_NUMBER.test(compact) ? Number(compact) : NaN;
    if (Number.isSafeInteger(number) && number >= min && number <= max) return number + 0;
    throw new Problem(max === Number.MAX_SAFE_INTEGER ? `Please enter a whole number, at least ${min}.`
      : `Please enter a whole number from ${min} to ${max}.`);
  }),

  /** @template {boolean} [O=false] @param {readonly string[]} choices @param {{ optional?: O }} [options] */
  oneOf: (choices, options) => typed(options, (text) => {
    if (choices.includes(text)) return text;
    throw new Problem(`Please choose one of these: ${choices.join(', ')}.`);
  }, 'Please choose one.'),

  /**
   * True or false. A box that is not ticked is not sent by a form, so nothing means false.
   * @param {{ mustBeYes?: boolean }} [options]
   */
  yesNo: ({ mustBeYes = false } = {}) => (/** @type {unknown} */ value) => {
    const text = typeof value === 'boolean' ? String(value) : plain(value).toLowerCase();
    if (!/^(|true|false|yes|no|on|off|1|0)$/.test(text)) throw new Problem('Please answer yes or no.');
    const yes = /^(true|yes|on|1)$/.test(text);
    if (mustBeYes && !yes) throw new Problem('Please tick this box to go on.');
    return yes;
  },

  /**
   * A day as `YYYY-MM-DD`, the form in which a date field of a page sends it and in which days can be compared.
   * @template {boolean} [O=false]
   * @param {{ min?: string, max?: string, optional?: O }} [options] first and last day that is accepted
   */
  date: (options) => typed(options, (text) => {
    const time = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : NaN;
    // 2026-02-30 is read as a day in March.
    if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== text) {
      throw new Problem('Please enter a date as year-month-day, for example 2027-03-15.');
    }
    if (options?.min && text < options.min) throw new Problem(`Please choose ${options.min} or a later day.`);
    if (options?.max && text > options.max) throw new Problem(`Please choose ${options.max} or an earlier day.`);
    return text;
  }, 'Please choose a date.'),
};
