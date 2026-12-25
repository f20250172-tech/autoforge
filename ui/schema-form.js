// @ts-check
/**
 * Turns the JSON Schema of a question or a workflow input into form fields, and the typed text back into JSON.
 * Pure; the form itself is components/schema-fields.js. The server validates again.
 */
import { humanize } from './format.js';

/**
 * @typedef {object} Field
 * @property {string} name property name
 * @property {string} label
 * @property {string} description
 * @property {'string' | 'number' | 'integer' | 'boolean' | 'enum'} type
 * @property {boolean} required
 * @property {unknown} default
 * @property {unknown[]} options for `enum`
 * @property {number} [min]
 * @property {number} [max]
 * @property {number} [minLength]
 * @property {number} [maxLength]
 * @property {string} [pattern]
 * @property {boolean} multiline
 */

/**
 * @param {any} schema
 * @returns {Field[] | null} null when the schema has something a simple form cannot express; use raw JSON then
 */
export function fieldsFromSchema(schema) {
  if (!isObject(schema) || (schema.type !== undefined && schema.type !== 'object')) return null;
  if (schema.anyOf || schema.oneOf || !isObject(schema.properties)) return null;
  const required = Array.isArray(schema.required) ? schema.required : [];
  // A required property without a definition could not be filled in.
  if (required.some((/** @type {string} */ name) => !Object.hasOwn(schema.properties, name))) return null;
  /** @type {Field[]} */
  const fields = [];
  for (const [name, property] of Object.entries(schema.properties)) {
    const type = fieldType(property);
    if (type === null) return null;
    fields.push({
      name,
      type,
      label: typeof property.title === 'string' && property.title ? property.title : humanize(name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()),
      description: typeof property.description === 'string' ? property.description : '',
      required: required.includes(name),
      default: property.const ?? property.default,
      options: type === 'enum' ? (property.enum ?? [property.const]) : [],
      min: numberOrNone(property.minimum),
      max: numberOrNone(property.maximum),
      minLength: numberOrNone(property.minLength),
      maxLength: numberOrNone(property.maxLength),
      pattern: typeof property.pattern === 'string' ? property.pattern : undefined,
      multiline: type === 'string' && (property.maxLength === undefined ? /text|body|message|description|request|notes?|comment/i.test(name) : property.maxLength > 200),
    });
  }
  return fields;
}

/** @param {any} property @returns {Field['type'] | null} */
function fieldType(property) {
  if (!isObject(property) || property.anyOf || property.oneOf) return null;
  if (property.const !== undefined && property.const !== null && typeof property.const !== 'object') return 'enum';
  if (Array.isArray(property.enum)) {
    return property.enum.length > 0 && property.enum.every((/** @type {unknown} */ v) => v === null || typeof v !== 'object') ? 'enum' : null;
  }
  const types = (Array.isArray(property.type) ? property.type : [property.type]).filter((/** @type {string} */ t) => t !== 'null');
  if (types.length !== 1) return null;
  return ['string', 'number', 'integer', 'boolean'].includes(types[0]) ? types[0] : null;
}

/**
 * @param {Field[]} fields
 * @param {Record<string, string | boolean>} raw text of each control; the index of the option for `enum`; a boolean for checkboxes
 * @returns {{ value: Record<string, unknown>, errors: Record<string, string> }}
 */
export function readFields(fields, raw) {
  /** @type {Array<[string, unknown]>} */
  const entries = [];
  /** @type {Record<string, string>} */
  const errors = Object.create(null);
  for (const field of fields) {
    const input = Object.hasOwn(raw, field.name) ? raw[field.name] : undefined;
    if (field.type === 'boolean') {
      entries.push([field.name, input === true]);
      continue;
    }
    const text = typeof input === 'string' ? input : '';
    if (text.trim() === '') {
      if (field.required) errors[field.name] = field.type === 'enum' ? 'Choose one of the options.' : 'Fill in this field.';
      continue;
    }
    if (field.type === 'enum') {
      const index = Number(text);
      if (Number.isInteger(index) && index >= 0 && index < field.options.length) entries.push([field.name, field.options[index]]);
      else errors[field.name] = 'Choose one of the options.';
      continue;
    }
    if (field.type === 'string') {
      const problem = textProblem(field, text);
      if (problem) errors[field.name] = problem;
      else entries.push([field.name, text]);
      continue;
    }
    const number = Number(text.trim().replace(',', '.'));
    const problem = numberProblem(field, number);
    if (problem) errors[field.name] = problem;
    else entries.push([field.name, number]);
  }
  // fromEntries defines own properties, so a field called __proto__ is just a field.
  return { value: Object.fromEntries(entries), errors };
}

/** @param {Field} field @param {string} text */
function textProblem(field, text) {
  if (field.minLength !== undefined && [...text].length < field.minLength) return `Write at least ${field.minLength} characters.`;
  if (field.maxLength !== undefined && [...text].length > field.maxLength) return `Use at most ${field.maxLength} characters.`;
  // Patterns are left to the server: a pattern written by a model could freeze the page.
  return '';
}

/** @param {Field} field @param {number} number */
function numberProblem(field, number) {
  if (!Number.isFinite(number)) return 'Enter a number.';
  if (field.type === 'integer' && !Number.isInteger(number)) return 'Enter a whole number.';
  if (field.min !== undefined && number < field.min) return `Enter ${field.min} or more.`;
  if (field.max !== undefined && number > field.max) return `Enter ${field.max} or less.`;
  return '';
}

/**
 * @param {string} text
 * @returns {{ ok: true, value: any } | { ok: false, message: string }} the message names the line of the mistake
 */
export function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const position = /position (\d+)/.exec(message);
    const line = position ? text.slice(0, Number(position[1])).split('\n').length : /unexpected end/i.test(message) ? text.split('\n').length : null;
    const reason = text.trim() === '' ? 'it is empty' : message.replace(/^JSON\.parse: /, '').replace(/ in JSON at position.*$| \(line \d+ column \d+\)$/s, '');
    return { ok: false, message: `This is not valid JSON${line ? ` (line ${line})` : ''}: ${reason}` };
  }
}

/** @param {unknown} v @returns {v is Record<string, any>} */
function isObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
/** @param {unknown} v */
const numberOrNone = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
