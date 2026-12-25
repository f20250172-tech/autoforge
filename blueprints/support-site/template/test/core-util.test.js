// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { createLogger, redact } from '../src/log.js';
import {
  clamp, deepFreeze, escapeAttr, escapeHtml, formatDateTime, formatMoney, HttpError, isPlainObject, maskSecret, newId,
  nowIso, randomToken, readTextFile, safeJsonParse, sha256, timingSafeEqualStr, validationError,
} from '../src/util.js';
import { removeDir, tempDir } from './helpers.js';

test('ids and tokens are long, random and URL-safe', () => {
  assert.match(newId(), /^[0-9a-f]{32}$/);
  assert.match(newId('msg'), /^msg_[0-9a-f]{32}$/);
  assert.match(randomToken(), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(new Set(Array.from({ length: 1000 }, () => newId())).size, 1000);
});

test('HTML escaping covers every character that can leave its context', () => {
  assert.equal(escapeHtml(`<img src=x onerror="a('b')">&amp;`),
    '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;amp;');
  assert.equal(escapeHtml(null) + escapeHtml(undefined), '');
  assert.equal(escapeHtml(0), '0');
  assert.equal(escapeAttr('a\n"`'), 'a&#10;&quot;&#96;');
});

test('small helpers', () => {
  assert.deepEqual([clamp(5, 1, 3), clamp(-1, 0, 3), clamp(2, 0, 3)], [3, 0, 2]);
  assert.equal(nowIso(0), '1970-01-01T00:00:00.000Z');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.deepEqual(safeJsonParse('{"a":1}', null), { a: 1 });
  for (const bad of ['', null, undefined, '{', 'nope']) assert.equal(safeJsonParse(bad, 'fb'), 'fb');
  assert.equal(safeJsonParse('null', 'fb'), null);
  assert.deepEqual([{}, Object.create(null), [], null, new Date(), 'x'].map(isPlainObject), [true, true, false, false, false, false]);
  assert.equal(timingSafeEqualStr('abc', 'abc'), true);
  for (const other of ['abd', 'ab', '', undefined, null, 5]) assert.equal(timingSafeEqualStr('abc', other), false);
  assert.equal(maskSecret('sk-1234567890'), '••••7890');
  assert.equal(maskSecret('12345678'), '••••', 'short secrets reveal nothing');
  assert.equal(maskSecret(''), '');
  const frozen = deepFreeze({ a: [{ b: 1 }] });
  assert.throws(() => { frozen.a[0].b = 2; }, TypeError);
});

test('money and dates are formatted for the locale and survive bad input', () => {
  assert.equal(formatMoney(450, 'USD', 'en'), '$450');
  assert.equal(formatMoney(1450.5, 'USD', 'en'), '$1,450.50');
  assert.match(formatMoney(1450, 'EUR', 'de'), /^1\.450\s€$/);
  assert.equal(formatMoney(null, 'USD') + formatMoney(undefined, 'USD') + formatMoney(NaN, 'USD'), '');
  assert.equal(formatMoney(5, 'not-a-currency'), '5 not-a-currency');
  assert.equal(formatDateTime(0, 'en', { dateStyle: 'medium', timeZone: 'UTC' }), 'Jan 1, 1970');
  assert.equal(formatDateTime(null) + formatDateTime(NaN), '');
  assert.equal(formatDateTime(0, 'not a locale'), '1970-01-01T00:00:00.000Z');
});

test('HttpError picks a code for the status', () => {
  assert.equal(new HttpError(404, 'x').code, 'not_found');
  assert.equal(new HttpError(418, 'x').code, 'bad_request');
  assert.equal(new HttpError(502, 'x').code, 'internal');
  const err = validationError({ name: 'Required' });
  assert.deepEqual([err.status, err.code, err.fields], [400, 'validation', { name: 'Required' }]);
});

test('text files written by Windows editors are decoded', (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const file = path.join(dir, 'a.txt');
  fs.writeFileSync(file, '\uFEFFPORT=1é', 'utf8');
  assert.equal(readTextFile(file), 'PORT=1é');
  fs.writeFileSync(file, Buffer.from('\uFEFFPORT=1é', 'utf16le'));
  assert.equal(readTextFile(file), 'PORT=1é');
});

/** @param {Parameters<typeof createLogger>[0]} [options] */
function capture(options = {}) {
  /** @type {string[]} */
  const lines = [];
  const log = createLogger({ clock: { now: () => 0 }, stream: { write: (l) => lines.push(l) }, ...options });
  return { log, lines };
}

test('logger: levels, bindings and one line per entry', () => {
  const { log, lines } = capture({ level: 'warn' });
  log.debug('no');
  log.info('no');
  log.warn('careful', { n: 1 });
  log.child({ job: 'x' }).error('broken');
  assert.deepEqual(lines, [
    '1970-01-01T00:00:00.000Z WARN  careful {"n":1}\n',
    '1970-01-01T00:00:00.000Z ERROR broken {"job":"x"}\n',
  ]);
  const silent = capture({ level: 'silent' });
  silent.log.error('no');
  assert.equal(silent.lines.length, 0);
});

test('logger: secrets never appear, in keys, nested values or text', () => {
  const { log, lines } = capture();
  const secret = 'S3CR3T-VALUE-42';
  log.info(`GET https://x.test/?apikey=${secret}&a=1 with Bearer ${secret}`, {
    password: secret, apiKey: secret, WA_CLOUD_ACCESS_TOKEN: secret, SMTP_PASS: secret, cookie: secret,
    nested: [{ headers: { Authorization: `Bearer ${secret}`, 'x-csrf-token': secret } }],
    err: new Error(`failed: https://x.test/?access_token=${secret}`),
    harmless: 'visible',
  });
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes(secret), lines[0]);
  assert.match(lines[0], /"harmless":"visible"/);
});

