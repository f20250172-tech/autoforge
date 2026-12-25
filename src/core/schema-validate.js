// @ts-check
/**
 * Validator for the JSON Schema subset declared as `JsonSchema` in src/types.d.ts.
 *
 * It guards every boundary (HTTP bodies, CLI input, model output, manifests), and its messages are fed back to
 * language models, so each one states what was expected and what was found. Neither the value nor the schema is
 * trusted: a malformed schema is reported as an issue starting with `schema error:`, never thrown. Patterns that could
 * keep the process busy for minutes are not run (safe-pattern.js), and none is run against a very long text.
 */
import { ValidationError } from './errors.js';
import { MAX_PATTERN_INPUT_CHARS, patternProblem } from './safe-pattern.js';

/** @typedef {import('../types.js').JsonSchema} JsonSchema */
/** @typedef {import('../types.js').ValidationIssue} ValidationIssue */
/** @typedef {import('../types.js').ValidationResult} ValidationResult */

const MAX_ERRORS = 50;
const MAX_DEPTH = 64;
const MAX_CLONE_DEPTH = 500;
const MAX_BRANCH_ERRORS = 5;
const MAX_LISTED = 20;
/** "Not blank". It stops at the first character that fits, so it may be used on texts of any length. */
const NOT_BLANK = '\\S';
const TYPE_NAMES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];

/**
 * State of one traversal. `ancestors` holds the (schema, value) pairs being checked, to stop at reference cycles.
 * @typedef {{ errors: ValidationIssue[], limit: number, ancestors: Array<{ schema: unknown, value: unknown }> }} Ctx
 */

/**
 * Check `value` against `schema`. Never throws for bad values or bad schemas.
 * Properties whose value is `undefined` count as missing, as they would after JSON serialisation.
 * @param {JsonSchema} schema
 * @param {unknown} value
 * @returns {ValidationResult} at most 50 errors
 */
export function validate(schema, value) {
  /** @type {Ctx} */
  const ctx = { errors: [], limit: MAX_ERRORS, ancestors: [] };
  check(schema, value, '', ctx);
  return { ok: ctx.errors.length === 0, errors: ctx.errors };
}

/**
 * Throw a ValidationError listing the first problems when `value` does not match `schema`.
 * @param {JsonSchema} schema
 * @param {unknown} value
 * @param {string} what what is being validated, e.g. `workflow definition`
 * @returns {void}
 */
export function assertValid(schema, value, what) {
  const { ok, errors } = validate(schema, value);
  if (ok) return;
  const shown = errors.slice(0, 5).map(formatIssue).join('; ');
  const more = errors.length > 5 ? ` (and ${errors.length - 5} more)` : '';
  throw new ValidationError(`Invalid ${what}: ${shown}${more}`, errors);
}

/**
 * Deep copy of `value` in which missing object properties are filled from the `default` of their schema.
 * Recurses through `properties` and `items` (also inside a default that was just filled in). A missing property
 * without a default stays missing, `null` counts as present, and an `undefined` root takes the root default.
 * @template T
 * @param {JsonSchema} schema
 * @param {T} value
 * @returns {T}
 */
export function applyDefaults(schema, value) {
  const rootDefault = isObject(schema) ? schema.default : undefined;
  const copy = cloneDeep(value === undefined ? rootDefault : value, new Map(), 0);
  fillDefaults(schema, copy, 0);
  return /** @type {T} */ (copy);
}

