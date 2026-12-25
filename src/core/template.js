// @ts-check
/**
 * `{{ path }}` templates and the declarative condition language used by workflows.
 *
 * Templates only look values up; nothing is evaluated. Substituted text is never scanned again, so untrusted
 * data (web pages, model output) that contains `{{ … }}` stays inert. Lookups see own properties only, which keeps
 * `{{ x.constructor }}` and friends from reaching JavaScript internals.
 */
import { ValidationError } from './errors.js';
import { deepEqual } from './schema-validate.js';

/** @typedef {import('../types.js').Condition} Condition */

const SEGMENT = '[\\p{L}\\p{N}_$-]+';
/** Groups: 1 = dotted path, 2 = everything after the pipe (undefined when there is no filter). */
const PLACEHOLDER = `\\{\\{\\s*(${SEGMENT}(?:\\.${SEGMENT})*)\\s*(?:\\|([^{}]*))?\\}\\}`;
const EVERY_PLACEHOLDER = new RegExp(PLACEHOLDER, 'gu');
const ONLY_PLACEHOLDER = new RegExp(`^\\s*${PLACEHOLDER}\\s*$`, 'u');
const NUMERIC = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

const MAX_VALUE_DEPTH = 200;
const MAX_CONDITION_DEPTH = 64;

/** @type {Map<string, (value: unknown, path: string) => string>} */
const FILTERS = new Map([
  // `null` for a missing value keeps the surrounding JSON document valid.
  ['json', (value, path) => toJson(value, path, 2) ?? 'null'],
  ['upper', (value, path) => toText(value, path).toUpperCase()],
  ['lower', (value, path) => toText(value, path).toLowerCase()],
  ['trim', (value, path) => toText(value, path).trim()],
  ['length', (value, path) => String(lengthOf(value, path))],
]);

/**
 * Replace every `{{ path }}` / `{{ path | filter }}` in `tpl`. Filters: json, upper, lower, trim, length.
 * Missing and null values render as an empty string, objects and arrays as compact JSON. Braces that do not form
 * a placeholder are left untouched.
 * @param {string} tpl
 * @param {unknown} scope
 * @returns {string}
 * @throws {ValidationError} unknown filter, or a value that cannot be written as JSON
 */
export function renderString(tpl, scope) {
  return tpl.replace(EVERY_PLACEHOLDER, (_match, path, filter) => {
    const value = lookup(scope, path);
    if (filter === undefined) return toText(value, path);
    const name = filter.trim();
    const apply = FILTERS.get(name);
    if (!apply) {
      throw new ValidationError(
        `Unknown template filter "${name}" in {{ ${path} |${filter}}}; use one of ${[...FILTERS.keys()].join(', ')}`,
      );
    }
    return apply(value, path);
  });
}

/**
 * Resolve templates in every string of a JSON-like value. A string that is exactly one placeholder without a
 * filter becomes the raw scope value (by reference: treat it as read-only); other strings are rendered. Object
 * keys and non-string leaves are returned unchanged. The input is never mutated.
 * @param {unknown} value
 * @param {unknown} scope
 * @returns {unknown}
 * @throws {ValidationError} as renderString, or when the value is circular or nested deeper than 200 levels
 */
export function resolveTemplates(value, scope) {
  return resolveNode(value, scope, 0);
}

/**
 * Evaluate a declarative condition. The whole condition is checked first, so a malformed part is reported even
 * when `and` / `or` would not have reached it.
 * @param {Condition} cond
 * @param {unknown} scope
 * @returns {boolean}
 * @throws {ValidationError} when the condition is malformed
 */
export function evaluateCondition(cond, scope) {
  assertCondition(cond, '', 0);
  return evaluate(cond, scope);
}

/** @type {Record<string, (a: unknown, b: unknown) => boolean>} */
const BINARY_OPERATORS = {
  eq: looseEqual,
  ne: (a, b) => !looseEqual(a, b),
  gt: (a, b) => compare(a, b, (x, y) => x > y),
  gte: (a, b) => compare(a, b, (x, y) => x >= y),
  lt: (a, b) => compare(a, b, (x, y) => x < y),
  lte: (a, b) => compare(a, b, (x, y) => x <= y),
  contains,
};
const OPERATORS = [...Object.keys(BINARY_OPERATORS), 'exists', 'truthy', 'and', 'or', 'not'];

/** @param {unknown} cond @param {string} path location inside the condition @param {number} depth */
function assertCondition(cond, path, depth) {
  /** @param {string} problem @returns {never} */
  const fail = (problem) => {
    const where = path === '' ? '' : ` at ${path}`;
    throw new ValidationError(`Invalid condition${where}: ${problem}`, [{ path, message: problem }]);
  };
  if (depth > MAX_CONDITION_DEPTH) fail(`nested too deeply (more than ${MAX_CONDITION_DEPTH} levels)`);
  if (!isRecord(cond)) fail(`expected an object such as { "eq": [a, b] }, got ${typeName(cond)}`);
  const record = /** @type {Record<string, unknown>} */ (cond);
  const keys = Object.keys(record);
  if (keys.length !== 1) {
    const found = keys.length === 0 ? 'none' : keys.map((key) => `"${key}"`).join(', ');
    fail(`expected exactly one operator (${OPERATORS.join(', ')}), got ${found}`);
  }
  const op = keys[0];
  const operand = record[op];
  if (!OPERATORS.includes(op)) fail(`unknown operator "${op}"; use one of ${OPERATORS.join(', ')}`);
  const inner = path === '' ? op : `${path}.${op}`;
  if (op === 'and' || op === 'or') {
    if (!Array.isArray(operand)) fail(`"${op}" needs an array of conditions, got ${typeName(operand)}`);
    // Array.from visits holes, which would otherwise pass unchecked.
    Array.from(/** @type {unknown[]} */ (operand)).forEach((item, index) => {
      assertCondition(item, `${inner}.${index}`, depth + 1);
    });
  } else if (op === 'not') {
    assertCondition(operand, inner, depth + 1);
  } else if (Object.hasOwn(BINARY_OPERATORS, op)) {
    if (!Array.isArray(operand)) fail(`"${op}" needs an array of two operands, got ${typeName(operand)}`);
    const count = /** @type {unknown[]} */ (operand).length;
    if (count !== 2) fail(`"${op}" needs exactly two operands, got ${count}`);
  }
}

