import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { promisify } from 'node:util';
import { createFakeClock } from '../../../src/core/clock.js';
import { ValidationError } from '../../../src/core/errors.js';
import { createLogger } from '../../../src/core/log.js';
import { useTempDir } from '../../helpers/tmp.js';

// Local time, so the expected text does not depend on the time zone of the machine.
const NOW = new Date(2025, 0, 2, 3, 4, 5, 6).getTime();

function capture() {
  const chunks = [];
  return { write: (text) => chunks.push(text), text: () => chunks.join('') };
}

/** Logger writing to memory, plus the data object of the last line. */
function memoryLogger(options = {}) {
  const stream = capture();
  const logger = createLogger({ scope: 'test', level: 'debug', stream, clock: createFakeClock(NOW), ...options });
  const lastData = () => JSON.parse(stream.text().trimEnd().split('\n').at(-1).replace(/^.*? {2}m /, ''));
  return { logger, stream, lastData };
}

const readJsonLines = (file) =>
  fs.readFileSync(file, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));

function setLevelEnv(t, value) {
  const saved = process.env.FORGE_LOG_LEVEL;
  t.after(() => {
    if (saved === undefined) delete process.env.FORGE_LOG_LEVEL;
    else process.env.FORGE_LOG_LEVEL = saved;
  });
  if (value === undefined) delete process.env.FORGE_LOG_LEVEL;
  else process.env.FORGE_LOG_LEVEL = value;
}

test('human-readable line format', () => {
  const { logger, stream } = memoryLogger();
  logger.info('hello world', { a: 1, b: { c: 'x' } });
  logger.warn('no data');
  logger.error('empty data', {});
  assert.equal(
    stream.text(),
    '03:04:05.006 INFO test  hello world {"a":1,"b":{"c":"x"}}\n' +
      '03:04:05.006 WARN test  no data\n' +
      '03:04:05.006 ERROR test  empty data\n',
  );
});

test('JSON lines in the file, creating its directory', (t) => {
  const file = path.join(useTempDir(t), 'logs', 'forge.log');
  const { logger } = memoryLogger({ file });
  logger.info('one\ntwo', { a: 1 });
  logger.debug('plain');
  assert.deepEqual(readJsonLines(file), [
    { ts: NOW, level: 'info', scope: 'test', message: 'one\ntwo', data: { a: 1 } },
    { ts: NOW, level: 'debug', scope: 'test', message: 'plain', data: {} },
  ]);
});

test('level: option, then FORGE_LOG_LEVEL, then info', (t) => {
  const levelsWritten = (level) => {
    const { logger, stream } = memoryLogger({ level });
    for (const name of ['debug', 'info', 'warn', 'error']) logger[name]('x');
    return stream.text().trim().split('\n').map((line) => line.split(' ')[1]);
  };
  setLevelEnv(t, undefined);
  assert.deepEqual(levelsWritten(undefined), ['INFO', 'WARN', 'ERROR']);
  assert.deepEqual(levelsWritten('debug'), ['DEBUG', 'INFO', 'WARN', 'ERROR']);
  process.env.FORGE_LOG_LEVEL = ' Error ';
  assert.deepEqual(levelsWritten(undefined), ['ERROR']);
  assert.deepEqual(levelsWritten('warn'), ['WARN', 'ERROR']);
  process.env.FORGE_LOG_LEVEL = 'constructor';
  assert.deepEqual(levelsWritten(undefined), ['INFO', 'WARN', 'ERROR']);
});

test('child loggers extend the scope and share level and destinations', (t) => {
  const file = path.join(useTempDir(t), 'x.log');
  const { logger, stream } = memoryLogger({ file, level: 'info' });
  const child = logger.child('llm').child('router');
  child.debug('hidden');
  child.info('shown');
  logger.info('parent');
  assert.equal(stream.text(), '03:04:05.006 INFO test.llm.router  shown\n03:04:05.006 INFO test  parent\n');
  assert.deepEqual(readJsonLines(file).map((record) => record.scope), ['test.llm.router', 'test']);
});

test('values under secret-looking keys are redacted at every depth, in both destinations', (t) => {
  const file = path.join(useTempDir(t), 'x.log');
  const { logger, stream } = memoryLogger({ file });
  const S = 'hunter2-value';
  logger.info('m', {
    key: S,
    apiKey: S,
    'x-api-key': S,
    API_KEY: S,
    accessToken: S,
    tokens: [S],
    clientSecret: S,
    secrets: { inner: S },
    Password: S,
    passwd: S,
    numericPassword: 1234567,
    nested: { list: [{ headers: { Authorization: `Bearer ${S}`, Cookie: S } }] },
  });
  logger.error('m', { err: Object.assign(new Error('failed'), { details: { token: S } }) });
  for (const text of [stream.text(), fs.readFileSync(file, 'utf8')]) {
    assert.ok(!text.includes(S) && !text.includes('1234567'), text);
    assert.ok(text.includes('"apiKey":"[redacted]"'));
  }
});

