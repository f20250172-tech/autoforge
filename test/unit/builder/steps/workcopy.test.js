// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runCommand, which } from '../../../../src/core/proc.js';
import { checkpoint } from '../../../../src/builder/checkpoints.js';
import { PROJECT_GITIGNORE } from '../../../../src/builder/projects.js';
import { finishPromotion } from '../../../../src/builder/steps/promotion.js';
import { digestOf, restoreLocks, storeLocks } from '../../../../src/builder/steps/locks.js';
import {
  KEEP_COPIES_MS, changedSince, copyPlace, digestTree, isLeftover, keepFailed, lastFailedDir, openCopy, promote, removeCopy, removeOldCopies,
} from '../../../../src/builder/steps/workcopy.js';
import { useTempDir } from '../../../helpers/tmp.js';

/** @param {string} dir @param {Record<string, string>} files */
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}
const read = (/** @type {string} */ dir, /** @type {string} */ name) => fs.readFileSync(path.join(dir, name), 'utf8');

/** @param {import('node:test').TestContext} t */
async function world(t) {
  const root = useTempDir(t);
  const project = path.join(root, 'project');
  const place = copyPlace({ home: path.join(root, 'data') }, 'run_1', 's2.1');
  write(project, { 'src/a.js': 'a', 'src/b.js': 'b', 'src/data/prices.js': 'p', 'data/shop.sqlite': 'rows', 'node_modules/x/i.js': 'x', '.git/HEAD': 'h', '.env': 'KEY=1' });
  const opened = await openCopy(project, place.dir);
  const move = async (more = {}) => promote({ projectDir: project, copyDir: place.dir, opened, accepted: await digestTree(place.dir), message: 'F2 Orders', ...more });
  return { root, project, place, copy: place.dir, opened, move };
}

test('the copy has the files of the project, and neither its data nor its history, packages or settings', async (t) => {
  const { root, copy, opened } = await world(t);
  assert.equal(copy, path.join(root, 'data', 'work', 'run_1', 's2.1'));
  assert.deepEqual(Object.keys(opened).sort(), ['src/a.js', 'src/b.js', 'src/data/prices.js']);
  assert.deepEqual(fs.readdirSync(copy), ['src']);
  assert.equal(opened['src/a.js'], digestOf('a'));
});

test('opening again starts from the project, not from what was left in the copy', async (t) => {
  const { project, copy } = await world(t);
  write(copy, { 'src/half.js': 'half', 'src/a.js': 'half' });
  await openCopy(project, copy);
  assert.deepEqual([read(copy, 'src/a.js'), fs.existsSync(path.join(copy, 'src/half.js'))], ['a', false]);
});

test('promotion moves new and changed files, deletes removed ones, and leaves data and settings alone', async (t) => {
  const { project, copy, move } = await world(t);
  write(copy, { 'src/a.js': 'a2', 'public/new.html': 'n' });
  fs.rmSync(path.join(copy, 'src/b.js'));
  assert.deepEqual(await move(), { added: ['public/new.html'], changed: ['src/a.js'], removed: ['src/b.js'], commit: null, problem: '' });
  assert.deepEqual(await digestTree(project), await digestTree(copy));
  assert.deepEqual([read(project, 'data/shop.sqlite'), read(project, '.env')], ['rows', 'KEY=1']);
});

for (const [what, change, name] of /** @type {Array<[string, (dir: string) => void, string]>} */ ([
  ['changed a file that the step changes too', (dir) => write(dir, { 'src/a.js': 'mine' }), 'src/a.js'],
  ['changed another file', (dir) => write(dir, { 'src/b.js': 'mine' }), 'src/b.js'],
  ['added a file', (dir) => write(dir, { 'src/mine.js': 'mine' }), 'src/mine.js'],
  ['wrote the file that the step adds', (dir) => write(dir, { 'public/new.html': 'mine' }), 'public/new.html'],
  ['deleted a file', (dir) => fs.rmSync(path.join(dir, 'src/b.js')), 'src/b.js'],
])) {
  test(`a project in which a person ${what} is not overwritten, and the sentence names the file`, async (t) => {
    const { project, copy, move } = await world(t);
    write(copy, { 'src/a.js': 'a2', 'public/new.html': 'n' });
    change(project);
    const before = await digestTree(project);
    const { problem, added } = await move();
    assert.ok(problem.includes(name), problem);
    assert.deepEqual(added, []);
    assert.deepEqual(await digestTree(project), before);
  });
}

