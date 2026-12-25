// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationError } from '../../../src/core/errors.js';
import { evaluateCondition, renderString, resolveTemplates } from '../../../src/core/template.js';

const scope = {
  name: 'Ada',
  n: 5,
  zero: 0,
  yes: true,
  no: false,
  nil: null,
  list: [{ id: 'a' }, { id: 'b' }],
  obj: { a: 1, b: [2] },
  empty: [],
  steps: { fetch_1: { output: { 'content-type': 'text/html' } } },
  text: '  Mixed Case  ',
};
/** Conditions are passed untyped so malformed ones can be tested. @param {any} cond @param {unknown} [data] */
const when = (cond, data = scope) => evaluateCondition(cond, data);

test('renderString: substitutes values by type', () => {
  assert.equal(renderString('Hi {{ name }}, {{n}} {{yes}} {{ zero }}{{no}}', scope), 'Hi Ada, 5 true 0false');
  assert.equal(renderString('[{{ nil }}{{ missing }}{{ missing.deep.path }}]', scope), '[]');
  assert.equal(renderString('{{ obj }} {{ list }}', scope), '{"a":1,"b":[2]} [{"id":"a"},{"id":"b"}]');
  assert.equal(renderString('{{ list.1.id }} {{ list.length }} {{ list.9.id }}', scope), 'b 2 ');
  assert.equal(renderString('{{steps.fetch_1.output.content-type}}', scope), 'text/html');
  assert.equal(renderString('{{\n name\t}}', scope), 'Ada');
  assert.equal(renderString('', scope), '');
  assert.equal(renderString('{{ a }}', undefined), '');
});

test('renderString: filters', () => {
  assert.equal(renderString('{{ obj | json }}', scope), JSON.stringify(scope.obj, null, 2));
  assert.equal(renderString('{{ name|json }} {{ missing | json }}', scope), '"Ada" null');
  assert.equal(renderString('{{ name | upper }} {{ name | lower }}', scope), 'ADA ada');
  assert.equal(renderString('[{{ text | trim }}]', scope), '[Mixed Case]');
  assert.equal(
    renderString('{{ list | length }} {{ obj | length }} {{ name | length }} {{ nil | length }} {{ e | length }}', {
      ...scope,
      e: '😀',
    }),
    '2 2 3 0 1',
  );
});

test('renderString: unknown or malformed filters throw', () => {
  for (const tpl of ['{{ name | nope }}', '{{ name | }}', '{{ name | json | upper }}', '{{ name | constructor }}']) {
    assert.throws(() => renderString(tpl, scope), { name: 'ValidationError', message: /Unknown template filter/ }, tpl);
  }
});

test('renderString: braces that are not placeholders stay untouched', () => {
  for (const tpl of [
    '{ a }', '{{}}', '{{ }}', '{{ two words }}', '{{ a[0] }}', '{{ name', 'name }}', '{{ .a }}', '{{ a..b }}',
    'function () { return { a: { b: 1 } }; }', '{{ name() }}', '{{ 1 + 1 }}',
  ]) {
    assert.equal(renderString(tpl, scope), tpl);
  }
  assert.equal(renderString('{{{ name }}}', scope), '{Ada}');
});

test('renderString: substituted text is inert', () => {
  const data = { a: '{{ secret }} $& $1 $$', secret: 's3' };
  assert.equal(renderString('<{{ a }}>', data), '<{{ secret }} $& $1 $$>');
  assert.equal(resolveTemplates('{{ a }}', data), data.a);
});

test('lookups see own properties only', () => {
  for (const path of ['constructor', 'name.constructor', 'obj.__proto__', 'list.map', 'obj.toString.name']) {
    assert.equal(renderString(`{{ ${path} }}`, scope), '', path);
    assert.equal(resolveTemplates(`{{ ${path} }}`, scope), undefined, path);
  }
});

test('renderString: circular values fail with a ValidationError', () => {
  /** @type {any} */
  const loop = {};
  loop.self = loop;
  assert.throws(() => renderString('x {{ loop }}', { loop }), { name: 'ValidationError', message: /loop/ });
  assert.equal(resolveTemplates('{{ loop }}', { loop }), loop);
});

test('renderString: large hostile input stays fast', () => {
  const started = process.cpuUsage().user;
  for (const chunk of ['{', '{{ ', '{{ a.', '{{a|', '{{' + ' '.repeat(50)]) renderString(chunk.repeat(50_000), scope);
  resolveTemplates(' '.repeat(200_000) + 'x', scope);
  when({ gt: ['1'.repeat(200_000) + 'x', 1] });
  assert.ok(process.cpuUsage().user - started < 5_000_000, 'no super-linear backtracking');
});

test('resolveTemplates: exactly one placeholder gives the raw value', () => {
  assert.equal(resolveTemplates('{{ obj }}', scope), scope.obj);
  assert.equal(resolveTemplates('  {{ list }}\n', scope), scope.list);
  assert.equal(resolveTemplates('{{n}}', scope), 5);
  assert.equal(resolveTemplates('{{no}}', scope), false);
  assert.equal(resolveTemplates('{{nil}}', scope), null);
  assert.equal(resolveTemplates('{{missing}}', scope), undefined);
  assert.equal(resolveTemplates('{{ n | json }}', scope), '5', 'a filter forces text');
  assert.equal(resolveTemplates('{{n}}{{n}}', scope), '55');
  assert.equal(resolveTemplates('n={{n}}', scope), 'n=5');
  assert.throws(() => resolveTemplates('{{ n | nope }}', scope), ValidationError);
});