test('token counts, flags and absent secrets stay readable', () => {
  const { logger, lastData } = memoryLogger();
  const data = { promptTokens: 812, max_tokens: 2000, hasKey: true, secretName: null, name: 'n' };
  logger.info('m', data);
  assert.deepEqual(lastData(), data);
});

test('logging does not modify the data it is given', () => {
  const { logger } = memoryLogger();
  const data = { apiKey: 'abc', nested: { token: 'def' } };
  logger.info('m', data);
  assert.deepEqual(data, { apiKey: 'abc', nested: { token: 'def' } });
});

test('errors are logged with message, code, details and cause; stacks only go to the file', (t) => {
  const file = path.join(useTempDir(t), 'x.log');
  const { logger, stream, lastData } = memoryLogger({ file });
  const err = new ValidationError('bad input', [{ path: 'a', message: 'required' }]);
  err.cause = new TypeError('root cause');
  logger.error('m', { err, stack: 'node-web' });
  const shown = lastData();
  assert.equal(shown.err.name, 'ValidationError');
  assert.equal(shown.err.message, 'bad input');
  assert.equal(shown.err.code, 'E_VALIDATION');
  assert.deepEqual(shown.err.details, { errors: [{ path: 'a', message: 'required' }] });
  assert.equal(shown.err.cause.message, 'root cause');
  assert.ok(!stream.text().includes('log.test.js'), 'no stack in the console');
  assert.equal(shown.stack, 'node-web', 'other data called "stack" is kept');
  assert.match(readJsonLines(file)[0].data.err.stack, /log\.test\.js/);
});

test('data that JSON cannot represent never breaks logging', () => {
  const { logger, lastData } = memoryLogger();
  const cyclic = { name: 'c' };
  cyclic.self = cyclic;
  const shared = { s: 1 };
  let deep = {};
  for (let i = 0; i < 10_000; i++) deep = { deep };
  const hostile = { get boom() { throw new Error('getter'); } };
  const selfJson = { toJSON() { return this; } };
  logger.info('m', {
    cyclic,
    twice: [shared, shared],
    big: 12n,
    bytes: Buffer.from('raw bytes'),
    date: new Date(0),
    fn: () => 1,
    hostile,
    selfJson,
    deep,
    fine: 'yes',
  });
  const data = lastData();
  assert.deepEqual(data.cyclic, { name: 'c', self: '[circular]' });
  assert.deepEqual(data.twice, [{ s: 1 }, { s: 1 }], 'a repeated object is not a cycle');
  assert.equal(data.big, '12');
  assert.equal(data.bytes, '[9 bytes]');
  assert.equal(data.date, '1970-01-01T00:00:00.000Z');
  assert.ok(!('fn' in data));
  assert.equal(data.hostile, '[unreadable]');
  assert.equal(data.selfJson, '[circular]');
  assert.ok(JSON.stringify(data.deep).includes('[truncated]'));
  assert.equal(data.fine, 'yes');
});

test('odd arguments do not throw', () => {
  const { logger, stream } = memoryLogger();
  for (const message of [undefined, null, 5, Symbol('s'), Object.create(null)]) {
    logger.info(/** @type {any} */ (message), /** @type {any} */ ('text data'));
  }
  assert.ok(stream.text().includes('undefined "text data"\n'));
});

test('untrusted text cannot forge lines or send terminal escape sequences', () => {
  const { logger, stream } = memoryLogger();
  logger.info('a\r\nb\tc\u001b[31mred\u009b2J\u2028end', { 'k\n': 'v\u009b\u007f' });
  const text = stream.text();
  assert.equal(text.split('\n').length, 2, 'one line');
  assert.doesNotMatch(text.trimEnd(), /[\u0000-\u001f\u007f-\u009f\u2028]/);
  assert.ok(text.includes('a\\r\\nb\\tc\\u001b[31mred'));
});

