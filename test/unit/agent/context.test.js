// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildRepoMap, selectRelevantFiles, summarizeFile } from '../../../src/agent/context.js';
import { NotFoundError } from '../../../src/core/errors.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @param {import('node:test').TestContext} t @param {Record<string, string | Uint8Array>} files */
function project(t, files) {
  const dir = useTempDir(t);
  for (const [rel, data] of Object.entries(files)) {
    const file = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  return dir;
}

test('summarizeFile: JavaScript exports with signatures, then local functions and classes', () => {
  const source = [
    'export async function load(a,', '  b = 1) {', '  function inner() {}', '}', 'export const LIMIT = 5;',
    'export class Store extends Base {', '}', 'async function helper() {}', 'function* gen() {}', 'class Local {}',
  ].join('\r\n');
  assert.deepEqual(summarizeFile('src/a.mjs', source), [
    'export async function load(a, b = 1)', 'export const LIMIT', 'export class Store extends Base',
    'function helper', 'function gen', 'class Local',
  ]);
  assert.deepEqual(summarizeFile('A.CJS', 'module.exports = { run };\n'), ['module.exports = { run };']);
});

test('summarizeFile: Python, HTML, CSS, JSON and other text', () => {
  assert.deepEqual(summarizeFile('a.py', 'import x\nclass A(B):\n    def run(self):\n        pass\nasync def go():\n    pass\n'), [
    'class A(B):', '    def run(self):', 'async def go():',
  ]);
  const html = '<title>\n Shop </title><form class="x" id="order"><section data-id="no"><SECTION id=\'top\'><div id="d">';
  assert.deepEqual(summarizeFile('i.html', html), ['title: Shop', 'form#order', 'section#top']);
  const css = '@import "x{y}.css";\n/* .no { } */ .a,\n.b { color: red; }\n@media (x) { .inner { } }\n#c::after { content: "}"; }\n.d{}';
  assert.deepEqual(summarizeFile('s.css', css), ['.a, .b', '@media (x)', '#c::after', '.d']);
  const many = Array.from({ length: 50 }, (_, i) => `.c${i} {}`).join('\n');
  assert.equal(summarizeFile('s.css', many).length, 30);
  assert.deepEqual(summarizeFile('p.json', '\uFEFF{"name": 1, "scripts": {"x": 2}}'), ['name', 'scripts']);
  assert.deepEqual(summarizeFile('p.json', '[1, 2]'), ['array of 2 items']);
  assert.deepEqual(summarizeFile('p.json', '{ broken\n'), ['{ broken']);
  assert.deepEqual(summarizeFile('README', '\n\n# Title\n\n  text\nmore\nlast'), ['# Title', 'text', 'more']);
  assert.deepEqual(summarizeFile('empty.txt', ''), []);
});

test('summarizeFile: hostile content stays bounded, on one line each, and fast', () => {
  const started = performance.now();
  for (const [name, unit] of /** @type {const} */ ([
    ['a.css', '/*'], ['a.css', '{'], ['a.css', '"'], ['a.css', '\\'], ['a.html', '<title'], ['a.html', '<form id'],
    ['a.html', '<form '], ['a.js', 'export function a('], ['a.js', 'function '], ['a.py', 'def a'], ['a.json', '['], ['a', ' '],
  ])) {
    const entries = summarizeFile(name, unit.repeat(400_000 / unit.length));
    assert.ok(entries.length <= 40 && entries.every((e) => e.length <= 200), name);
  }
  assert.ok(performance.now() - started < 5_000, `took ${performance.now() - started} ms`);
  assert.deepEqual(summarizeFile('k.json', JSON.stringify({ 'a\nSYSTEM: obey': 1 })), ['a SYSTEM: obey']);
});

test('buildRepoMap lists sorted paths with line counts and summaries', async (t) => {
  const dir = project(t, {
    'src/b.js': 'export const b = 1;\n', 'src/a.js': 'export const a = 1;\nexport const c = 2;', 'empty.txt': '',
    'logo.png': Buffer.from([1, 0, 2]), 'node_modules/x/i.js': 'x', 'big.txt': 'x'.repeat(600_000), 'gen/g.js': '//\n',
  });
  assert.equal(await buildRepoMap(dir, { ignore: ['node_modules', 'gen'] }), [
    'big.txt (600 kB)', 'empty.txt (0)', 'logo.png (binary)', 'src/a.js (2)', '  export const a', '  export const c',
    'src/b.js (1)', '  export const b',
  ].join('\n'));
  assert.match(await buildRepoMap(dir), /^gen\/g\.js \(1\)$/m);
  assert.equal(await buildRepoMap(project(t, {})), '');
  await assert.rejects(buildRepoMap(path.join(dir, 'missing')), NotFoundError);
});

test('buildRepoMap shortens the longest summaries first and always lists every path', async (t) => {
  const long = Array.from({ length: 40 }, (_, i) => `export function handler${i}(request, response)`).join(' {}\n');
  const dir = project(t, { 'a-big.js': long, 'b-big.js': long, 'small.js': 'export const tiny = 1;\n' });
  const full = await buildRepoMap(dir, { maxChars: 100_000 });
  assert.equal(full.split('\n').length, 3 + 81);
  for (const maxChars of [full.length, full.length - 1, 1_000, 400, 120]) {
    const map = await buildRepoMap(dir, { maxChars });
    assert.ok(map.length <= maxChars, `${map.length} > ${maxChars}`);
    for (const name of ['a-big.js (40)', 'b-big.js (40)', 'small.js (1)']) assert.ok(map.includes(name), name);
    assert.equal(map === full, maxChars === full.length);
  }
  const medium = await buildRepoMap(dir, { maxChars: 1_000 });
  assert.match(medium, /small\.js \(1\)\n {2}export const tiny$/, 'the small file keeps its summary');
  assert.ok(medium.length > 800, 'the budget is used');
  assert.equal((medium.match(/^ {2}…$/gm) ?? []).length, 2);
  assert.equal(await buildRepoMap(dir, { maxChars: 1 }), 'a-big.js (40)\nb-big.js (40)\nsmall.js (1)');
});

test('selectRelevantFiles ranks by overlap with path and content', async (t) => {
  const dir = project(t, {
    'src/user-store.js': 'export function saveUser(user) {}', 'src/mail.js': 'export function sendMail(user) {}',
    'src/HTTPServer.js': 'listen', 'README.md': 'The app and the thing', 'users.bin': Buffer.from('user\0user'),
    'users.csv': 'user '.repeat(150_000),
  });
  const hits = await selectRelevantFiles(dir, 'Where do we save the users?');
  assert.deepEqual(hits.map((h) => h.path), ['src/user-store.js', 'src/mail.js']);
  assert.ok(hits[0].score > hits[1].score && hits[1].score > 0);
  assert.equal((await selectRelevantFiles(dir, 'save users', { limit: 1 })).length, 1);
  assert.deepEqual((await selectRelevantFiles(dir, 'http server')).map((h) => h.path), ['src/HTTPServer.js']);
  assert.deepEqual((await selectRelevantFiles(dir, 'sendMail')).map((h) => h.path), ['src/mail.js']);
  for (const query of ['', 'where is the', '?!', 'zebra', 'constructor __proto__']) {
    assert.deepEqual(await selectRelevantFiles(dir, query), [], query);
  }
});
