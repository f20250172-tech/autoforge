// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isWorse, pickRepairTargets, repairProject } from '../../../src/builder/repair.js';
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
});

test('a test file is rewritten only when the file itself is at fault', () => {
  const env = /** @type {any} */ ({ plan: { files: [{ path: 'src/a.js', kind: 'source' }, { path: 'test/a.test.js', kind: 'test' }] } });
  const targets = (/** @type {any[]} */ ...failures) => pickRepairTargets(env, failures, 2).map((f) => f.path);
  assert.deepEqual(targets(failure('tests', 'src/a.js', 'test/a.test.js')), ['src/a.js']);
  assert.deepEqual(targets(failure('files', 'test/a.test.js')), ['test/a.test.js']);
  assert.deepEqual(targets(failure('tests', 'src/a.js'), failure('secrets', 'test/a.test.js')), ['test/a.test.js', 'src/a.js']);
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