test('the file rotates before exceeding the limit and keeps three old files', (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'x.log');
  const { logger } = memoryLogger({ file, stream: null, maxFileBytes: 300 });
  for (let i = 0; i < 40; i++) logger.info(`message ${i}`);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['x.log', 'x.log.1', 'x.log.2', 'x.log.3']);
  const newestLast = ['x.log.3', 'x.log.2', 'x.log.1', 'x.log'].flatMap((name) => {
    assert.ok(fs.statSync(path.join(dir, name)).size <= 300, name);
    return readJsonLines(path.join(dir, name)).map((record) => Number(record.message.split(' ')[1]));
  });
  assert.deepEqual(newestLast, Array.from({ length: newestLast.length }, (_, i) => 40 - newestLast.length + i));
});

test('one record larger than the limit is written once, without rotating empty files', (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'x.log');
  const { logger } = memoryLogger({ file, stream: null, maxFileBytes: 10 });
  logger.info('first, too large');
  assert.deepEqual(fs.readdirSync(dir), ['x.log']);
  logger.info('second, too large');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['x.log', 'x.log.1']);
});

test('when the file cannot be renamed, logging continues and older files are not pushed out', (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'x.log');
  for (const n of [1, 2, 3]) fs.writeFileSync(`${file}.${n}`, `old ${n}`);
  const realRename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === file) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    realRename(from, to);
  });
  const { logger } = memoryLogger({ file, stream: null, maxFileBytes: 10 });
  for (let i = 0; i < 10; i++) logger.info(`m${i}`);
  assert.equal(readJsonLines(file).length, 10);
  assert.equal(fs.readFileSync(`${file}.2`, 'utf8'), 'old 1');
  assert.equal(fs.readFileSync(`${file}.3`, 'utf8'), 'old 2');
});

test('a deleted log directory is created again', (t) => {
  const dir = path.join(useTempDir(t), 'logs');
  const file = path.join(dir, 'x.log');
  const { logger } = memoryLogger({ file });
  logger.info('a');
  fs.rmSync(dir, { recursive: true });
  logger.info('b');
  assert.deepEqual(readJsonLines(file).map((record) => record.message), ['b']);
});

test('a failing destination neither throws nor silences the other one', async (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'x.log');
  const throwing = { write() { throw new Error('stream broken'); } };
  createLogger({ scope: 's', level: 'info', stream: throwing, file }).info('to file');
  assert.equal(readJsonLines(file).length, 1);

  const { logger, stream } = memoryLogger({ file: dir }); // the "file" is a directory
  logger.info('to stream');
  assert.match(stream.text(), /to stream/);

  // Real streams report failures later, as an 'error' event that would be fatal without a listener.
  const failing = new Writable({ write: (chunk, encoding, done) => done(new Error('EPIPE')) });
  const viaFailing = createLogger({ scope: 's', level: 'info', stream: failing, file });
  viaFailing.info('one');
  await new Promise((resolve) => setImmediate(resolve));
  viaFailing.info('two');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(failing.destroyed);
  assert.equal(readJsonLines(file).length, 3);
});

test('many loggers on one stream add a single error listener', () => {
  const stream = new Writable({ write: (chunk, encoding, done) => done() });
  for (let i = 0; i < 50; i++) createLogger({ scope: `s${i}`, level: 'info', stream }).info('x');
  assert.equal(stream.listenerCount('error'), 1);
});

test('a broken clock does not break the caller', () => {
  const { logger } = memoryLogger({ clock: { now() { throw new Error('no time'); } } });
  logger.info('x');
});

test('the default destination is stderr, never stdout', async () => {
  const url = JSON.stringify(new URL('../../../src/core/log.js', import.meta.url).href);
  const source = `const { createLogger } = await import(${url});
    createLogger({ scope: 'cli', level: 'info' }).info('hi');`;
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', source]);
  assert.equal(stdout, '');
  assert.match(stderr, /^\d\d:\d\d:\d\d\.\d{3} INFO cli {2}hi\n$/);
});

test('log files are private, new, rotated and existing ones', { skip: process.platform === 'win32' }, (t) => {
  const dir = useTempDir(t);
  const file = path.join(dir, 'deep', 'forge.log');
  const mode = (target) => (fs.statSync(target).mode & 0o777).toString(8);
  createLogger({ scope: 'a', stream: null, file }).info('first');
  assert.deepEqual([mode(path.dirname(file)), mode(file)], ['700', '600']);
  fs.chmodSync(file, 0o644);
  fs.writeFileSync(`${file}.1`, '', { mode: 0o644 });
  createLogger({ scope: 'a', stream: null, file }).info('second');
  assert.deepEqual([mode(file), mode(`${file}.1`)], ['600', '600']);
  createLogger({ scope: 'a', stream: null, file, maxFileBytes: 10 }).info('third');
  assert.deepEqual([mode(file), mode(`${file}.1`)], ['600', '600']);
});