test('a change in the data folder is no change of the project', async (t) => {
  const { project, copy, move } = await world(t);
  write(copy, { 'src/a.js': 'a2' });
  write(project, { 'data/shop.sqlite': 'more rows' });
  assert.equal((await move()).problem, '');
});

test('a promotion that was interrupted half way is finished by the next one', async (t) => {
  const { project, copy, move } = await world(t);
  write(copy, { 'src/a.js': 'a2', 'public/new.html': 'n' });
  write(project, { 'src/a.js': 'a2' }); // as far as the first one came
  const first = await move();
  assert.deepEqual([first.problem, first.added, first.changed], ['', ['public/new.html'], ['src/a.js']]);
  assert.deepEqual(await move(), first);
});

test('a copy that is not what was checked is not moved', async (t) => {
  const { project, copy, move } = await world(t);
  write(copy, { 'src/a.js': 'a2' });
  const accepted = await digestTree(copy);
  write(copy, { 'src/a.js': 'a3' });
  assert.match((await move({ accepted })).problem, /no longer what was checked \(src\/a\.js\)/);
  assert.equal(read(project, 'src/a.js'), 'a');
});

test('a project with a history gets one commit for a step, also when the promotion runs twice', { skip: which('git') ? false : 'git is missing' }, async (t) => {
  const { project, copy, move } = await world(t);
  fs.rmSync(path.join(project, '.git'), { recursive: true });
  await checkpoint(project, 'F1 Products');
  write(copy, { 'src/a.js': 'a2' });
  const first = await move();
  assert.match(first.commit ?? '', /^[0-9a-f]{40}/);
  assert.equal((await move()).commit, first.commit);
  const log = await runCommand({ cmd: 'git', args: ['log', '--format=%s'], cwd: project });
  assert.deepEqual(log.stdout.trim().split('\n'), ['F2 Orders', 'F1 Products']);
});

test('a project without a history of its own gets none, also when a folder above it has one', { skip: which('git') ? false : 'git is missing' }, async (t) => {
  const { root, project, copy, move } = await world(t);
  fs.rmSync(path.join(project, '.git'), { recursive: true });
  await checkpoint(root, 'somebody else');
  write(copy, { 'src/a.js': 'a2' });
  assert.equal((await move()).commit, null);
  assert.equal(fs.existsSync(path.join(project, '.git')), false);
  const log = await runCommand({ cmd: 'git', args: ['log', '--format=%s'], cwd: root });
  assert.equal(log.stdout.trim(), 'somebody else');
});

test('the last failed copy of a project takes the place of the one before, without the history of the attempt', async (t) => {
  const { root, copy, place } = await world(t);
  const failed = lastFailedDir({ home: path.join(root, 'data') }, 'shop');
  write(failed, { 'src/old.js': 'old' });
  write(copy, { '.git/HEAD': 'x' });
  await keepFailed(copy, failed);
  await keepFailed(copy, failed); // a resumed run comes here again
  assert.deepEqual([fs.readdirSync(failed), fs.existsSync(path.join(failed, 'src/old.js')), fs.existsSync(copy)], [['src'], false, false]);
  await removeCopy(place);
  assert.equal(fs.existsSync(path.dirname(copy)), false);
});

test('removing one copy leaves the other copies of the run', async (t) => {
  const { root, place } = await world(t);
  const other = copyPlace({ home: path.join(root, 'data') }, 'run_1', 's3.1');
  write(other.dir, { 'a.js': 'a' });
  await removeCopy(place);
  assert.deepEqual([fs.existsSync(place.dir), fs.existsSync(other.dir)], [false, true]);
});

