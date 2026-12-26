// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCommand, which, withChildScope } from '../../../../src/core/proc.js';
import { checkpoint } from '../../../../src/builder/checkpoints.js';
import { openTemp, readTree, watchOutside, writtenOutside } from '../../../../src/builder/steps/outside.js';
import { copyPlace } from '../../../../src/builder/steps/workcopy.js';
import { useTempDir } from '../../../helpers/tmp.js';

/** @param {string} dir @param {Record<string, string>} files */
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

/** @param {import('node:test').TestContext} t @param {{ git?: boolean, inUse?: boolean }} [options] */
async function world(t, { git = false, inUse = false } = {}) {
  const home = useTempDir(t);
  const dir = path.join(home, 'project');
  write(dir, { 'src/a.js': 'a', 'data/shop.db': 'rows', '.gitignore': '/data/\n' });
  if (git) await checkpoint(dir, 'first');
  const memory = path.join(home, 'work', 'kept', 'shop');
  write(memory, { 'tests/one.test.js': 'locked', 'judged.json': '{}' });
  const ctx = /** @type {any} */ ({
    runId: 'run_1', log: () => {},
    services: {
      paths: { home }, processes: { status: () => ({ running: inUse }) },
      engine: { getRun: (/** @type {string} */ id) => { if (id !== 'run_2') throw new Error('no such run'); return { id }; } },
    },
  });
  const watch = await watchOutside(ctx, { id: 'p', dir, slug: 'shop' }, 's2.1');
  const child = { cmd: process.execPath, args: ['--test'] };
  const during = (/** @type {() => void} */ change) => { watch.onStart(child); change(); watch.onEnd(child); };
  return { home, dir, memory, watch, during, child, place: copyPlace({ home }, 'run_1', 's2.1') };
}
const needsGit = { skip: which('git') ? false : 'git is missing' };

test('nothing written outside: nothing is said, also when files were only read or left by an editor', async (t) => {
  const { dir, home, watch, during, place } = await world(t);
  during(() => {
    fs.readFileSync(path.join(dir, 'src/a.js'));
    write(dir, { '.DS_Store': 'x', 'src/a.js': 'a' }); // the same content again
    fs.mkdirSync(path.join(home, 'work', 'run_2')); // another run of AutoForge opens its copy
  });
  assert.equal(await watch.settle(), '');
  assert.equal(writtenOutside(place), '');
});

test('without a clean history a changed file is named and left as it is; the attempt cannot start anything more', async (t) => {
  const { dir, watch, during, child, place } = await world(t);
  during(() => write(dir, { 'src/a.js': 'other', 'data/shop.db': 'gone' }));
  assert.throws(() => watch.onStart(child), { code: 'E_WROTE_OUTSIDE' });
  const sentence = await watch.settle();
  assert.match(sentence, /NOT put back: data\/shop\.db changed, src\/a\.js changed/);
  assert.equal(fs.readFileSync(path.join(dir, 'src/a.js'), 'utf8'), 'other');
  assert.equal(writtenOutside(place), sentence, 'a run that goes on later knows it');
});

test('with a clean history files that it knows come back, a new one is only named', needsGit, async (t) => {
  const { dir, watch, during } = await world(t, { git: true });
  during(() => { fs.rmSync(path.join(dir, 'src/a.js')); write(dir, { 'src/new.js': 'n' }); });
  assert.match(await watch.settle(), /Put back from its history: src\/a\.js deleted\. NOT put back: src\/new\.js added/);
  assert.deepEqual([fs.readFileSync(path.join(dir, 'src/a.js'), 'utf8'), fs.existsSync(path.join(dir, 'src/new.js'))], ['a', true]);
});

test('a hook that is planted in the history of the project is named, and nothing is then taken from that history', needsGit, async (t) => {
  const { dir, watch, during } = await world(t, { git: true });
  during(() => write(dir, { '.git/hooks/pre-commit': 'x', '.git/index.lock2': 'x', 'src/a.js': 'other' }));
  const sentence = await watch.settle();
  assert.match(sentence, /NOT put back: \.git\/hooks\/pre-commit added, src\/a\.js changed/);
  assert.doesNotMatch(sentence, /index/);
});