/**
 * Structural equality for JSON-like data. Prototypes are ignored (rows from node:sqlite have none), `0` equals
 * `-0` and `NaN` equals `NaN`. Iterative with a visited set, so deep or circular values are safe.
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function deepEqual(a, b) {
  /** @type {Array<[unknown, unknown]>} */
  const pending = [[a, b]];
  /** @type {Map<object, Set<object>>} */
  const seen = new Map();
  for (let pair = pending.pop(); pair; pair = pending.pop()) {
    const [x, y] = pair;
    if (x === y || Object.is(x, y)) continue;
    if (!isObjectLike(x) || !isObjectLike(y) || Array.isArray(x) !== Array.isArray(y)) return false;
    if (x instanceof Date || y instanceof Date) {
      if (x instanceof Date && y instanceof Date && Object.is(x.getTime(), y.getTime())) continue;
      return false;
    }
    const partners = seen.get(x) ?? new Set();
    if (partners.has(y)) continue;
    seen.set(x, partners.add(y));
    const keys = Object.keys(x);
    if (keys.length !== Object.keys(y).length) return false;
    if (Array.isArray(x) && Array.isArray(y) && x.length !== y.length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(y, key)) return false;
      pending.push([x[key], y[key]]);
    }
  }
  return true;
}

/**
 * @param {unknown} schema
 * @param {unknown} value
 * @param {string} path
 * @param {Ctx} ctx
 * @returns {void}
 */
function check(schema, value, path, ctx) {
  if (isFull(ctx)) return;
  if (!isObject(schema)) {
    report(ctx, path, `schema error: expected a schema object, got ${describe(schema)}`);
    return;
  }
  if (ctx.ancestors.length > MAX_DEPTH) {
    report(ctx, path, `is nested too deeply (more than ${MAX_DEPTH} levels)`);
    return;
  }
  if (ctx.ancestors.some((entry) => entry.schema === schema && Object.is(entry.value, value))) {
    report(ctx, path, 'cannot be validated: circular reference');
    return;
  }
  ctx.ancestors.push({ schema, value });
  const typeOk = checkType(schema, value, path, ctx);
  checkConstants(schema, value, path, ctx);
  // After a type mismatch the remaining keywords would only add misleading follow-up errors.
  if (typeOk) {
    if (typeof value === 'string') checkString(schema, value, path, ctx);
    else if (typeof value === 'number') checkNumber(schema, value, path, ctx);
    else if (Array.isArray(value)) checkArray(schema, value, path, ctx);
    else if (isObject(value)) checkObject(schema, value, path, ctx);
    checkAlternatives('anyOf', schema.anyOf, value, path, ctx);
    checkAlternatives('oneOf', schema.oneOf, value, path, ctx);
  }
  ctx.ancestors.pop();
}

/** @param {Record<string, unknown>} schema @param {unknown} value @param {string} path @param {Ctx} ctx */
function checkType(schema, value, path, ctx) {
  if (schema.type === undefined) return true;
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const unknown = types.filter((type) => !TYPE_NAMES.includes(type));
  if (types.length === 0 || unknown.length > 0) {
    const found = types.length === 0 ? 'an empty list' : unknown.map(preview).join(', ');
    report(ctx, path, `schema error: "type" must be one of ${TYPE_NAMES.join(', ')}, got ${found}`);
    return true;
  }
  if (types.some((type) => hasType(value, type))) return true;
  const detail = typeof value === 'number' && Number.isFinite(value) && types.includes('integer') ? ` ${value}` : '';
  report(ctx, path, `expected ${types.join(' or ')}, got ${describe(value)}${detail}`);
  return false;
}

/** @param {Record<string, unknown>} schema @param {unknown} value @param {string} path @param {Ctx} ctx */
function checkConstants(schema, value, path, ctx) {
  if (schema.enum !== undefined) {
    if (!Array.isArray(schema.enum)) {
      report(ctx, path, 'schema error: "enum" must be an array');
    } else if (!schema.enum.some((allowed) => deepEqual(allowed, value))) {
      report(ctx, path, `must be one of ${listing(schema.enum.map(preview))}, got ${preview(value)}`);
    }
  }
  if (schema.const !== undefined && !deepEqual(schema.const, value)) {
    report(ctx, path, `must be exactly ${preview(schema.const)}, got ${preview(value)}`);
  }
}

