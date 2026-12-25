// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationError } from '../../../src/core/errors.js';
import { applyDefaults, assertValid, deepEqual, validate } from '../../../src/core/schema-validate.js';

/** Validate with an untyped schema, so malformed schemas can be tested. @param {any} schema @param {unknown} value */
const run = (schema, value) => validate(schema, value);
/** @param {any} schema @param {unknown} value */
const messages = (schema, value) =>
  run(schema, value).errors.map((e) => (e.path ? `${e.path}: ${e.message}` : e.message));

test('type: accepts and rejects each JSON type', () => {
  /** @type {Array<[string, unknown[], unknown[]]>} */
  const cases = [
    ['string', ['', 'a'], [1, null, [], {}, true, undefined]],
    ['number', [0, -1.5, 1e300], [NaN, Infinity, -Infinity, '1', null, 1n]],
    ['integer', [0, -3, 2.0, 1e20], [1.5, NaN, Infinity, '1']],
    ['boolean', [true, false], [0, 'true', null]],
    ['object', [{}, Object.create(null)], [[], null, 'x']],
    ['array', [[], [1]], [{}, null, 'x', { length: 0 }]],
    ['null', [null], [undefined, 0, '', {}]],
  ];
  for (const [type, good, bad] of cases) {
    for (const value of good) assert.equal(run({ type }, value).ok, true, `${type} accepts a ${typeof value}`);
    for (const value of bad) assert.equal(run({ type }, value).ok, false, `${type} rejects ${typeof value}`);
  }
});

test('type: messages name the expected and the actual type', () => {
  assert.deepEqual(
    run({ type: 'string' }, 5),
    { ok: false, errors: [{ path: '', message: 'expected string, got number' }] },
  );
  assert.deepEqual(messages({ type: ['string', 'null'] }, []), ['expected string or null, got array']);
  assert.deepEqual(messages({ type: 'integer' }, 1.5), ['expected integer, got number 1.5']);
  assert.deepEqual(messages({ type: 'number' }, NaN), ['expected number, got NaN']);
  assert.deepEqual(messages({ type: 'object' }, null), ['expected object, got null']);
  assert.equal(run({ type: ['string', 'null'] }, null).ok, true);
});

test('objects: collects every error with dotted paths', () => {
  const schema = {
    type: 'object',
    required: ['name', 'steps'],
    additionalProperties: false,
    properties: {
      name: { type: 'string' },
      steps: {
        type: 'array',
        items: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, n: { type: 'integer' } } },
      },
    },
  };
  assert.deepEqual(messages(schema, { steps: [{ id: 'a' }, { id: 1, n: 'x' }, {}], extra: 1 }), [
    'name: required property is missing (expected string)',
    'steps.1.id: expected string, got number',
    'steps.1.n: expected integer, got string',
    'steps.2.id: required property is missing (expected string)',
    'extra: unexpected property (allowed: name, steps)',
  ]);
  assert.equal(run(schema, { name: 'x', steps: [] }).ok, true);
});

test('objects: undefined counts as missing, null does not', () => {
  const schema = { required: ['a'], properties: { a: {} }, additionalProperties: false };
  assert.equal(run(schema, { a: undefined }).ok, false);
  assert.equal(run(schema, { a: null }).ok, true);
  assert.equal(run(schema, { a: 1, b: undefined }).ok, true);
});

test('objects: additionalProperties defaults to true and may be a schema', () => {
  assert.equal(run({ type: 'object' }, { any: 1 }).ok, true);
  assert.equal(run({ properties: {}, additionalProperties: true }, { any: 1 }).ok, true);
  const schema = { properties: { id: { type: 'string' } }, additionalProperties: { type: 'number' } };
  assert.deepEqual(messages(schema, { id: 'x', a: 1, b: 'no' }), ['b: expected number, got string']);
  assert.deepEqual(messages({ additionalProperties: false }, { a: 1 }), [
    'a: unexpected property (no properties are allowed)',
  ]);
});

