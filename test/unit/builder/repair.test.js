// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isWorse, namedLines, pickRepairTargets, quotesRealCode, repairProject } from '../../../src/builder/repair.js';
import { FITTED_CHECK } from '../../../src/builder/verify.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @param {string} check @param {string[]} files */
const failure = (check, ...files) => ({ check, title: `${check} ${files}`, detail: '', files });
/** @param {number} score @param {ReturnType<typeof failure>[]} failures @returns {any} */
const result = (score, ...failures) => ({ ok: failures.length === 0, score, failures, checks: [], testsPassed: 0, testsFailed: 0 });

test('a change is worse when it lowers the score or adds a lasting defect', () => {
  const missingTest = result(0.99, failure('files', 'test/a.test.js'));
  const revealed = result(0.7, failure('tests', 'src/a.js'));
  assert.equal(isWorse(revealed, missingTest), false, 'a test that is finally written may reveal a defect');
  assert.equal(isWorse(missingTest, revealed), true, 'but losing a test is never an improvement');
  assert.equal(isWorse(result(0.4, failure('smoke', 'server.js')), missingTest), true);
  assert.equal(isWorse(result(0.99, failure('secrets', 'src/a.js')), result(1)), true);
  assert.equal(isWorse(result(0.7, failure('secrets', 'src/a.js')), revealed), true);
  assert.equal(isWorse(result(0.6, failure('tests', 'src/a.js')), revealed), true);
  assert.equal(isWorse(result(1), revealed), false);

  const fitted = result(0.99, failure(FITTED_CHECK, 'src/a.js'));
  assert.equal(isWorse(revealed, fitted), false, 'without the fixed answer the test fails, which is the truth');
  assert.equal(isWorse(fitted, revealed), true, 'and writing a fixed answer is no repair');
  const worthless = result(0.9, { ...failure('tests', 'test/a.test.js'), ownFault: true });
  assert.equal(isWorse(revealed, worthless), false);
});

test('a finding of the reviewer counts only when it quotes code that is in the file', () => {
  const code = 'export function f(text) {\n  const words = text === "x y" ? 10 : count(text);\n  return words;\n}\n';
  const issue = (/** @type {string | undefined} */ quote, detail = 'It is wrong.') =>
    /** @type {any} */ ({ severity: 'high', file: 'a.js', title: 'Wrong', detail, suggestion: '', quote });
  for (const quote of ['const words = text === "x y" ? 10 : count(text);', '  const   words=text === "x y"', '```js\nconst words = text === "x y" ? 10 : count(text);\nreturn words;\n```', 'export function f(text) { ... return words;']) {
    assert.equal(quotesRealCode(issue(quote), code), true, quote);
  }
  assert.equal(quotesRealCode(issue(undefined, 'It says `const words = text === "x y" ? 10`.'), code), true, 'quoted in the description');
  for (const quote of [undefined, '', 'words', 'return', 'const total = text.length;', 'export function f(text) { ... return total;', '...']) {
    assert.equal(quotesRealCode(issue(quote), code), false, String(quote));
  }
  assert.equal(quotesRealCode(issue(undefined, 'The export `analyse({ text: string }) -> Result` is missing in `a.js`.'), code), false);
  assert.equal(quotesRealCode(issue('const words = text'), undefined), false, 'a file that nobody showed');
});

test('a test file is rewritten only when the file itself is at fault', () => {
  const env = /** @type {any} */ ({ plan: { files: [{ path: 'src/a.js', kind: 'source' }, { path: 'test/a.test.js', kind: 'test' }] } });
  const targets = (/** @type {any[]} */ ...failures) => pickRepairTargets(env, failures, 2).map((f) => f.path);
  assert.deepEqual(targets(failure('tests', 'src/a.js', 'test/a.test.js')), ['src/a.js']);
  assert.deepEqual(targets(failure('files', 'test/a.test.js')), ['test/a.test.js']);
  assert.deepEqual(targets({ ...failure('tests', 'test/a.test.js'), ownFault: true }), ['test/a.test.js']);
  assert.deepEqual(targets(failure('tests', 'src/a.js'), failure('secrets', 'test/a.test.js')), ['test/a.test.js', 'src/a.js']);
});