/** @param {Record<string, unknown>} schema @param {string} value @param {string} path @param {Ctx} ctx */
function checkString(schema, value, path, ctx) {
  const min = numberKeyword(schema, 'minLength', path, ctx);
  const max = numberKeyword(schema, 'maxLength', path, ctx);
  if (min !== undefined || max !== undefined) {
    const length = codePointLength(value);
    if (min !== undefined && length < min) {
      report(ctx, path, `must have at least ${plural(min, 'character')}, has ${length}`);
    }
    if (max !== undefined && length > max) {
      report(ctx, path, `must have at most ${plural(max, 'character')}, has ${length}`);
    }
  }
  if (schema.pattern === undefined) return;
  const source = typeof schema.pattern === 'string' ? schema.pattern : '';
  const regex = typeof schema.pattern === 'string' ? compilePattern(source) : undefined;
  if (!regex) {
    report(ctx, path, `schema error: "pattern" is not a valid regular expression: ${preview(schema.pattern)}`);
    return;
  }
  if (source === NOT_BLANK) {
    if (!regex.test(value)) report(ctx, path, `must match the pattern ${source}, got ${preview(value)}`);
    return;
  }
  const problem = patternProblem(source);
  if (problem) {
    report(ctx, path, `schema error: "pattern" ${problem}`);
  } else if (value.length > MAX_PATTERN_INPUT_CHARS) {
    report(ctx, path, `is too long to be checked against its pattern (${value.length} characters, at most `
      + `${MAX_PATTERN_INPUT_CHARS} are allowed)`);
  } else if (!regex.test(value)) {
    report(ctx, path, `must match the pattern ${source}, got ${preview(value)}`);
  }
}

/** @param {Record<string, unknown>} schema @param {number} value @param {string} path @param {Ctx} ctx */
function checkNumber(schema, value, path, ctx) {
  const min = numberKeyword(schema, 'minimum', path, ctx);
  const max = numberKeyword(schema, 'maximum', path, ctx);
  // Negated so that NaN (possible when no "type" is given) fails instead of slipping through.
  if (min !== undefined && !(value >= min)) report(ctx, path, `must be at least ${min}, got ${value}`);
  if (max !== undefined && !(value <= max)) report(ctx, path, `must be at most ${max}, got ${value}`);
}

/** @param {Record<string, unknown>} schema @param {unknown[]} value @param {string} path @param {Ctx} ctx */
function checkArray(schema, value, path, ctx) {
  const min = numberKeyword(schema, 'minItems', path, ctx);
  const max = numberKeyword(schema, 'maxItems', path, ctx);
  if (min !== undefined && value.length < min) {
    report(ctx, path, `must have at least ${plural(min, 'item')}, has ${value.length}`);
  }
  if (max !== undefined && value.length > max) {
    report(ctx, path, `must have at most ${plural(max, 'item')}, has ${value.length}`);
  }
  if (schema.items === undefined) return;
  if (!isObject(schema.items)) {
    report(ctx, path, 'schema error: "items" must be a schema object');
    return;
  }
  for (let i = 0; i < value.length && !isFull(ctx); i++) check(schema.items, value[i], join(path, i), ctx);
}

/**
 * @param {Record<string, unknown>} schema
 * @param {Record<string, unknown>} value
 * @param {string} path
 * @param {Ctx} ctx
 */
