// @ts-check
/** What a step may not do to files of earlier steps, and in which order it writes its own. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateFile } from '../../../../src/builder/generate.js';
import { orderFiles, placeTests } from '../../../../src/builder/scratch.js';
import { changedFileProblems, exportedNames } from '../../../../src/builder/steps/changed.js';
import { createMockLlm } from '../../../../src/llm/mock.js';
import { useTempDir } from '../../../helpers/tmp.js';

test('every way to export a name is read', () => {
  assert.deepEqual(exportedNames(`export const a = 1;
export async function b(x) {}
export class C {}
export { d, e as f };
export default function g() {}
const hidden = 2;`), ['a', 'b', 'C', 'd', 'f', 'default']);
});

/** @param {import('node:test').TestContext} t @param {string} file @param {string | null} before @param {string} now */
function changed(t, file, before, now) {
  const root = useTempDir(t);
  for (const [dir, content] of /** @type {Array<[string, string | null]>} */ ([['project', before], ['copy', now]])) {
    fs.mkdirSync(path.join(root, dir, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(root, dir, 'package.json'), '{"type":"module"}');
    if (content !== null) fs.writeFileSync(path.join(root, dir, file), content);
  }
  return changedFileProblems({ projectDir: path.join(root, 'copy'), step: { projectDir: path.join(root, 'project') } }, file, now);
}
const module = (/** @type {string[]} */ ...sql) => `export const feature = { migrations: ${JSON.stringify(sql)} };`;

test('a changed file keeps its exports; more of them, and another content, are fine', async (t) => {
  assert.match((await changed(t, 'src/a.js', 'export const a = 1, x = 0;\nexport const b = 2;', 'export const a = 1;')).join(), /no longer exports b, which/);
  assert.deepEqual(await changed(t, 'src/a.js', 'export const a = 1;', 'export const a = 2;\nexport const c = 3;'), []);
  assert.match((await changed(t, 'public/a.js', 'export const a = 1;', 'const a = 1;')).join(), /no longer exports a/, 'a script of a page too');
  assert.deepEqual(await changed(t, 'src/a.js', null, 'const nothing = 1;'), [], 'a new file has nothing to lose');
});

test('SQL that has run stays as it is; another text at the end is fine', async (t) => {
  const file = 'src/features/01-a.js';
  assert.match((await changed(t, file, module('A', 'B'), module('A', 'B2'))).join(), /SQL text number 2 in "migrations" was changed or removed/);
  assert.match((await changed(t, file, module('A', 'B'), module('A'))).join(), /number 2/);
  assert.match((await changed(t, file, module('A'), module('new', 'A'))).join(), /number 1/);
  assert.deepEqual(await changed(t, file, module('A'), module('A', 'B')), []);
});

test('a test of a finished step is never written again, whoever asks for it', async (t) => {
  const dir = useTempDir(t);
  const llm = createMockLlm();
  const file = /** @type {any} */ ({ path: 'test/01-a.test.js', kind: 'test', purpose: 'x', exports: [], dependsOn: [], covers: [], approxLines: 5 });
  const env = /** @type {any} */ ({ projectDir: dir, llm, log: () => {}, step: { locks: { 'test/01-a.test.js': 'digest' } } });
  const result = await generateFile(env, file, () => []);
  assert.deepEqual([result.ok, llm.calls.length], [false, 0]);
  assert.match(result.problems[0], /test of a finished step/);
});

/** When each file is written, and with which file each test is run. @param {Array<[string, string[]]>} files */
function sequence(files) {
  const plan = /** @type {any} */ ({ files: files.map(([name, dependsOn]) => ({ path: name, dependsOn, kind: name.startsWith('test/') ? 'test' : name.startsWith('public/') ? 'asset' : 'source' })) });
  const order = /** @type {any[]} */ (orderFiles(plan));
  const { writtenBefore, writtenAfter, unitOf } = placeTests(order, new Map(plan.files.map((/** @type {any} */ f) => [f.path, f])), true);
  const names = (/** @type {any[] | undefined} */ list) => (list ?? []).map((f) => f.path);
  return {
    written: order.filter((f) => f.kind !== 'test').flatMap((f) => [...names(writtenBefore.get(f.path)), f.path, ...names(writtenAfter.get(f.path))]),
    run: Object.fromEntries([...unitOf].map(([file, tests]) => [file, names(tests)])),
  };
}
const [M, R, P] = ['src/features/01-a.js', 'test/01-a.test.js', 'test/01-a.page.test.js'];

test('the page test is written after every page and before the first script, and run when the last script is there', () => {
  const pages = ['public/a.html', 'public/b.html'];
  assert.deepEqual(sequence([[M, []], ['public/a.html', []], ['public/b.html', []], ['public/a.js', ['public/a.html', M]], ['public/b.js', ['public/b.html', M]], [R, [M]], [P, [M, ...pages, 'public/a.js', 'public/b.js']]]), {
    written: [R, M, ...pages, P, 'public/a.js', 'public/b.js'], run: { [M]: [R], 'public/b.js': [P] },
  });
});

test('when only the page itself changes, its test is written after it', () => {
  assert.deepEqual(sequence([[M, []], ['public/a.html', []], [R, [M]], [P, [M, 'public/a.html']]]), { written: [R, M, 'public/a.html', P], run: { [M]: [R], 'public/a.html': [P] } });
});