test('a copy goes when its run no longer exists, or ended more than 7 days ago; every other copy stays, and so does what was put aside', async (t) => {
  const root = useTempDir(t);
  const now = Date.parse('2027-01-13T10:00:00Z');
  const week = 7 * 24 * 60 * 60 * 1000;
  assert.equal(KEEP_COPIES_MS, week);
  /** @type {Record<string, any>} */
  const ends = { less: now - week + 1, more: now - week - 1, gone: 'gone', waiting: 'open', unknown: 'over', mine: now - 9 * week, kept: 'gone', 'last-failed': 'gone', 'put-back': 'gone' };
  for (const name of Object.keys(ends)) fs.mkdirSync(path.join(root, 'work', name, 'x'), { recursive: true });
  for (const [name, age] of /** @type {const} */ ([['less', week - 5_000], ['more', week + 5_000]])) {
    const dir = path.join(root, 'work', 'put-back', name);
    fs.mkdirSync(dir);
    fs.utimesSync(dir, (now - age) / 1000, (now - age) / 1000);
  }
  await removeOldCopies({ home: root }, 'mine', (id) => ends[id], now);
  assert.deepEqual(fs.readdirSync(path.join(root, 'work')).sort(), ['kept', 'last-failed', 'less', 'mine', 'put-back', 'unknown', 'waiting']);
  assert.deepEqual(fs.readdirSync(path.join(root, 'work', 'put-back')).sort(), ['less', 'more', 'x'], 'nobody knows whether the person has seen it');
});

const LEFT = ['.DS_Store', 'src/.DS_Store', 'Thumbs.db', 'public/desktop.ini', 'src/.a.js.swp', 'src/.a.js.swo', 'src/a.js~', 'src/.#a.js', 'src/#a.js#', 'server.log', '.env',
  '.idea/workspace.xml', 'src/.vscode/settings.json', 'public/._index.html', 'public/.~lock.index.html#', 'src/.a.js.swx', 'docs/.forge-0123456789abcdef.tmp'];

test('what a system or an editor leaves in the project while a step is built stops nothing, is not copied and stays', async (t) => {
  const { project, copy, move } = await world(t);
  write(copy, { 'src/a.js': 'a2' });
  write(project, Object.fromEntries(LEFT.map((name) => [name, `left ${name}`])));
  assert.deepEqual(await move(), { added: [], changed: ['src/a.js'], removed: [], commit: null, problem: '' });
  assert.deepEqual(LEFT.map((name) => read(project, name)), LEFT.map((name) => `left ${name}`));

  const other = path.join(path.dirname(copy), 's3.1');
  assert.deepEqual(Object.keys(await openCopy(project, other)).sort(), ['src/a.js', 'src/b.js', 'src/data/prices.js']);
  assert.deepEqual(LEFT.filter((name) => fs.existsSync(path.join(other, name))), []);
  // A run that was begun when leftovers still counted must not delete them now.
  const opened = { ...await digestTree(project), '.DS_Store': digestOf('left .DS_Store') };
  assert.deepEqual((await move({ opened, accepted: await digestTree(project) })).removed, []);
  assert.equal(read(project, '.DS_Store'), 'left .DS_Store');
});

const STARTER_GITIGNORE = fs.readFileSync(new URL('../../../../starters/node-web-service/template/.gitignore', import.meta.url), 'utf8');