function checkObject(schema, value, path, ctx) {
  /** @type {Record<string, unknown>} */
  let properties = {};
  if (isObject(schema.properties)) properties = schema.properties;
  else if (schema.properties !== undefined) report(ctx, path, 'schema error: "properties" must be an object');

  const { required } = schema;
  if (Array.isArray(required) && required.every((key) => typeof key === 'string')) {
    for (const key of new Set(required)) {
      if (isPresent(value, key)) continue;
      const propertySchema = Object.hasOwn(properties, key) ? properties[key] : undefined;
      report(ctx, join(path, key), `required property is missing${expectedType(propertySchema)}`);
    }
  } else if (required !== undefined) {
    report(ctx, path, 'schema error: "required" must be an array of property names');
  }

  for (const key of Object.keys(properties)) {
    if (isPresent(value, key)) check(properties[key], value[key], join(path, key), ctx);
  }

  const extra = schema.additionalProperties;
  if (extra === undefined || extra === true) return;
  if (extra !== false && !isObject(extra)) {
    report(ctx, path, 'schema error: "additionalProperties" must be a boolean or a schema object');
    return;
  }
  for (const key of Object.keys(value)) {
    if (isFull(ctx)) return;
    if (Object.hasOwn(properties, key) || value[key] === undefined) continue;
    if (extra === false) {
      const names = Object.keys(properties);
      const hint = names.length > 0 ? `allowed: ${listing(names)}` : 'no properties are allowed';
      report(ctx, join(path, key), `unexpected property (${hint})`);
    } else {
      check(extra, value[key], join(path, key), ctx);
    }
  }
}

/**
 * @param {'anyOf' | 'oneOf'} keyword
 * @param {unknown} schemas
 * @param {unknown} value
 * @param {string} path
 * @param {Ctx} ctx
 */
function checkAlternatives(keyword, schemas, value, path, ctx) {
  if (schemas === undefined || isFull(ctx)) return;
  if (!Array.isArray(schemas) || schemas.length === 0) {
    report(ctx, path, `schema error: "${keyword}" must be a non-empty array of schemas`);
    return;
  }
  /** @type {number[]} */
  const matches = [];
  /** @type {string[]} */
  const failures = [];
  for (const [index, schema] of schemas.entries()) {
    /** @type {Ctx} */
    const branch = { errors: [], limit: MAX_BRANCH_ERRORS, ancestors: ctx.ancestors };
    check(schema, value, '', branch);
    if (branch.errors.length > 0) {
      failures.push(`option ${index + 1}: ${branch.errors.map(formatIssue).join(', ')}`);
      continue;
    }
    if (keyword === 'anyOf') return;
    matches.push(index + 1);
  }
  if (matches.length === 1) return;
  if (matches.length > 1) {
    report(ctx, path, `must match exactly one alternative, but matches options ${matches.join(' and ')}`);
    return;
  }
  const quantity = keyword === 'anyOf' ? 'at least one' : 'exactly one';
  report(ctx, path, `must match ${quantity} alternative, but matches none (${listing(failures, '; ')})`);
}

/** @param {unknown} schema @param {unknown} value @param {number} depth */
function fillDefaults(schema, value, depth) {
  if (depth > MAX_DEPTH || !isObject(schema)) return;
  if (Array.isArray(value)) {
    for (const item of value) fillDefaults(schema.items, item, depth + 1);
    return;
  }
  if (!isObject(value) || !isObject(schema.properties)) return;
  for (const [key, propertySchema] of Object.entries(schema.properties)) {
    if (!isObject(propertySchema)) continue;
    if (!isPresent(value, key)) {
      if (propertySchema.default === undefined) continue;
      setOwn(value, key, cloneDeep(propertySchema.default, new Map(), 0));
    }
    fillDefaults(propertySchema, value[key], depth + 1);
  }
}

/**
 * Copies arrays and records; anything that is not JSON-like (Date, Buffer, functions…) is kept by reference.
 * @param {unknown} value
 * @param {Map<object, unknown>} copies already copied objects, so shared and circular references survive
 * @param {number} depth
 * @returns {unknown}
 */
function cloneDeep(value, copies, depth) {
  if (!Array.isArray(value) && !isRecord(value)) return value;
  const known = copies.get(value);
  if (known) return known;
  if (depth > MAX_CLONE_DEPTH) {
    throw new ValidationError(`The value is nested too deeply (more than ${MAX_CLONE_DEPTH} levels)`);
  }
  if (Array.isArray(value)) {
    /** @type {unknown[]} */
    const list = [];
    copies.set(value, list);
    for (const item of value) list.push(cloneDeep(item, copies, depth + 1));
    return list;
  }
  /** @type {Record<string, unknown>} */
  const out = {};
  copies.set(value, out);
  for (const key of Object.keys(value)) setOwn(out, key, cloneDeep(value[key], copies, depth + 1));
  return out;
}