test('resolveTemplates: walks deeply, leaves other leaves alone, never mutates', () => {
  const date = new Date(0);
  const input = { a: ['{{n}}', { b: 'x{{name}}' }], '{{name}}': 1, c: null, d: true, date, u: undefined };
  const before = structuredClone(input);
  const out = /** @type {any} */ (resolveTemplates(input, scope));
  assert.deepEqual(out, { a: [5, { b: 'xAda' }], '{{name}}': 1, c: null, d: true, date, u: undefined });
  assert.equal(out.date, date);
  assert.deepEqual(input, before);
  const proto = /** @type {any} */ (resolveTemplates(JSON.parse('{"__proto__":{"x":"{{n}}"}}'), scope));
  assert.equal(proto.x, undefined);
  assert.deepEqual(Object.keys(proto), ['__proto__']);
  /** @type {any} */
  const loop = [];
  loop.push(loop);
  assert.throws(() => resolveTemplates(loop, scope), ValidationError);
});

test('eq / ne: deep equality with text conveniences', () => {
  /** @type {Array<[unknown, unknown, boolean]>} */
  const cases = [
    ['{{n}}', 5, true], ['{{n}}', '5', true], ['5.0', 5, true], ['', 0, false], ['abc', 5, false], ['0x5', 5, false],
    [true, 'true', true], ['FALSE', false, true], [true, 1, false], [true, '1', false], [null, '', false],
    ['{{missing}}', null, false], ['{{obj}}', { b: [2], a: 1 }, true], ['{{obj}}', { a: 1 }, false],
    ['a', 'A', false], ['5', '5.0', false], [[1], ['1'], false],
  ];
  for (const [a, b, expected] of cases) {
    const label = JSON.stringify([a, b]);
    assert.equal(when({ eq: [a, b] }), expected, label);
    assert.equal(when({ eq: [b, a] }), expected, `reversed ${label}`);
    assert.equal(when({ ne: [a, b] }), !expected, `ne ${label}`);
  }
});

test('gt / gte / lt / lte: numeric only', () => {
  assert.equal(when({ gt: ['{{n}}', 4] }), true);
  assert.equal(when({ gt: ['10', '9'] }), true, 'numeric strings compare as numbers');
  assert.equal(when({ gt: [5, 5] }), false);
  assert.equal(when({ gte: [5, ' 5 '] }), true);
  assert.equal(when({ lt: ['-1.5e1', 0] }), true);
  assert.equal(when({ lte: [5, 4] }), false);
  for (const bad of ['', 'abc', null, true, [], [5], {}, '{{missing}}']) {
    for (const op of ['gt', 'gte', 'lt', 'lte']) {
      assert.equal(when({ [op]: [bad, 1] }), false, `${op} ${JSON.stringify(bad)}`);
      assert.equal(when({ [op]: [1, bad] }), false, `${op} reversed ${JSON.stringify(bad)}`);
    }
  }
});

test('contains: strings, arrays and objects', () => {
  assert.equal(when({ contains: ['Hello World', 'WORLD'] }), true);
  assert.equal(when({ contains: ['room 42', 42] }), true);
  assert.equal(when({ contains: ['undefined', '{{missing}}'] }), false);
  assert.equal(when({ contains: ['{{list}}', { id: 'b' }] }), true);
  assert.equal(when({ contains: [[1, 2], 3] }), false);
  assert.equal(when({ contains: ['{{obj}}', 'a'] }), true);
  assert.equal(when({ contains: ['{{obj}}', 'toString'] }), false);
  assert.equal(when({ contains: [null, 'a'] }), false);
  assert.equal(when({ contains: [5, 5] }), false);
});

test('exists / truthy', () => {
  assert.equal(when({ exists: '{{zero}}' }), true);
  assert.equal(when({ exists: '{{nil}}' }), false);
  assert.equal(when({ exists: '{{missing.x}}' }), false);
  for (const value of ['false', '0', '', 0, null, [], '{{missing}}', '{{empty}}', NaN]) {
    assert.equal(when({ truthy: value }), false, JSON.stringify(value));
  }
  for (const value of ['no', 1, {}, [0], '{{name}}', ' ']) {
    assert.equal(when({ truthy: value }), true, JSON.stringify(value));
  }
});

test('and / or / not', () => {
  const yes = { eq: [1, 1] };
  const no = { eq: [1, 2] };
  assert.equal(when({ and: [] }), true);
  assert.equal(when({ or: [] }), false);
  assert.equal(when({ and: [yes, no] }), false);
  assert.equal(when({ and: [yes, yes] }), true);
  assert.equal(when({ or: [no, yes] }), true);
  assert.equal(when({ not: { or: [no, { and: [yes, no] }] } }), true);
});

test('malformed conditions throw and name the problem', () => {
  /** @type {Array<[unknown, RegExp]>} */
  const cases = [
    [null, /got null/], [undefined, /got undefined/], ['{{n}}', /got string/], [[], /got array/],
    [{}, /exactly one operator/],
    [{ eq: [1, 1], ne: [1, 2] }, /"eq", "ne"/], [{ equals: [1, 1] }, /unknown operator "equals"/],
    [{ constructor: [1, 1] }, /unknown operator/], [{ eq: 1 }, /array of two operands/],
    [{ eq: [1] }, /exactly two operands, got 1/],
    [{ and: {} }, /array of conditions/], [{ not: [] }, /at not: .*got array/],
    [{ or: [{ eq: [1, 1] }, { and: [{ gt: [1] }] }] }, /at or\.1\.and\.0: "gt"/],
    [{ and: new Array(1) }, /got undefined/],
  ];
  for (const [cond, message] of cases) assert.throws(() => when(cond), { name: 'ValidationError', message });
  /** @type {any} */
  const loop = {};
  loop.not = loop;
  assert.throws(() => when(loop), { name: 'ValidationError', message: /nested too deeply/ });
});
