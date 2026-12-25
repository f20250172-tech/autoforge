// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fieldsFromSchema, parseJson, readFields } from '../../../ui/schema-form.js';

const SCHEMA = {
  type: 'object',
  required: ['name', 'size'],
  properties: {
    name: { type: 'string', minLength: 2, description: 'Shown on the page' },
    size: { type: 'integer', minimum: 1, maximum: 5 },
    price: { type: ['number', 'null'] },
    live: { type: 'boolean', default: true },
    colour: { enum: ['red', 2, false] },
    fixedValue: { const: 'v1' },
  },
};

test('makes a field for every simple property', () => {
  const fields = fieldsFromSchema(SCHEMA);
  assert.ok(fields);
  assert.deepEqual(fields.map((f) => [f.name, f.type, f.required]), [
    ['name', 'string', true], ['size', 'integer', true], ['price', 'number', false], ['live', 'boolean', false],
    ['colour', 'enum', false], ['fixedValue', 'enum', false],
  ]);
  assert.equal(fields[5].label, 'Fixed value');
});

test('falls back to raw JSON for anything a simple form cannot express', () => {
  /** @param {any} property */
  const one = (property) => fieldsFromSchema({ type: 'object', properties: { x: property } });
  assert.equal(one({ type: 'array', items: { type: 'string' } }), null);
  assert.equal(one({ type: 'object' }), null);
  assert.equal(one({}), null);
  assert.equal(one({ type: ['string', 'number'] }), null);
  assert.equal(one({ enum: [{ a: 1 }] }), null);
  assert.equal(fieldsFromSchema({ type: 'string' }), null);
  assert.equal(fieldsFromSchema({ type: 'object', required: ['y'], properties: {} }), null);
  assert.equal(fieldsFromSchema(null), null);
  assert.equal(fieldsFromSchema({ anyOf: [] }), null);
});

test('reads typed values and keeps the type of enum options', () => {
  const fields = fieldsFromSchema(SCHEMA) ?? [];
  const { value, errors } = readFields(fields, { name: 'Shop', size: ' 3 ', price: '2,5', live: false, colour: '2' });
  assert.deepEqual({ ...errors }, {});
  assert.deepEqual(value, { name: 'Shop', size: 3, price: 2.5, live: false, colour: false });
});

test('reports problems per field in plain words', () => {
  const fields = fieldsFromSchema(SCHEMA) ?? [];
  assert.deepEqual({ ...readFields(fields, { name: 'x', size: '9' }).errors }, { name: 'Write at least 2 characters.', size: 'Enter 5 or less.' });
  assert.deepEqual({ ...readFields(fields, { name: ' ', size: '1.5', price: 'ten', colour: '7' }).errors }, {
    name: 'Fill in this field.', size: 'Enter a whole number.', price: 'Enter a number.', colour: 'Choose one of the options.',
  });
});

test('a property called __proto__ is only a property', () => {
  const schema = JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"string"}},"required":["constructor"]}');
  const fields = fieldsFromSchema(schema) ?? [];
  const { value, errors } = readFields(fields, JSON.parse('{"__proto__":"x"}'));
  assert.equal(JSON.stringify(value), '{"__proto__":"x"}');
  assert.deepEqual(Object.keys(errors), ['constructor']);
  assert.equal(/** @type {any} */ ({}).x, undefined);
});

test('explains JSON mistakes with the line', () => {
  assert.deepEqual(parseJson('{"a":1}'), { ok: true, value: { a: 1 } });
  const bad = parseJson('{\n  "a": 1,\n  b\n}');
  assert.ok(!bad.ok && /line 3/.test(bad.message), JSON.stringify(bad));
  const empty = parseJson('  ');
  assert.ok(!empty.ok && /it is empty/.test(empty.message));
  const cut = parseJson('{\n"a": [1,\n2');
  assert.ok(!cut.ok && /line 3/.test(cut.message), JSON.stringify(cut));
});