test('objects: inherited names and __proto__ are not confused with data', () => {
  assert.equal(run({ required: ['constructor'] }, {}).ok, false);
  assert.equal(run({ properties: { toString: { type: 'number' } } }, {}).ok, true);
  const sneaky = JSON.parse('{"__proto__": 1, "constructor": 2}');
  assert.deepEqual(
    run({ properties: {}, additionalProperties: false }, sneaky).errors.map((e) => e.path).sort(),
    ['__proto__', 'constructor'],
  );
});

test('enum and const use deep equality', () => {
  const schema = { enum: ['a', { k: [1, 2] }, null] };
  for (const value of ['a', { k: [1, 2] }, null]) assert.equal(run(schema, value).ok, true);
  assert.deepEqual(messages(schema, { k: [2, 1] }), ['must be one of "a", {"k":[1,2]}, null, got {"k":[2,1]}']);
  assert.equal(run({ const: { a: 1, b: 2 } }, { b: 2, a: 1 }).ok, true);
  assert.deepEqual(messages({ const: 1 }, '1'), ['must be exactly 1, got "1"']);
  assert.equal(run({ const: null }, null).ok, true);
  assert.equal(run({ const: null }, 0).ok, false);
});

test('string length counts Unicode code points', () => {
  assert.equal(run({ minLength: 2, maxLength: 2 }, '😀😀').ok, true);
  assert.deepEqual(messages({ minLength: 2 }, '😀'), ['must have at least 2 characters, has 1']);
  assert.deepEqual(messages({ maxLength: 1 }, 'ab'), ['must have at most 1 character, has 2']);
});

test('pattern: matches anywhere, handles legacy escapes, reports invalid patterns', () => {
  assert.equal(run({ pattern: '^[a-z]+$' }, 'abc').ok, true);
  assert.deepEqual(messages({ pattern: '^[a-z]+$' }, 'A'), ['must match the pattern ^[a-z]+$, got "A"']);
  assert.equal(run({ pattern: '^.$' }, '😀').ok, true, 'a dot matches a whole character');
  assert.equal(run({ pattern: '^[\\w\\-.]+\\:x$' }, 'a-b.c:x').ok, true, 'escape that is invalid in Unicode mode');
  assert.match(messages({ pattern: '([' }, 'x')[0], /^schema error: "pattern" is not a valid regular expression/);
  assert.match(messages({ pattern: 5 }, 'x')[0], /^schema error/);
});

test('pattern: slow ones are not run, and no pattern is run against a very long text', () => {
  const started = performance.now();
  assert.match(messages({ pattern: '^(a+)+$' }, `${'a'.repeat(5_000)}!`)[0], /^schema error: "pattern" repeats a group/);
  assert.ok(performance.now() - started < 1_000);
  assert.deepEqual(messages({ pattern: '^a*$' }, 'a'.repeat(10_000)), []);
  assert.deepEqual(messages({ pattern: '^a*$' }, 'a'.repeat(10_001)), [
    'is too long to be checked against its pattern (10001 characters, at most 10000 are allowed)',
  ]);
  assert.deepEqual(messages({ pattern: '\\S' }, `${' '.repeat(50_000)}x`), [], '"not blank" is asked of long texts too');
  assert.match(messages({ pattern: '\\S' }, ' ')[0], /must match the pattern/);
});

test('number and array bounds', () => {
  assert.equal(run({ minimum: 1, maximum: 3 }, 1).ok, true);
  assert.equal(run({ minimum: 1, maximum: 3 }, 3).ok, true);
  assert.deepEqual(messages({ minimum: 1 }, 0), ['must be at least 1, got 0']);
  assert.deepEqual(messages({ maximum: 3 }, 4), ['must be at most 3, got 4']);
  assert.equal(run({ minimum: 1 }, NaN).ok, false);
  assert.deepEqual(messages({ minItems: 1 }, []), ['must have at least 1 item, has 0']);
  assert.deepEqual(messages({ maxItems: 1 }, [1, 2]), ['must have at most 1 item, has 2']);
});

