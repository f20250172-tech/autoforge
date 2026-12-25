// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isWorse, pickRepairTargets, quotesRealCode, repairProject } from '../../../src/builder/repair.js';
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
