// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { checkpoint, restoreCheckpoint, returnToSafePoint, takeSafePoint } from '../../../src/builder/checkpoints.js';
import { which } from '../../../src/core/proc.js';
import { useTempDir } from '../../helpers/tmp.js';

const NO_GIT = !which('git') && 'git is not installed';

/** @param {import('node:test').TestContext} t @param {Record<string, string>} env */
function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
}

/** @param {import('node:test').TestContext} t @param {Record<string, string>} files */
function project(t, files) {
  const dir = useTempDir(t, 'forge-point-');
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return { dir, read: (/** @type {string} */ rel) => fs.readFileSync(path.join(dir, rel), 'utf8') };
}

test("checkpoints ignore the person's own hooks, signing and line-end settings", { skip: NO_GIT }, async (t) => {
  const home = useTempDir(t, 'forge-home-');
  fs.mkdirSync(path.join(home, 'hooks'));
  for (const hook of ['commit-msg', 'pre-commit', 'post-checkout']) {
    fs.writeFileSync(path.join(home, 'hooks', hook), '#!/bin/sh\necho no; exit 1\n', { mode: 0o755 });
  }
  const hooksPath = path.join(home, 'hooks').replaceAll('\\', '/');
  fs.writeFileSync(path.join(home, '.gitconfig'), `[core]\n hooksPath = ${hooksPath}\n autocrlf = true\n[commit]\n gpgsign = true\n[gpg]\n program = /nonexistent\n`);
  withEnv(t, { HOME: home, USERPROFILE: home });

  const { dir, read } = project(t, { 'src/a.js': 'one\ntwo\n' });
  const commit = await checkpoint(dir, 'first');
  assert.match(commit ?? '', /^[0-9a-f]{40}/);
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'broken');
  fs.writeFileSync(path.join(dir, 'new.js'), 'x');
  assert.equal(await restoreCheckpoint(dir, commit), true);
  assert.equal(read('src/a.js'), 'one\ntwo\n');
  assert.equal(fs.existsSync(path.join(dir, 'new.js')), false);
});

test('without git a safe point still brings back the files that were rewritten', async (t) => {
  withEnv(t, { PATH: path.join(useTempDir(t), 'nowhere') });
  const { dir, read } = project(t, { 'src/a.js': 'good' });
  const point = await takeSafePoint(dir, ['src/a.js', 'src/new.js'], 'x');
  assert.deepEqual(point, { commit: null, files: { 'src/a.js': 'good', 'src/new.js': null } });
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'broken');
  fs.writeFileSync(path.join(dir, 'src/new.js'), 'broken');
  assert.equal(await returnToSafePoint(dir, JSON.parse(JSON.stringify(point))), null);
  assert.equal(read('src/a.js'), 'good');
  assert.equal(fs.existsSync(path.join(dir, 'src/new.js')), false);

  fs.rmSync(path.join(dir, 'src/a.js'));
  fs.mkdirSync(path.join(dir, 'src/a.js/in-the-way'), { recursive: true });
  assert.match(await returnToSafePoint(dir, point) ?? '', /src\/a\.js .*could not be restored/);
});