test('anyOf reports why each option failed, with nested paths', () => {
  const schema = {
    properties: {
      v: { anyOf: [{ type: 'string' }, { type: 'object', properties: { n: { type: 'number' } }, required: ['n'] }] },
    },
  };
  assert.equal(run(schema, { v: 'x' }).ok, true);
  assert.equal(run(schema, { v: { n: 1 } }).ok, true);
  assert.deepEqual(messages(schema, { v: { n: 'x' } }), [
    'v: must match at least one alternative, but matches none ' +
      '(option 1: expected string, got object; option 2: n: expected number, got string)',
  ]);
});

test('oneOf requires exactly one match', () => {
  const schema = { oneOf: [{ type: 'number' }, { type: 'integer' }, { type: 'string' }] };
  assert.equal(run(schema, 1.5).ok, true);
  assert.deepEqual(messages(schema, 1), ['must match exactly one alternative, but matches options 1 and 2']);
  assert.match(messages(schema, null)[0], /^must match exactly one alternative, but matches none/);
});

test('unknown keywords and default are ignored', () => {
  assert.equal(run({ type: 'string', format: 'email', $comment: 'x', default: 5 }, 'x').ok, true);
});

test('malformed schemas are reported, never thrown', () => {
  const bad = [
    null, undefined, 'string', [], true, { type: 'int' }, { type: [] }, { type: 7 }, { enum: 'a' }, { anyOf: [] },
    { anyOf: {} }, { oneOf: 'x' }, { anyOf: [null] }, { properties: 5 }, { properties: { a: null } }, { required: 'a' },
    { required: [Object.create(null)] },     { additionalProperties: 'no' },
  ];
  for (const schema of bad) {
    const result = run(schema, { a: 1 });
    assert.equal(result.ok, false, JSON.stringify(schema));
    assert.match(result.errors[0].message, /schema error/, JSON.stringify(schema));
  }
  assert.deepEqual(messages({ required: ['b'], properties: { b: { type: [Object.create(null)] } } }, {}), [
    'b: required property is missing',
  ]);
  assert.match(messages({ items: [{ type: 'string' }] }, ['a'])[0], /schema error: "items"/);
  assert.match(messages({ minLength: '3' }, 'a')[0], /schema error: "minLength"/);
});

test('errors are capped at 50', () => {
  const { ok, errors } = run({ items: { type: 'string' } }, Array.from({ length: 5000 }, (_, i) => i));
  assert.equal(ok, false);
  assert.equal(errors.length, 50);
  assert.equal(errors[49].path, '49');
});

test('circular values, circular schemas and deep nesting terminate', () => {
  /** @type {any} */
  const tree = { type: 'object', properties: {} };
  tree.properties.left = tree;
  tree.properties.right = tree;
  assert.equal(run(tree, { left: { right: {} } }).ok, true);

  /** @type {any} */
  const node = {};
  node.left = node;
  node.right = node;
  assert.match(messages(tree, node)[0], /circular reference/);

  /** @type {any} */
  const endless = {};
  endless.anyOf = [endless, endless];
  assert.match(messages(endless, 1)[0], /circular reference/);

  let deep = {};
  for (let i = 0; i < 5000; i++) deep = { left: deep };
  assert.match(messages(tree, deep)[0], /nested too deeply/);
  assert.equal(run({ const: 1 }, node).ok, false, 'previewing a circular value does not throw');
  assert.equal(run({ enum: ['a'] }, 10n).ok, false, 'previewing a bigint does not throw');
  assert.equal(run({ enum: ['a'] }, Symbol('s')).ok, false);
});