test('what changes while no code of the step runs was written by somebody else, then and later', async (t) => {
  const { dir, watch, during } = await world(t);
  write(dir, { 'data/shop.db-wal': 'an order' });
  during(() => {});
  during(() => write(dir, { 'data/shop.db': 'more rows' })); // the same database
  assert.equal(await watch.settle(), '');
  during(() => write(dir, { 'data/other.db': 'x' }));
  assert.match(await watch.settle(), /data\/other\.db added/);
});

test('a project that AutoForge itself has started may write its data, and nothing else', async (t) => {
  const { dir, watch, during } = await world(t, { inUse: true });
  during(() => write(dir, { 'data/shop.db': 'more rows' }));
  assert.equal(await watch.settle(), '');
  during(() => write(dir, { 'src/a.js': 'other' }));
  assert.match(await watch.settle(), /src\/a\.js changed/);
});

test('the memory of AutoForge is put back byte for byte, and an unknown name among the working copies is told', async (t) => {
  const { home, memory, watch, during } = await world(t);
  during(() => {
    fs.rmSync(path.join(memory, 'tests'), { recursive: true });
    write(memory, { 'judged.json': '{"cleared":{"x":"by the software"}}', 'more.txt': 'm' });
    fs.mkdirSync(path.join(home, 'work', 'mine'));
  });
  const sentence = await watch.settle();
  assert.match(sentence, /judged\.json changed, more\.txt added, tests\/one\.test\.js deleted in .*it was put back/);
  assert.match(sentence, /mine added/);
  assert.deepEqual([...readTree(memory).keys()].sort(), ['judged.json', 'tests/one.test.js']);
  assert.equal(fs.readFileSync(path.join(memory, 'judged.json'), 'utf8'), '{}');
});

test('the temporary folder reaches every child, under a short name because a browser needs one; the name is removed again', async (t) => {
  const dir = path.join(useTempDir(t), 'a-folder-with-a-long-name-as-they-are-in-a-home-directory', 's1.1.tmp');
  const temp = openTemp(dir);
  if (process.platform !== 'win32') assert.ok(temp.env.TMPDIR.length <= 55, temp.env.TMPDIR);
  const code = "require('fs').writeFileSync(require('path').join(require('os').tmpdir(), 'here'), process.env.EXTRA)";
  await withChildScope({ env: { ...temp.env, EXTRA: 'scope' } }, () => runCommand({ cmd: process.execPath, args: ['-e', code], cwd: dir, env: { EXTRA: 'command' } }));
  await temp.close();
  assert.equal(fs.readFileSync(path.join(dir, 'here'), 'utf8'), 'command', 'the variables of the command itself win');
  assert.equal(fs.existsSync(temp.env.TMPDIR), temp.env.TMPDIR === dir);
  assert.equal(openTemp(dir, 'win32').env.TMP, dir, 'Windows has no such limit, and links need rights there');
});

test('each child is reported once at its start and once at its end, also when it cannot be started', async (t) => {
  const cwd = useTempDir(t);
  /** @type {string[]} */
  const seen = [];
  const scope = { onStart: (/** @type {any} */ { args }) => { seen.push(`start ${args[1]}`); }, onEnd: (/** @type {any} */ { args }) => { seen.push(`end ${args[1]}`); } };
  await withChildScope(scope, async () => {
    await runCommand({ cmd: process.execPath, args: ['-e', '1'], cwd });
    await runCommand({ cmd: 'no-such-program', args: ['-e', '2'], cwd });
  });
  await runCommand({ cmd: process.execPath, args: ['-e', '3'], cwd });
  assert.deepEqual(seen, ['start 1', 'end 1', 'start 2', 'end 2']);
  await assert.rejects(withChildScope({ onStart: () => { throw new Error('ended'); } }, () => runCommand({ cmd: process.execPath, args: ['-e', '4'], cwd })), /ended/);
});