test('files that a check names line by line are the targets, all of them and nothing else', () => {
  const pages = ['public/a.html', 'public/b.html', 'public/c.js', 'public/d.js'];
  const env = /** @type {any} */ ({ plan: { files: [...pages.map((p) => ({ path: p, kind: 'asset', dependsOn: [] })), { path: 'src/app.js', kind: 'source', dependsOn: [] }] } });
  const named = { ...failure('tests', 'x'), files: pages, ownFault: true, lines: Object.fromEntries(pages.map((p) => [p, [`${p}:1: blocked`]])) };
  const targets = (/** @type {any[]} */ ...failures) => pickRepairTargets(env, failures, 2).map((f) => f.path);
  assert.deepEqual(targets(failure('tests', 'src/app.js'), named), pages);
  assert.deepEqual(targets(failure('tests', 'src/app.js')), ['src/app.js'], 'the next round takes what is left');
});

test('a named file that still shows the same defects after its rewrite does not keep the other failures waiting', () => {
  // As in a real build with a weak model: the page called an address that the server lacks. Six rounds rewrote the
  // page's script and never reached the server file whose own test failed with "no such table".
  const files = ['public/admin-main.js', 'src/admin.js', 'src/app.js', 'test/admin.test.js'];
  const env = /** @type {any} */ ({ plan: { files: files.map((p) => (
    { path: p, kind: p.startsWith('test/') ? 'test' : p.startsWith('src/') ? 'source' : 'asset', dependsOn: [] })) } });
  const page = { ...failure('tests', 'x'), files: ['public/admin-main.js'], ownFault: true,
    lines: { 'public/admin-main.js': ['public/admin-main.js:91: POST /api/admin/signups/…/delete is no route of this service'] } };
  const server = failure('tests', 'src/admin.js', 'test/admin.test.js');
  const targets = (/** @type {Set<string>} */ stuck) => pickRepairTargets(env, [server, page], 2, stuck).map((f) => f.path);

  assert.deepEqual(targets(new Set()), ['public/admin-main.js'], 'first the file a check names');
  assert.deepEqual(targets(new Set(['public/admin-main.js'])), ['src/admin.js'], 'then what else failed');
  assert.deepEqual(pickRepairTargets(env, [page], 2, new Set(['public/admin-main.js'])), [], 'and no request for nothing');
  // Several named files: the one that is stuck is left out, the others are still written.
  const two = { ...page, files: ['public/admin-main.js', 'src/app.js'],
    lines: { ...page.lines, 'src/app.js': ['src/app.js:3: something named'] } };
  assert.deepEqual(pickRepairTargets(env, [server, two], 2, new Set(['public/admin-main.js'])).map((f) => f.path), ['src/app.js']);
});

test('the same defect on another line after a rewrite is still the same defect', () => {
  const result = (/** @type {string[]} */ lines) => /** @type {any} */ ({ failures: [
    { check: 'tests', files: ['public/a.js'], lines: { 'public/a.js': lines } }, { check: 'tests', files: ['src/b.js'] },
  ] });
  const before = namedLines(result(['public/a.js:91: POST /x is no route', 'public/a.js:4: no element has the id "y"']), 'public/a.js');
  const moved = namedLines(result(['public/a.js:5: no element has the id "y"', 'public/a.js:97: POST /x is no route']), 'public/a.js');
  assert.deepEqual(before, moved, 'line numbers move when a file is written again');
  assert.notDeepEqual(before, namedLines(result(['public/a.js:91: POST /x is no route']), 'public/a.js'), 'one defect less is progress');
  assert.deepEqual(namedLines(result(['public/a.js:1: x']), 'src/b.js'), [], 'a file that no check names line by line');
});

test('a state that cannot be restored is reported and ends the repairs', async (t) => {
  const pathBefore = process.env.PATH;
  process.env.PATH = path.join(useTempDir(t), 'no-git-here');
  t.after(() => {
    process.env.PATH = pathBefore;
  });
  const dir = useTempDir(t);
  const file = path.join(dir, 'a.js');
  fs.writeFileSync(file, 'x');
  const ctx = /** @type {any} */ ({
    progress() {},
    async step(/** @type {string} */ key, /** @type {() => any} */ fn) {
      const value = await fn();
      if (key === 'repair:1:checkpoint') {
        fs.rmSync(file);
        fs.mkdirSync(path.join(file, 'in-the-way'), { recursive: true });
      }
      return value;
    },
  });
  const env = /** @type {any} */ ({ projectDir: dir, plan: { files: [{ path: 'a.js', kind: 'source', dependsOn: [] }] }, log() {} });
  const before = result(0.5, failure('syntax', 'a.js'));
  const out = await repairProject(ctx, env, before, { maxRounds: 3 });
  assert.equal(out.rounds, 1);
  assert.match(out.problems[0], /a\.js .*could not be restored/);
  assert.equal(out.verify, before);
});
