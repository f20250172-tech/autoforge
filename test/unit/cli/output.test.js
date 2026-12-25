// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, createOutput, displayWidth, fit, formatTable, oneLine } from '../../../src/cli/output.js';

function sink(extra = {}) {
  const stream = { text: '', write: (/** @type {string} */ s) => void (stream.text += s), ...extra };
  return stream;
}

test('text from models and programs cannot control the terminal', () => {
  assert.equal(cleanText('\x1b[2J\x1b[1;1Hhi\x1b]0;title\x07 \x1b]8;;http://evil\x1b\\link\x1b]8;;\x1b\\'), 'hi link');
  assert.equal(cleanText('safe\rEVIL\x08\x00\x9b31m'), 'safe\nEVIL31m');
  assert.equal(cleanText('a\u202egpj.exe'), 'agpj.exe');
  assert.equal(cleanText('tab\tand\r\nline'), 'tab\tand\nline');
  assert.equal(oneLine(' a\n\n b\x1b[31m '), 'a b');
  assert.equal(oneLine(null), '');
});

test('colours only on a terminal, and never with NO_COLOR', () => {
  /** @param {object} stream @param {Record<string, string>} env */
  const print = (stream, env) => {
    const stdout = sink(stream);
    createOutput({ stdout, stderr: sink(), env, platform: 'linux' }).print('x\x1b[31my', 'green');
    return stdout.text;
  };
  assert.equal(print({ isTTY: true }, {}), '\x1b[32mxy\x1b[0m\n');
  assert.equal(print({ isTTY: true }, { NO_COLOR: '1' }), 'xy\n');
  assert.equal(print({ isTTY: true }, { TERM: 'dumb' }), 'xy\n');
  assert.equal(print({}, {}), 'xy\n');
});

test('typographic characters are replaced where the terminal may not have them', () => {
  /** @param {NodeJS.Platform} platform @param {Record<string, string>} env */
  const print = (platform, env) => {
    const stdout = sink();
    createOutput({ stdout, stderr: sink(), env, platform }).print('\u201cA\u201d \u2014 b\u2026');
    return stdout.text;
  };
  assert.equal(print('win32', {}), '"A" - b...\n');
  assert.equal(print('win32', { WT_SESSION: '1' }), '\u201cA\u201d \u2014 b\u2026\n');
  assert.equal(print('linux', { LANG: 'C' }), '"A" - b...\n');
});

test('--json and --quiet', () => {
  const stdout = sink();
  const json = createOutput({ stdout, stderr: sink(), env: {}, json: true });
  json.print('no');
  json.info('no');
  json.table([], []);
  assert.equal(json.json({ a: 1 }), true);
  assert.deepEqual(JSON.parse(stdout.text), { a: 1 });
  const quietOut = sink();
  const quiet = createOutput({ stdout: quietOut, stderr: sink(), env: {}, quiet: true });
  quiet.info('hint');
  quiet.print('result');
  assert.equal(quiet.json({}), false);
  assert.equal(quietOut.text, 'result\n');
});

test('tables fit the terminal and keep ids whole', () => {
  const rows = [{ id: 'run_0123456789abcdef', title: 'x'.repeat(200) }, { id: 'run_1', title: 'two\nlines' }];
  const columns = [
    { title: 'ID', value: (/** @type {any} */ r) => r.id, fixed: true },
    { title: 'TITLE', value: (/** @type {any} */ r) => r.title },
  ];
  const lines = formatTable(columns, rows, 60);
  assert.ok(lines.every((line) => displayWidth(line) <= 60), lines.join('\n'));
  assert.match(lines[1], /^run_0123456789abcdef {2}x+\.\.\.$/);
  assert.match(lines[2], /^run_1 {17}two lines$/);
  assert.match(formatTable(columns, rows, 10)[1], /run_0123456789abcdef/, 'ids stay whole even when nothing fits');
  assert.equal(formatTable(columns, rows, Infinity)[1].length, 20 + 2 + 200);
  assert.equal(displayWidth('\u65e5\u672c'), 4);
  assert.equal(fit('\u65e5\u672c\u8a9e\u65e5\u672c\u8a9e', 8), '\u65e5\u672c...');
});