for (const [whose, ignored] of [['a project', PROJECT_GITIGNORE], ['the web starter', STARTER_GITIGNORE]]) test(`the .gitignore of ${whose} names the same leftovers`, { skip: which('git') ? false : 'git is missing' }, async (t) => {
  const dir = useTempDir(t);
  const own = ['.gitignore', 'public/intro.swf', 'src/.forge-notes.tmp', 'src/a.js', 'src/idea/a.js'];
  write(dir, { ...Object.fromEntries([...LEFT, ...own].map((name) => [name, 'x'])), '.gitignore': ignored });
  const git = (/** @type {string[]} */ ...args) => runCommand({ cmd: 'git', args, cwd: dir });
  await git('init', '-q');
  assert.deepEqual((await git('ls-files', '--others', '--exclude-standard')).stdout.trim().split('\n').sort(), own);
});

test('the reports that AutoForge writes are nobody\'s change: a check in between does not stop the step, and its versions stay', async (t) => {
  const { project, copy } = await world(t);
  const reports = ['FORGE_REPORT.md', 'README.md', 'forge.spec.json'];
  write(project, { 'README.md': 'old', 'forge.spec.json': 'old' });
  const opened = await openCopy(project, copy);
  write(copy, { 'src/a.js': 'a2' });
  const accepted = await digestTree(copy);
  write(project, { 'README.md': 'new', 'FORGE_REPORT.md': 'new' });
  fs.rmSync(path.join(project, 'forge.spec.json'));
  const step = { projectDir: project, copyDir: copy, opened, accepted, message: 'F2' };
  assert.deepEqual(await promote(step), { added: [], changed: ['src/a.js'], removed: [], commit: null, problem: '' });
  assert.deepEqual(reports.map((name) => fs.existsSync(path.join(project, name)) && read(project, name)), ['new', 'new', false]);
  // A page of the same name elsewhere is a file of the project.
  write(project, { 'public/README.md': 'mine' });
  assert.match((await promote(step)).problem, /public\/README\.md/);
});

test('a new file outside the folders of the code stops nothing and stays; a new one inside, or a changed one anywhere, stops the step', async (t) => {
  const { project, copy, move } = await world(t);
  write(copy, { 'src/a.js': 'a2' });
  const own = { '4913': '', 'notes.txt': 'mine', 'npm-debug.log.1': 'x', '.zed/settings.json': '{}', 'docs/plan.md': 'mine' };
  write(project, own);
  assert.deepEqual(await move(), { added: [], changed: ['src/a.js'], removed: [], commit: null, problem: '' });
  for (const [name, text] of Object.entries(own)) assert.equal(read(project, name), text);
  for (const name of ['src/new.js', 'public/new.html', 'test/new.test.js', 'lib/new.js']) {
    write(project, { [name]: 'mine' });
    const { problem } = await move();
    assert.ok(problem.includes(name), problem);
    fs.rmSync(path.join(project, name));
  }
  const opened = await openCopy(project, copy);
  const accepted = await digestTree(copy);
  write(project, { 'notes.txt': 'more' });
  assert.match((await move({ opened, accepted })).problem, /somebody changed notes\.txt/);
});

test('a process that is killed while it writes a file into the project: the next one removes the unfinished file and completes the step', async (t) => {
  const { root, project, place, copy, opened } = await world(t);
  write(copy, { 'src/a.js': 'a2', 'public/new.html': 'n', 'test/02-a.test.js': 't' });
  const accepted = await digestTree(copy);
  const pending = /** @type {any} */ ({ run: 'run_1', name: 's2.1', opened, accepted, judged: {}, record: { id: 'F2', title: 'Orders', locks: {} } });
  const step = path.join(root, 'step.json');
  fs.writeFileSync(step, JSON.stringify({ projectDir: project, copyDir: copy, opened, accepted, message: 'F2' }));
  const code = `import fs from 'node:fs';
    import { promote } from ${JSON.stringify(new URL('../../../../src/builder/steps/workcopy.js', import.meta.url).href)};
    const rename = fs.promises.rename;
    let left = Number(process.argv[1]);
    fs.promises.rename = (from, to) => { if (left-- === 0) process.kill(process.pid, 'SIGKILL'); return rename(from, to); };
    await promote(JSON.parse(fs.readFileSync(${JSON.stringify(step)}, 'utf8')));`;
  const unfinished = () => ['src', 'public', 'test'].flatMap((dir) => (fs.existsSync(path.join(project, dir)) ? fs.readdirSync(path.join(project, dir)) : [])).filter((name) => /^\.forge-/.test(name));
  for (const written of [0, 1, 2]) {
    fs.rmSync(path.join(project, 'public'), { recursive: true, force: true });
    fs.rmSync(path.join(project, 'test'), { recursive: true, force: true });
    write(project, { 'src/a.js': 'a' });
    const killed = await runCommand({ cmd: process.execPath, args: ['--input-type=module', '-e', code, String(written)], cwd: root });
    assert.notEqual(killed.code, 0);
    assert.equal(unfinished().length, 1, killed.stderr);
    const end = await finishPromotion({ home: path.join(root, 'data') }, { dir: project, slug: 'shop' }, pending);
    assert.deepEqual([end.kept, unfinished()], [true, []]);
    assert.deepEqual(await digestTree(project), accepted);
  }
  assert.ok(fs.existsSync(place.dir));
});