/**
 * Plain assignment to a key named `__proto__` would replace the prototype instead of storing data.
 * @param {Record<string, unknown>} target @param {string} key @param {unknown} value
 */
function setOwn(target, key, value) {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

/** @param {unknown} value @param {string} type */
function hasType(value, type) {
  switch (type) {
    case 'integer':
      return Number.isInteger(value);
    case 'number':
      return Number.isFinite(value);
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isObject(value);
    default:
      return typeof value === type;
  }
}

/**
 * Prefer Unicode mode so that `.` and classes see whole characters, as JSON Schema recommends; many hand- and
 * model-written patterns contain escapes that only the lenient legacy mode accepts.
 * @param {string} pattern
 * @returns {RegExp | undefined}
 */
function compilePattern(pattern) {
  for (const flags of ['u', '']) {
    try {
      return new RegExp(pattern, flags);
    } catch {
      // Try the next mode; the caller reports a pattern that no mode accepts.
    }
  }
  return undefined;
}

/** @param {Record<string, unknown>} schema @param {string} keyword @param {string} path @param {Ctx} ctx */
function numberKeyword(schema, keyword, path, ctx) {
  const limit = schema[keyword];
  if (limit === undefined) return undefined;
  if (typeof limit === 'number' && !Number.isNaN(limit)) return limit;
  report(ctx, path, `schema error: "${keyword}" must be a number, got ${preview(limit)}`);
  return undefined;
}

/** @param {unknown} schema */
function expectedType(schema) {
  const types = isObject(schema) ? [schema.type].flat().filter((type) => typeof type === 'string') : [];
  return types.length > 0 ? ` (expected ${types.join(' or ')})` : '';
}

/** @param {Ctx} ctx @param {string} path @param {string} message */
function report(ctx, path, message) {
  if (!isFull(ctx)) ctx.errors.push({ path, message });
}

/** @param {Ctx} ctx */
function isFull(ctx) {
  return ctx.errors.length >= ctx.limit;
}

/** @param {string} path @param {string | number} key */
function join(path, key) {
  return path === '' ? String(key) : `${path}.${key}`;
}

/** @param {ValidationIssue} issue */
function formatIssue(issue) {
  return issue.path === '' ? issue.message : `${issue.path}: ${issue.message}`;
}

/** @param {string[]} parts @param {string} [separator] */
function listing(parts, separator = ', ') {
  const rest = parts.length - MAX_LISTED;
  return parts.slice(0, MAX_LISTED).join(separator) + (rest > 0 ? `${separator}… ${rest} more` : '');
}

/** @param {number} count @param {string} noun */
function plural(count, noun) {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** @param {string} text */
function codePointLength(text) {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

/** @param {unknown} value @returns {string} type name as used in messages */
function describe(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value);
  return typeof value;
}

/** @param {unknown} value @returns {string} short JSON-like rendering for messages */
function preview(value) {
  if (typeof value === 'number') return String(value);
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    // Circular or BigInt: the type name is the best that can be shown.
  }
  text ??= describe(value);
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

/** @param {Record<string, unknown>} object @param {string} key */
function isPresent(object, key) {
  return Object.hasOwn(object, key) && object[key] !== undefined;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} any non-null, non-array object */
function isObject(value) {
  return isObjectLike(value) && !Array.isArray(value);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObjectLike(value) {
  return typeof value === 'object' && value !== null;
}

/** @param {unknown} value @returns {value is Record<string, unknown>} object literal or prototype-less object */
function isRecord(value) {
  if (!isObject(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}