test('assertValid throws ValidationError with a short summary and all errors', () => {
  assert.equal(assertValid({ type: 'string' }, 'x', 'name'), undefined);
  assert.throws(() => assertValid({ type: 'string' }, 1, 'name'), {
    name: 'ValidationError',
    message: 'Invalid name: expected string, got number',
  });
  assert.throws(
    () => assertValid({ items: { type: 'string' } }, [1, 2, 3, 4, 5, 6, 7], 'tags'),
    (err) => {
      assert.ok(err instanceof ValidationError);
      assert.match(err.message, /^Invalid tags: 0: expected string, got number; 1: .* \(and 2 more\)$/);
      assert.equal(err.errors.length, 7);
      assert.equal(err.code, 'E_VALIDATION');
      return true;
    },
  );
});

test('applyDefaults fills nested defaults without mutating inputs', () => {
  /** @type {any} */
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', default: 'x' },
      server: { type: 'object', default: {}, properties: { port: { type: 'integer', default: 80 } } },
      optional: { type: 'object', properties: { a: { default: 1 } } },
      list: { type: 'array', items: { type: 'object', properties: { on: { type: 'boolean', default: true } } } },
      tags: { type: 'array', default: ['t'] },
      nothing: { default: null },
    },
  };
  const value = { list: [{}, { on: false }, 3], keep: { me: 1 } };
  const before = structuredClone({ schema, value });
  /** @type {any} */
  const out = applyDefaults(schema, value);
  assert.deepEqual(out, {
    list: [{ on: true }, { on: false }, 3],
    keep: { me: 1 },
    name: 'x',
    server: { port: 80 },
    tags: ['t'],
    nothing: null,
  });
  out.tags.push('changed');
  out.keep.me = 2;
  out.server.port = 1;
  assert.deepEqual({ schema, value }, before);
});

test('applyDefaults keeps null, fills undefined, handles root defaults, odd schemas and cycles', () => {
  const schema = { properties: { a: { default: 1 } } };
  assert.deepEqual(applyDefaults(schema, { a: null }), { a: null });
  assert.deepEqual(applyDefaults(schema, { a: undefined }), { a: 1 });
  assert.deepEqual(applyDefaults({ default: {}, ...schema }, undefined), { a: 1 });
  assert.equal(applyDefaults(schema, 'text'), 'text');
  assert.deepEqual(applyDefaults(/** @type {any} */ (null), { a: 2 }), { a: 2 });
  assert.deepEqual(applyDefaults(/** @type {any} */ ({ properties: { a: null } }), {}), {});
  const evil = applyDefaults(JSON.parse('{"properties":{"__proto__":{"default":{"polluted":1}}}}'), {});
  assert.equal(/** @type {any} */ (evil).polluted, undefined);
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
  /** @type {any} */
  const loop = {};
  loop.self = loop;
  const copy = applyDefaults(schema, loop);
  assert.notEqual(copy, loop);
  assert.equal(copy.self, copy);
  let deep = {};
  for (let i = 0; i < 5000; i++) deep = { deep };
  assert.throws(() => applyDefaults(schema, deep), ValidationError);
});

test('deepEqual compares structure', () => {
  const bare = Object.assign(Object.create(null), { a: 1 });
  assert.equal(deepEqual(bare, { a: 1 }), true);
  assert.equal(deepEqual(0, -0), true);
  assert.equal(deepEqual(NaN, NaN), true);
  assert.equal(deepEqual({ a: undefined }, { b: undefined }), false);
  assert.equal(deepEqual([1], { 0: 1 }), false);
  assert.equal(deepEqual([1, 2], [1]), false);
  assert.equal(deepEqual(null, {}), false);
  assert.equal(deepEqual(new Date(1), new Date(1)), true);
  assert.equal(deepEqual(new Date(1), new Date(2)), false);
  const ring = () => {
    /** @type {any} */
    const node = {};
    node.l = node;
    node.r = node;
    return node;
  };
  assert.equal(deepEqual(ring(), ring()), true);
  const nest = (/** @type {unknown} */ leaf) => {
    let out = leaf;
    for (let i = 0; i < 50_000; i++) out = [out];
    return out;
  };
  assert.equal(deepEqual(nest(1), nest(1)), true);
  assert.equal(deepEqual(nest(1), nest(2)), false);
});