test('names that only look like leftovers belong to the project', () => {
  for (const name of ['src/log.js', 'public/desktop.html', 'src/swp.js', 'public/a#b.html', 'docs/changelog', '.gitignore', 'src/tilde~a.js',
    'public/intro.swf', 'src/idea/a.js', 'public/_a.html', 'src/forge-0123456789abcdef.tmp', 'src/.forge-notes.tmp', '.vscode.md']) {
    assert.equal(isLeftover(name), false, name);
  }
});

test('what counts as changed since a check: every file that was checked and new code, not a note of the person or a report', () => {
  const checked = { 'src/a.js': '1', 'server.js': '1', 'docs/plan.md': '1', 'README.md': '1', '.idea/x.xml': '1' };
  assert.deepEqual(changedSince(checked, checked), []);
  assert.deepEqual(changedSince(checked, { ...checked, 'README.md': '2', 'FORGE_REPORT.md': '1', '.idea/x.xml': '2', 'notes.txt': '1', 'docs/mine.md': '1', 'src/a.js~': '1' }), []);
  const { 'server.js': _gone, ...rest } = checked;
  assert.deepEqual(changedSince(checked, { ...rest, 'src/a.js': '2', 'docs/plan.md': '2', 'public/new.js': '1', 'test/new.test.js': '1' }), ['docs/plan.md', 'public/new.js', 'server.js', 'src/a.js', 'test/new.test.js']);
});

test('locked tests are put back from the project or, when that has another text, from what AutoForge kept', async (t) => {
  const root = useTempDir(t);
  const [project, copy, lockStore] = ['project', 'copy', 'store'].map((name) => path.join(root, name));
  const file = 'test/01-a.test.js';
  const locks = { [file]: digestOf('right') };
  write(project, { [file]: 'right' });
  write(copy, { [file]: 'bent', 'test/02-b.test.js': 'free' });
  storeLocks(lockStore, project, locks);
  const step = { locks, projectDir: project, lockStore };
  assert.deepEqual(restoreLocks({ projectDir: copy, step }), { restored: [file], lost: [] });
  assert.deepEqual([read(copy, file), read(copy, 'test/02-b.test.js')], ['right', 'free']);
  assert.deepEqual(restoreLocks({ projectDir: copy, step }), { restored: [], lost: [] });

  write(project, { [file]: 'bent as well' });
  fs.rmSync(path.join(copy, file));
  assert.deepEqual(restoreLocks({ projectDir: copy, step }).restored, [file]);
  assert.equal(read(copy, file), 'right');
  write(copy, { [file]: 'bent' });
  assert.deepEqual(restoreLocks({ projectDir: copy, step: { ...step, lockStore: undefined } }), { restored: [], lost: [file] });
  assert.equal(read(copy, file), 'bent', 'a wrong text is never written as the locked one');
  assert.deepEqual(restoreLocks({ projectDir: copy }), { restored: [], lost: [] });
});
