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
  write(dir, { 'src/a.js': 'a', 'src/b.js': 'b', 'data/shop.db': 'rows', '.gitignore': '/data/\n' });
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
  const place = copyPlace({ home }, 'run_1', 's2.1');
  write(place.dir, { 'src/a.js': 'a', 'src/b.js': 'b' });
  const watch = await watchOutside(ctx, { id: 'p', dir, slug: 'shop' }, 's2.1');
  const child = { cmd: process.execPath, args: ['--test'] };
  const during = (/** @type {() => void} */ change) => { watch.onStart(child); change(); watch.onEnd(child); };
  const aside = path.join(home, 'work', 'put-back', 'run_1.s2.1');
  return { home, dir, memory, watch, during, child, place, aside };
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
  assert.match(sentence, /NOT put back, because it may be your own work: data\/shop\.db changed, src\/a\.js changed/);
  assert.equal(fs.readFileSync(path.join(dir, 'src/a.js'), 'utf8'), 'other');
  assert.equal(writtenOutside(place), sentence, 'a run that goes on later knows it');
});

test('what the step itself wrote into the project is taken out again, and what was found is kept beside', needsGit, async (t) => {
  const { dir, watch, during, place, aside } = await world(t, { git: true });
  write(place.dir, { 'src/a.js': 'a of the step', 'src/new.js': 'n' });
  during(() => write(dir, { 'src/a.js': 'a of the step', 'src/new.js': 'n' }));
  const sentence = await watch.settle();
  assert.match(sentence, /Put back, because it was what this step had written: src\/a\.js changed, src\/new\.js added \(as found: /);
  assert.doesNotMatch(sentence, /NOT put back/);
  assert.deepEqual([fs.readFileSync(path.join(dir, 'src/a.js'), 'utf8'), fs.existsSync(path.join(dir, 'src/new.js'))], ['a', false]);
  assert.deepEqual(['src/a.js', 'src/new.js'].map((file) => fs.readFileSync(path.join(aside, file), 'utf8')), ['a of the step', 'n']);
});

for (const [what, change, file, now] of /** @type {Array<[string, (dir: string) => void, string, string | null]>} */ ([
  ['a line that was added', (dir) => fs.appendFileSync(path.join(dir, 'src/a.js'), '\nmine'), 'src/a.js', 'a\nmine'],
  ['a file that was deleted', (dir) => fs.rmSync(path.join(dir, 'src/a.js')), 'src/a.js', null],
  ['a file that was emptied', (dir) => write(dir, { 'src/a.js': '' }), 'src/a.js', ''],
  ['a file that was copied over another one', (dir) => write(dir, { 'src/a.js': 'b' }), 'src/a.js', 'b'],
  ['a new file', (dir) => write(dir, { 'src/mine.js': 'mine' }), 'src/mine.js', 'mine'],
  ['the first order in the shop', (dir) => write(dir, { 'data/new.db': 'rows' }), 'data/new.db', 'rows'],
])) {
  test(`work of a person while tests run stays in the project and is named: ${what}`, needsGit, async (t) => {
    const { dir, watch, during, place, aside } = await world(t, { git: true });
    // The copy may have the same: an empty file, and the data of its own tests.
    write(place.dir, { 'src/a.js': 'a of the step', 'src/empty.js': '', 'data/new.db': 'rows' });
    during(() => change(dir));
    const sentence = await watch.settle();
    assert.ok(sentence.includes(`NOT put back, because it may be your own work: ${file} `), sentence);
    const target = path.join(dir, file);
    assert.equal(fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null, now);
    assert.equal(fs.existsSync(aside), false);
    const commands = [...sentence.matchAll(/git -C "([^"]+)" (diff|checkout) ([0-9a-f]{12}) -- "([^"]+)"/g)].map(([, ...parts]) => parts);
    if (file !== 'src/a.js') return assert.deepEqual(commands, [], 'the history has no older version');
    assert.deepEqual(commands.map(([where, verb, , name]) => [where, verb, name]), [[dir, 'diff', file], [dir, 'checkout', file]]);
    await runCommand({ cmd: 'git', args: ['-C', dir, 'checkout', commands[1][2], '--', file], cwd: dir });
    assert.equal(fs.readFileSync(target, 'utf8'), 'a', 'the command does what is said');
  });
}

test('the history is not used for a file that had changes which are not in it, and a strange name gets no command', needsGit, async (t) => {
  const { home, dir, place } = await world(t, { git: true });
  const strange = 'src/$(touch x).js';
  write(dir, { [strange]: 's' });
  await checkpoint(dir, 'second');
  write(dir, { 'src/a.js': 'not committed', 'FORGE_REPORT.md': 'of a check' });
  const ctx = /** @type {any} */ ({ runId: 'run_1', log: () => {}, services: { paths: { home }, engine: { getRun: () => ({}) } } });
  const watch = await watchOutside(ctx, { id: 'p', dir, slug: 'shop' }, 's2.1');
  write(place.dir, { 'src/a.js': 'of the step', 'src/b.js': 'b of the step' });
  watch.onStart({ cmd: 'node', args: [] });
  write(dir, { 'src/a.js': 'of the step', 'src/b.js': 'b of the step', [strange]: 'other' });
  watch.onEnd({ cmd: 'node', args: [] });
  const sentence = await watch.settle();
  assert.match(sentence, /Put back[^:]*: src\/b\.js changed \(/, 'another file with changes does not hinder it');
  assert.match(sentence, /NOT put back[^:]*: src\/\$\(touch x\)\.js changed, src\/a\.js changed\./);
  assert.doesNotMatch(sentence, /git -C/);
  assert.deepEqual(['src/a.js', 'src/b.js'].map((file) => fs.readFileSync(path.join(dir, file), 'utf8')), ['of the step', 'b']);
});

test('a hook that is planted in the history of the project is named, and nothing is then taken from that history', needsGit, async (t) => {
  const { dir, watch, during } = await world(t, { git: true });
  during(() => write(dir, { '.git/hooks/pre-commit': 'x', '.git/index.lock2': 'x', 'src/a.js': 'other' }));
  const sentence = await watch.settle();
  assert.match(sentence, /NOT put back, because it may be your own work: \.git\/hooks\/pre-commit added, src\/a\.js changed/);
  assert.doesNotMatch(sentence, /index|git -C/);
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
