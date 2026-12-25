// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ForgeError } from '../../../src/core/errors.js';
import { HIDDEN, createRedactor, hideHeaders, redactData, redactError, revealHeaders } from '../../../src/core/redact.js';

const KEY = 'sk-a/b+c&d"e-1234567890';

test('a secret is masked in every spelling a server may use', () => {
  const redact = createRedactor([undefined, '', KEY]);
  const lower = encodeURIComponent(KEY).replace(/%[0-9A-F]{2}/g, (code) => code.toLowerCase());
  for (const spelling of [
    KEY, encodeURIComponent(KEY), lower, JSON.stringify({ KEY }), KEY.replace('&', '&amp;').replace('"', '&quot;'),
  ]) {
    const text = redact(`before ${spelling} between ${spelling} after`);
    assert.doesNotMatch(text, /sk-a/, spelling);
    assert.match(text, /^before .*7890.* between .*7890.* after$/);
  }
});

test('the key inside an authorization header is masked, the word before it is not', () => {
  const redact = createRedactor([`Bearer ${KEY}`]);
  assert.equal(redact(`Bearer token refused: ${KEY}`), 'Bearer token refused: ••••7890');
  assert.equal(redact(`got "Bearer ${KEY}"`), 'got "••••7890"');
});

test('short values stay, patterns have no special meaning, and without secrets nothing changes', () => {
  assert.equal(createRedactor(['1', 'abc'])('HTTP 401 abc'), 'HTTP 401 abc');
  assert.equal(createRedactor(['a.*b(c'])('a.*b(c axxb(c'), '•••• axxb(c');
  assert.equal(createRedactor([undefined])('text'), 'text');
  assert.equal(createRedactor(['\ud800-broken-secret'])('x \ud800-broken-secret'), 'x ••••cret');
});

test('data and errors are cleaned to the last level', () => {
  const redact = createRedactor([KEY]);
  assert.deepEqual(redactData({ a: [KEY, 1, null], [KEY]: { b: KEY } }, redact), {
    a: ['••••7890', 1, null], '••••7890': { b: '••••7890' },
  });
  const inner = new Error(`inner ${KEY}`);
  const err = new ForgeError(`outer ${KEY}`, { details: { list: [KEY] }, cause: inner });
  assert.equal(redactError(err, redact), err);
  assert.equal(err.message, 'outer ••••7890');
  assert.ok(![err.stack, JSON.stringify(err), inner.message, inner.stack].join().includes(KEY));
  const platform = new DOMException(`aborted ${KEY}`);
  assert.equal(redactError(platform, redact).message, 'aborted ••••7890');
});

test('hidden headers show nothing and give their values only to revealHeaders', () => {
  const headers = hideHeaders(['api-key'], () => ({ 'api-key': KEY }));
  assert.deepEqual(headers, { 'api-key': HIDDEN });
  assert.ok(!JSON.stringify(headers).includes(KEY));
  assert.deepEqual(revealHeaders(headers), { 'api-key': KEY });
  assert.deepEqual(revealHeaders({ ...headers }), { 'api-key': HIDDEN });
  assert.deepEqual(revealHeaders({ plain: 'x' }), { plain: 'x' });
  assert.deepEqual(revealHeaders(undefined), {});
});