/** @param {Condition} cond already checked by assertCondition @param {unknown} scope @returns {boolean} */
function evaluate(cond, scope) {
  if ('and' in cond) return cond.and.every((item) => evaluate(item, scope));
  if ('or' in cond) return cond.or.some((item) => evaluate(item, scope));
  if ('not' in cond) return !evaluate(cond.not, scope);
  if ('exists' in cond) return (resolveTemplates(cond.exists, scope) ?? null) !== null;
  if ('truthy' in cond) return isTruthy(resolveTemplates(cond.truthy, scope));
  const [op, operands] = Object.entries(cond)[0];
  return BINARY_OPERATORS[op](resolveTemplates(operands[0], scope), resolveTemplates(operands[1], scope));
}

/** @param {unknown} value @param {unknown} scope @param {number} depth @returns {unknown} */
function resolveNode(value, scope, depth) {
  if (typeof value === 'string') {
    const only = ONLY_PLACEHOLDER.exec(value);
    return only && only[2] === undefined ? lookup(scope, only[1]) : renderString(value, scope);
  }
  if (!Array.isArray(value) && !isRecord(value)) return value;
  if (depth > MAX_VALUE_DEPTH) {
    throw new ValidationError(
      `Cannot resolve templates: the value is circular or nested deeper than ${MAX_VALUE_DEPTH} levels`,
    );
  }
  if (Array.isArray(value)) return value.map((item) => resolveNode(item, scope, depth + 1));
  // fromEntries defines own properties, so a key named "__proto__" stays plain data.
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveNode(item, scope, depth + 1)]));
}

/**
 * Like getPath from util.js but restricted to own properties (see the file header).
 * @param {unknown} scope @param {string} path @returns {unknown}
 */
function lookup(scope, path) {
  /** @type {any} */
  let current = scope;
  for (const part of path.split('.')) {
    if (current == null || !Object.hasOwn(Object(current), part)) return undefined;
    current = current[part];
  }
  return current;
}

/** @param {unknown} value @param {string} path @returns {string} */
function toText(value, path) {
  if (value == null) return '';
  if (typeof value === 'object') return toJson(value, path) ?? '';
  return typeof value === 'function' || typeof value === 'symbol' ? '' : String(value);
}

/** @param {unknown} value @param {string} path @param {number} [indent] @returns {string | undefined} */
function toJson(value, path, indent) {
  try {
    return JSON.stringify(value, null, indent);
  } catch (err) {
    throw new ValidationError(`Cannot write {{ ${path} }} as JSON: ${err.message.split('\n')[0]}`);
  }
}

/** Characters of a string, items of an array, keys of an object. @param {unknown} value @param {string} path */
function lengthOf(value, path) {
  if (Array.isArray(value)) return value.length;
  if (typeof value === 'object' && value !== null) return Object.keys(value).length;
  return Array.from(toText(value, path)).length;
}

/** Deep equality, plus number vs numeric string and boolean vs "true"/"false". @param {unknown} a @param {unknown} b */
function looseEqual(a, b) {
  if (typeof a === 'string' && typeof b !== 'string') return equalsText(b, a);
  if (typeof b === 'string' && typeof a !== 'string') return equalsText(a, b);
  return deepEqual(a, b);
}

/** @param {unknown} value a non-string @param {string} text */
function equalsText(value, text) {
  if (typeof value === 'number') return toNumber(text) === value;
  return typeof value === 'boolean' && text.trim().toLowerCase() === String(value);
}

/** @param {unknown} a @param {unknown} b @param {(x: number, y: number) => boolean} test */
function compare(a, b, test) {
  // NaN makes every comparison false, which is the wanted result for non-numeric operands.
  return test(toNumber(a), toNumber(b));
}

/** @param {unknown} value @returns {number} NaN when the value is neither a number nor a decimal string */
function toNumber(value) {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && NUMERIC.test(value.trim()) ? Number(value) : NaN;
}

/** @param {unknown} haystack @param {unknown} needle @returns {boolean} */
function contains(haystack, needle) {
  if (Array.isArray(haystack)) return haystack.some((item) => deepEqual(item, needle));
  if (!['string', 'number', 'boolean'].includes(typeof needle)) return false;
  if (typeof haystack === 'string') return haystack.toLowerCase().includes(String(needle).toLowerCase());
  return typeof haystack === 'object' && haystack !== null && Object.hasOwn(haystack, String(needle));
}

/** @param {unknown} value */
function isTruthy(value) {
  if (Array.isArray(value)) return value.length > 0;
  return value !== 'false' && value !== '0' && Boolean(value);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} object literal or prototype-less object */
function isRecord(value) {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

/** @param {unknown} value */
function typeName(value) {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}