test('logger: visitor text cannot forge lines or control the terminal', () => {
  const { log, lines } = capture();
  log.error('name: a\n2020-01-01 ERROR fake\u001b[2J', { err: new Error('x\u001b[31m\u009bfake') });
  assert.ok(!/[\u001b\u009b]/.test(lines[0]));
  assert.ok(lines[0].split('\n').slice(1).every((l) => l === '' || l.startsWith('    ')), 'only the indented stack follows');
});

test('logger: never throws, whatever it is given', () => {
  const { log, lines } = capture();
  /** @type {any} */
  const cyclic = { big: 10n, sym: Symbol('s'), fn() {}, date: new Date(NaN), bytes: new Uint8Array(3) };
  cyclic.self = cyclic;
  log.info('odd', cyclic);
  assert.match(lines[0], /"self":"\[circular\]"/);
  log.info('getter', { get x() { throw new Error('boom'); } });
  log.info('hostile', { value: { get x() { throw new Error('boom'); } } });
  log.info(/** @type {any} */ (undefined), /** @type {any} */ (null));
  const broken = createLogger({ stream: { write() { throw new Error('EPIPE'); } } });
  broken.error('still fine');
  assert.equal(lines.length, 3, 'a getter on the fields object itself loses the entry, everything else is logged');
});

test('credentials are removed from text, ordinary sentences are not', () => {
  assert.equal(redact('Authorization: Basic dXNlcjpwYXNzd29yZA=='), 'Authorization: Basic [redacted]');
  assert.equal(redact('bearer abc.def-ghi123'), 'Bearer [redacted]');
  for (const text of ['Basic information please', 'I need basic understanding', 'is the token of love = oak?']) assert.equal(redact(text), text);
});

test('redact keeps shared (not circular) references and limits depth', () => {
  const shared = { a: 1 };
  assert.deepEqual(redact({ x: shared, y: shared }), { x: { a: 1 }, y: { a: 1 } });
  /** @type {any} */
  let deep = {};
  for (let i = 0; i < 10_000; i++) deep = { deep };
  assert.ok(JSON.stringify(redact(deep)).length < 200);
});
